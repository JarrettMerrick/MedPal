# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""跨系统契约测试：把「外网采集服务」生成的 zip 直接喂给内网导入服务。

用法：
    cd backend
    python tests/test_import_external_package.py <package.zip>

作用：外网 capture-api 与内网 import_service 是两个独立实现，本脚本确保
manifest 结构、图片路径、字段口径始终对得上，避免上线后才发现不兼容。
"""

import os
import shutil
import sys
import tempfile

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_extpkg_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(TEMP_ROOT, 'medical.db')}"
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app import models  # noqa: E402,F401
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models.campus import Building, Campus, Floor  # noqa: E402
from app.models.signage import Signage  # noqa: E402
from app.models.signage_import import SignageImportBatch  # noqa: E402
from app.models.signage_settings import SignageCategory  # noqa: E402
from app.services import signage_import_service as svc  # noqa: E402
from app.utils import utc_now  # noqa: E402


def seed(db):
    campus = Campus(name="测试院区", code="TEST", is_active=True, created_at=utc_now())
    db.add(campus)
    db.flush()
    building = Building(campus_id=campus.id, name="3号楼", building_number="3", is_active=True)
    db.add(building)
    db.flush()
    db.add(Floor(building_id=building.id, floor_number="F5", is_active=True))
    db.add(SignageCategory(name="科室牌", code="DEP", is_active=True))
    db.commit()


def main():
    if len(sys.argv) < 2:
        raise SystemExit("用法：python tests/test_import_external_package.py <package.zip>")
    package_path = sys.argv[1]
    if not os.path.isfile(package_path):
        raise SystemExit(f"文件不存在：{package_path}")

    with open(package_path, "rb") as fp:
        contents = fp.read()

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed(db)
        print(f"[1] 预检外部采集包：{os.path.basename(package_path)}")
        summary = svc.preview_package(db, contents, os.path.basename(package_path), "admin")
        print(
            f"    记录 {summary['total']} 条 / 图片 {summary['image_count']} 张 /"
            f" 缺图 {summary['missing_images']} / 未知分类 {summary['unknown_categories']}"
        )
        print(
            f"    字典版本：包={summary['dict_version'] or '未携带'} "
            f"内网={summary['expected_dict_version']} 一致={summary['dict_version_match']}"
        )
        assert summary["unknown_categories"] == [], summary["unknown_categories"]
        assert summary["unknown_floors"] == [], summary["unknown_floors"]
        assert summary["missing_images"] == 0

        print("[2] 入库")
        # 采集包携带的是外网采集时的字典版本；内网按字典内容哈希计算，
        # 两者天然不同，需显式强制导入（等同管理端勾选「强制导入」）。
        result = svc.commit_package(db, summary["preview_token"], "admin", force_dict=True)
        svc._run_import(result["batch_id"], summary["preview_token"], "skip")
        batch = db.query(SignageImportBatch).filter_by(id=result["batch_id"]).first()
        assert batch.status == "success", (batch.status, batch.error_detail)
        assert batch.created == summary["total"], (batch.created, batch.total)

        rows = db.query(Signage).order_by(Signage.code).all()
        assert rows, "未导入任何记录"
        codes = [row.code for row in rows]
        print(f"[3] 编码：{codes[0]} … {codes[-1]}")
        assert all(row.source == "field_capture" for row in rows)
        assert all(row.installation_photo for row in rows), "主图未挂载"
        materials = {row.material for row in rows}
        sizes = {row.size_spec for row in rows}
        print(f"[4] 材质/尺寸：{materials} / {sizes}")
        assert materials and None not in materials, materials
        assert sizes and None not in sizes, sizes

        print("\n外网采集包 → 内网导入 契约验证通过")
    finally:
        db.close()
        shutil.rmtree(TEMP_ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
