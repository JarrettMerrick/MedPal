# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""标识采集包导入全链路自测（不依赖外部服务，使用临时数据目录）。

运行方式：
    cd backend
    python tests/test_signage_import_flow.py

覆盖：
  1. 预检（总数 / 缺图 / 未知分类 / 字典版本 / 重复记录）
  2. 入库（编码生成、照片落盘、缩略图、报告）
  3. 整包幂等（同一包重复提交被拒绝）
  4. 记录级幂等（同 client_uuid 再次导入被跳过）
"""

import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import zipfile

_TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_import_test_")
os.environ["DATA_ROOT"] = _TEMP_ROOT
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(_TEMP_ROOT, 'medical.db')}"
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_PROJECT_ROOT = os.path.dirname(_BACKEND_DIR)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app import models  # noqa: E402,F401  注册全部模型
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models.campus import Building, Campus, Floor  # noqa: E402
from app.models.signage import Signage  # noqa: E402
from app.models.signage_import import SignageImportBatch  # noqa: E402
from app.models.signage_settings import SignageCategory  # noqa: E402
from app.services import signage_import_service as svc  # noqa: E402
from app.services.upload_service import UPLOAD_ROOT  # noqa: E402
from app.utils import utc_now  # noqa: E402


def _load_sample_builder():
    path = os.path.join(_PROJECT_ROOT, "scripts", "make_sample_capture_package.py")
    spec = importlib.util.spec_from_file_location("sample_capture_package", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.build_package


def _seed(db):
    campus = Campus(name="主院区", code="Z", is_active=True, created_at=utc_now())
    db.add(campus)
    db.flush()
    building = Building(campus_id=campus.id, name="3号楼", building_number="3", is_active=True)
    db.add(building)
    db.flush()
    for number in ("F5", "F6"):
        db.add(Floor(building_id=building.id, floor_number=number, is_active=True))
    db.add(SignageCategory(name="门牌", code="MP", is_active=True))
    db.commit()


def main():
    print(f"[1] 临时数据目录：{_TEMP_ROOT}")
    Base.metadata.create_all(bind=engine)

    db = SessionLocal()
    try:
        _seed(db)
        build_package = _load_sample_builder()
        contents = build_package(count=3, dict_version="")

        print("[2] 预检")
        summary = svc.preview_package(db, contents, "capture_test.zip", "admin")
        assert summary["total"] == 3, summary
        assert summary["image_count"] == 3, summary
        assert summary["missing_images"] == 0, summary
        assert summary["unknown_categories"] == [], summary
        assert summary["duplicated"] == 0, summary
        assert summary["floor_distribution"][0]["code_range"][0] == "Z-03-05-001", summary
        token = summary["preview_token"]
        print("    预计编码：", summary["floor_distribution"][0]["code_range"])

        print("[3] 提交并同步执行入库")
        result = svc.commit_package(db, token, "admin")
        batch_id = result["batch_id"]
        svc._run_import(batch_id, token, "skip")

        batch = db.query(SignageImportBatch).filter_by(id=batch_id).first()
        assert batch.status == "success", (batch.status, batch.error_detail)
        assert batch.created == 3 and batch.failed == 0, batch.created

        rows = db.query(Signage).order_by(Signage.code).all()
        assert [r.code for r in rows] == ["Z-03-05-001", "Z-03-05-002", "Z-03-05-003"], [
            r.code for r in rows
        ]
        assert all(r.source == "field_capture" for r in rows)
        assert all(r.external_ref for r in rows)
        assert all(r.captured_at for r in rows)
        # 材质 / 尺寸需随采集包写入台账
        assert all(r.material == "亚克力" for r in rows), [r.material for r in rows]
        assert all(r.size_spec == "600×400mm" for r in rows), [r.size_spec for r in rows]
        # 工艺随采集包写入台账
        assert all(r.craft and "亚克力激光雕刻" in r.craft for r in rows), [r.craft for r in rows]
        # 供应商与安装日期随采集包写入台账（现场选填，包内有值就必须落库）
        assert all(r.manufacturer == "亚克力制作厂" for r in rows), [r.manufacturer for r in rows]
        assert all(r.install_date is not None for r in rows), [r.install_date for r in rows]

        for row in rows:
            photo = os.path.join(UPLOAD_ROOT, *row.installation_photo.split("/"))
            assert os.path.isfile(photo), photo
            thumb = os.path.join(os.path.dirname(photo), "thumb_" + os.path.basename(photo))
            assert os.path.isfile(thumb), thumb
        print("    编码 / 照片 / 缩略图 / 报告均正常")

        assert batch.report_path and os.path.isfile(batch.report_path)
        print("[4] 结果报告：", os.path.basename(batch.report_path))

        print("[5] 整包幂等")
        summary2 = svc.preview_package(db, contents, "capture_test.zip", "admin")
        assert summary2["duplicated"] == 3, summary2
        try:
            svc.commit_package(db, summary2["preview_token"], "admin")
            raise AssertionError("同一采集包重复提交应被拒绝")
        except svc.PackageError as exc:
            print("    已拒绝：", exc)

        print("[6] 记录级幂等（同 client_uuid 重新打包）")
        with zipfile.ZipFile(io.BytesIO(contents)) as zf:
            manifest = zf.read("manifest.json")
        # 复用原包内容重新打包（字节不同 → 通过整包哈希校验），模拟采集端重发
        payload = json.loads(manifest.decode("utf-8"))
        rebuilt = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(contents)) as src, zipfile.ZipFile(rebuilt, "w") as dst:
            for item in src.infolist():
                if item.filename == "manifest.json":
                    dst.writestr(item.filename, json.dumps(payload, ensure_ascii=False))
                else:
                    dst.writestr(item.filename, src.read(item.filename))
        resent = rebuilt.getvalue()

        summary3 = svc.preview_package(db, resent, "capture_resent.zip", "admin")
        assert summary3["duplicated"] == 3, summary3
        result3 = svc.commit_package(db, summary3["preview_token"], "admin")
        svc._run_import(result3["batch_id"], summary3["preview_token"], "skip")
        batch3 = db.query(SignageImportBatch).filter_by(id=result3["batch_id"]).first()
        assert batch3.status == "success", (batch3.status, batch3.error_detail)
        assert batch3.created == 0 and batch3.skipped == 3, (batch3.created, batch3.skipped)
        assert db.query(Signage).count() == 3
        print("    重复记录全部跳过，台账未产生重复")

        print("[7] 单条失败不阻断整批（含未知分类）")
        base = build_package(count=3, start_name=10)
        with zipfile.ZipFile(io.BytesIO(base)) as src:
            bad_manifest = json.loads(src.read("manifest.json").decode("utf-8"))
            bad_images = {
                name: src.read(name) for name in src.namelist() if name.startswith("images/")
            }
        # 真实场景里「分类不存在」意味着名称与编码都不在内网字典中；
        # 只改名称会导致按编码对齐成功（这正是改名兜底逻辑的预期行为）。
        bad_manifest["records"][1]["category"] = "不存在的分类"
        bad_manifest["records"][1]["category_code"] = "NOPE"
        rebuilt_bad = io.BytesIO()
        with zipfile.ZipFile(rebuilt_bad, "w") as dst:
            dst.writestr("manifest.json", json.dumps(bad_manifest, ensure_ascii=False))
            for name, data in bad_images.items():
                dst.writestr(name, data)

        bad_summary = svc.preview_package(db, rebuilt_bad.getvalue(), "capture_bad.zip", "admin")
        assert bad_summary["unknown_categories"] == ["不存在的分类"], bad_summary
        bad_result = svc.commit_package(db, bad_summary["preview_token"], "admin")
        svc._run_import(bad_result["batch_id"], bad_summary["preview_token"], "skip")
        bad_batch = db.query(SignageImportBatch).filter_by(id=bad_result["batch_id"]).first()
        assert bad_batch.created == 2 and bad_batch.failed == 1, (
            bad_batch.created, bad_batch.failed, bad_batch.error_detail
        )
        assert db.query(Signage).count() == 5
        assert bad_batch.report_path and os.path.isfile(bad_batch.report_path)
        print("    成功 2 / 失败 1，报告已生成，整批未被中断")

        print("[8] 跨人重复提示 + 采集进度")
        dup_pkg = build_package(count=2, start_name=1)  # 与首批同名、不同 client_uuid
        dup_summary = svc.preview_package(db, dup_pkg, "capture_dup.zip", "admin")
        assert dup_summary["duplicated"] == 0, dup_summary
        assert dup_summary["suspected_duplicate_count"] == 2, dup_summary["suspected_duplicates"]
        assert dup_summary["within_package_duplicates"] == 0, dup_summary
        progress = svc.progress_by_floor(db)
        assert sum(item["count"] for item in progress) == 5, progress
        print("    疑似重复 2 条，进度合计 5 块")

        print("[9] 字典强校验（不一致需显式强制导入）")
        mismatch_pkg = build_package(count=1, start_name=20, dict_version="deadbeef")
        mismatch_summary = svc.preview_package(db, mismatch_pkg, "capture_mismatch.zip", "admin")
        assert mismatch_summary["dict_version_match"] is False, mismatch_summary
        try:
            svc.commit_package(db, mismatch_summary["preview_token"], "admin")
            raise AssertionError("字典版本不一致时默认应拒绝导入")
        except svc.PackageError as exc:
            print("    默认已拒绝：", exc)
        forced = svc.commit_package(db, mismatch_summary["preview_token"], "admin", force_dict=True)
        svc._run_import(forced["batch_id"], mismatch_summary["preview_token"], "skip")
        forced_batch = db.query(SignageImportBatch).filter_by(id=forced["batch_id"]).first()
        assert forced_batch.created == 1, (forced_batch.created, forced_batch.error_detail)
        assert db.query(Signage).count() == 6
        print("    强制导入成功，台账 6 条")

        print("[10] on_conflict=update：覆盖内容字段但不改编码/状态")
        target = db.query(Signage).filter(Signage.name == "测试标识020").first()
        assert target is not None
        original_code = target.code
        target.status = "damaged"  # 模拟内业已登记破损，重复导入不得覆盖
        db.commit()

        base_update = build_package(count=1, start_name=30)
        with zipfile.ZipFile(io.BytesIO(base_update)) as src:
            update_payload = json.loads(src.read("manifest.json").decode("utf-8"))
            update_images = {
                name: src.read(name) for name in src.namelist() if name.startswith("images/")
            }
        update_payload["records"][0]["client_uuid"] = target.external_ref
        update_payload["records"][0]["name"] = "测试标识020-改"
        update_payload["records"][0]["location_desc"] = "更新后的位置"
        rebuilt_update = io.BytesIO()
        with zipfile.ZipFile(rebuilt_update, "w") as dst:
            dst.writestr("manifest.json", json.dumps(update_payload, ensure_ascii=False))
            for name, data in update_images.items():
                dst.writestr(name, data)

        update_summary = svc.preview_package(db, rebuilt_update.getvalue(), "capture_update.zip", "admin")
        assert update_summary["duplicated"] == 1, update_summary
        update_result = svc.commit_package(
            db, update_summary["preview_token"], "admin", on_conflict="update",
        )
        svc._run_import(update_result["batch_id"], update_summary["preview_token"], "update")
        update_batch = db.query(SignageImportBatch).filter_by(id=update_result["batch_id"]).first()
        assert update_batch.created == 0 and update_batch.updated == 1, (
            update_batch.created, update_batch.updated, update_batch.error_detail
        )

        updated = db.query(Signage).filter(Signage.external_ref == target.external_ref).first()
        assert updated.name == "测试标识020-改", updated.name
        assert updated.location_desc == "更新后的位置", updated.location_desc
        assert updated.code == original_code, (updated.code, original_code)
        assert updated.status == "damaged", updated.status
        assert db.query(Signage).count() == 6
        print("    字段已更新，编码与状态保持不变，台账未新增")

        print("[11] 分类改名后按 code 自动对齐")
        rename_pkg = build_package(count=2, start_name=40)  # 默认分类「门牌 / MP」
        category = db.query(SignageCategory).filter(SignageCategory.code == "MP").first()
        assert category is not None
        original_name = category.name
        category.name = "门牌标识"
        db.commit()
        try:
            rename_summary = svc.preview_package(db, rename_pkg, "capture_rename.zip", "admin")
            assert rename_summary["unknown_categories"] == [], rename_summary["unknown_categories"]
            assert rename_summary["remapped_categories"] == [
                {"from": original_name, "to": "门牌标识", "count": 2}
            ], rename_summary["remapped_categories"]
            rename_result = svc.commit_package(db, rename_summary["preview_token"], "admin")
            svc._run_import(rename_result["batch_id"], rename_summary["preview_token"], "skip")
            rename_batch = db.query(SignageImportBatch).filter_by(id=rename_result["batch_id"]).first()
            assert rename_batch.created == 2, (rename_batch.created, rename_batch.error_detail)
            renamed_rows = db.query(Signage).filter(Signage.category == "门牌标识").all()
            assert len(renamed_rows) == 2, [r.category for r in renamed_rows]
            print("    旧名「门牌」已按编码 MP 对齐为「门牌标识」，2 条全部入库")
        finally:
            category.name = original_name
            db.commit()

        print("[12] 楼栋/楼层改名后按编号对齐")
        location_pkg = build_package(count=2, start_name=50, building_no="03", floor_no="05")
        building = db.query(Building).filter(Building.name == "3号楼").first()
        floor = db.query(Floor).filter(Floor.building_id == building.id, Floor.floor_number == "F5").first()
        assert building is not None and floor is not None
        building.name = "3号住院楼"
        floor.floor_number = "F05"
        db.commit()
        try:
            location_summary = svc.preview_package(db, location_pkg, "capture_relocate.zip", "admin")
            assert location_summary["unknown_floors"] == [], location_summary["unknown_floors"]
            assert location_summary["remapped_locations"] == [
                {"from": "3号楼/F5", "to": "3号住院楼/F05", "count": 2}
            ], location_summary["remapped_locations"]
            location_result = svc.commit_package(db, location_summary["preview_token"], "admin")
            svc._run_import(location_result["batch_id"], location_summary["preview_token"], "skip")
            location_batch = db.query(SignageImportBatch).filter_by(id=location_result["batch_id"]).first()
            assert location_batch.created == 2, (location_batch.created, location_batch.error_detail)
            relocated = db.query(Signage).filter(Signage.building == "3号住院楼").all()
            assert len(relocated) == 2, [r.building for r in relocated]
            assert all(row.floor == "F05" for row in relocated)
            print("    旧位置「3号楼/F5」已按编号 03/05 对齐为「3号住院楼/F05」")
        finally:
            building.name = "3号楼"
            floor.floor_number = "F5"
            db.commit()

        print("\n全部断言通过")
    finally:
        db.close()
        shutil.rmtree(_TEMP_ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
