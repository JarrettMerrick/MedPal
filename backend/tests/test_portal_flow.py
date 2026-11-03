# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""外网协作站内网链路自测：基线导出 → 构造回传包 → 预检 → 导入 → 断言。

运行：
    cd backend
    python tests/test_portal_flow.py

隔离：使用临时 DATA_ROOT，不触碰项目 data/ 与真实数据库。
"""

import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import zipfile
from datetime import datetime, timezone

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_portal_flow_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(TEMP_ROOT, 'medical.db')}"
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from PIL import Image  # noqa: E402

from app import models  # noqa: E402,F401
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models.campus import Building, Campus, Floor  # noqa: E402
from app.models.portal_sync import PortalImportBatch  # noqa: E402
from app.models.signage import Signage, SignageInspection  # noqa: E402
from app.models.signage_settings import SignageCategory  # noqa: E402
from app.models.task import DesignTask, DesignTaskAttachment  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import portal_baseline_service, portal_import_service  # noqa: E402


def seed(db):
    db.add_all([
        User(employee_id="admin", name="管理员", password_hash="x", role="admin_manager", is_active=True),
        User(employee_id="E10086", name="李四", password_hash="x", role="employee", is_active=True),
        User(employee_id="E10087", name="王五", password_hash="x", role="employee", is_active=True),
        Campus(name="测试院区", code="TEST"),
    ])
    db.flush()
    db.add(Building(name="3号楼", building_number="3", campus_id=1))
    db.flush()
    db.add(Floor(building_id=1, floor_number="F5", floor_name="五层"))
    db.add(SignageCategory(name="门牌", code="MP", inspection_cycle_days=180))
    db.flush()
    db.add(Signage(
        code="Z-03-05-001", name="门诊药房", category="门牌", category_type="标识标牌",
        zone_type="楼层导视/宣传", campus="测试院区", building="3号楼", floor="F5",
        location_desc="东侧第1块", status="normal", validity_type="long_term",
    ))
    db.add(DesignTask(
        oa_no="REQ-TEST-001", queue_no="2610001", title="内网测试需求",
        status="queued", owner_user_id="E10086", applicant_user_id="E10086",
        need_production=False, external_visible=True, source="manual",
    ))
    db.commit()


def build_uplink(path: str, baseline_version: str):
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), (20, 120, 130)).save(buf, format="JPEG")
    photo = buf.getvalue()
    pdf = b"%PDF-1.4 test"
    task_uuid = "11111111-1111-4111-8111-111111111111"
    insp_uuid = "22222222-2222-4222-8222-222222222222"

    manifest = {
        "package_version": 1, "schema_version": "1.0", "package_type": "uplink",
        "package_id": "33333333-3333-4333-8333-333333333333",
        "group_id": "GRP-TEST", "part_no": 1, "part_total": 1,
        "direction": "external_to_internal",
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "baseline_version": baseline_version, "dict_version": "",
        "counts": {"new_tasks": 1, "task_files": 0, "inspections": 1, "photos": 1, "out_of_scope": 0},
        "files": ["collab/tasks.json", "inspection/inspections.json"],
    }
    tasks = {"new_tasks": [{
        "client_uuid": task_uuid, "external_no": "WX-20261030-001",
        "submitted_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "submitter": {"account": "designer01", "display_name": "李四", "employee_id": "E10086"},
        "title": "测试新增科室牌", "task_type": "signage", "requirement": "测试需求",
        "demand_date": "2026-11-20", "need_production": False, "production_spec": "",
        "attachments": [{
            "file_uuid": "44444444-4444-4444-8444-444444444444",
            "file": "collab/files/44444444-4444-4444-8444-444444444444.pdf",
            "original_name": "方案.pdf", "bytes": len(pdf),
            "sha256": hashlib.sha256(pdf).hexdigest(), "content_type": "application/pdf",
        }],
    }], "task_files": []}
    inspections = {"inspections": [{
        "client_uuid": insp_uuid, "signage_code": "Z-03-05-001", "baseline_version": baseline_version,
        "inspected_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "result": "damaged", "notes": "右下角起翘",
        "photo": "inspection/photos/22222222-2222-4222-8222-222222222222.jpg",
        "inspector": {"account": "inspector01", "display_name": "王五", "employee_id": "E10087"},
        "device_id": "test-device",
    }], "out_of_scope": []}

    checksums = {}
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        def write(name, data):
            zf.writestr(name, data)
            checksums[name] = hashlib.sha256(data).hexdigest()

        write("collab/files/44444444-4444-4444-8444-444444444444.pdf", pdf)
        write("inspection/photos/22222222-2222-4222-8222-222222222222.jpg", photo)
        write("collab/tasks.json", json.dumps(tasks, ensure_ascii=False).encode("utf-8"))
        write("inspection/inspections.json", json.dumps(inspections, ensure_ascii=False).encode("utf-8"))
        write("manifest.json", json.dumps(manifest, ensure_ascii=False).encode("utf-8"))
        zf.writestr("checksums.sha256", "\n".join(f"{v}  {k}" for k, v in checksums.items()).encode())


def main():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed(db)
        print("[1] 生成 baseline")
        baseline = portal_baseline_service.build_baseline(db, {
            "task_scope": {
                "include_active": True, "include_completed_days": 90,
                "share_mode": "flagged_or_owned", "max_attachment_mb": 50,
            },
            "inspection_scope": {"due": "all", "include_removed": False},
        }, db.query(User).filter(User.employee_id == "admin").first())
        assert baseline.task_count == 1, baseline.task_count
        assert baseline.target_count == 1, baseline.target_count
        with zipfile.ZipFile(baseline.file_path) as zf:
            assert "collab/tasks.json" in zf.namelist()
            version = json.loads(zf.read("manifest.json"))["baseline_version"]
        print(f"    版本 {version} / 任务 {baseline.task_count} / 目标 {baseline.target_count}")

        print("[2] 构造回传包并预检")
        uplink_path = os.path.join(TEMP_ROOT, "uplink.zip")
        build_uplink(uplink_path, version)
        summary = portal_import_service.preview_package(db, uplink_path, "uplink.zip", "admin")
        assert summary["counts"]["new_tasks"] == 1
        assert summary["counts"]["inspections"] == 1
        assert summary["unmapped_accounts"] == [], summary["unmapped_accounts"]

        print("[3] 提交并导入")
        result = portal_import_service.commit_package(db, summary["preview_token"], "admin", {
            "time_mode": "import", "owner_mode": "submitter",
            "default_owner": None, "force_dict": False, "force_baseline": False,
        })
        portal_import_service._run_import(result["batch_id"], summary["preview_token"], {
            "time_mode": "import", "owner_mode": "submitter", "default_owner": None,
        })
        db.expire_all()

        task = db.query(DesignTask).filter(DesignTask.external_no == "WX-20261030-001").first()
        assert task and task.oa_no == "WX-20261030-001"
        assert task.owner_user_id == "E10086"
        assert db.query(DesignTaskAttachment).count() == 1
        inspection = db.query(SignageInspection).filter(
            SignageInspection.external_ref == "22222222-2222-4222-8222-222222222222"
        ).first()
        assert inspection and inspection.photo
        signage = db.query(Signage).filter(Signage.code == "Z-03-05-001").first()
        assert signage.status == "damaged"
        batch = db.query(PortalImportBatch).filter(PortalImportBatch.id == result["batch_id"]).first()
        assert batch.status == "success", (batch.status, batch.error_detail)
        assert batch.created_tasks == 1 and batch.created_inspections == 1
        assert batch.report_path and os.path.isfile(batch.report_path)
        assert batch.receipt_path and os.path.isfile(batch.receipt_path)
        print(f"    批次 {batch.id}：需求 {batch.created_tasks} / 巡检 {batch.created_inspections} / 状态 {batch.status}")
        print("[OK] 外网协作站内网链路自测通过")
    finally:
        db.close()
        shutil.rmtree(TEMP_ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
