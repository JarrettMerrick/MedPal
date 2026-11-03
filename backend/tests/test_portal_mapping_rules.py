# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""外网账号映射规则自测：工号即账号。

运行：
    cd backend
    python tests/test_portal_mapping_rules.py

隔离：临时 DATA_ROOT 与 SQLite，不触碰项目 data/。
"""

import os
import shutil
import sys
import tempfile

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_portal_mapping_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(TEMP_ROOT, 'medical.db')}"
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from fastapi import HTTPException  # noqa: E402

from app import models  # noqa: E402,F401
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models.portal_sync import PortalBaseline, PortalExternalUser  # noqa: E402
from app.models.user import User  # noqa: E402
from app.routers.portal_sync import (  # noqa: E402
    PortalUserIn, create_portal_user, delete_baseline, delete_portal_user, update_portal_user,
)
from app.services.portal_baseline_service import _next_version  # noqa: E402
from app.utils import beijing_now  # noqa: E402
from app.routers.users import update_portal_access  # noqa: E402
from app.dependencies import require_feature_enabled  # noqa: E402
from app.routers.feature_settings import FEATURE_META  # noqa: E402
from app.services.auth_service import get_default_password  # noqa: E402
from app.services.portal_baseline_service import _user_rows  # noqa: E402
from app.services.system_config_service import (  # noqa: E402
    FEATURE_MFRP_KEY, get_feature_flags, update_config,
)


def expect_400(func, detail_part: str) -> None:
    try:
        func()
    except HTTPException as exc:
        assert exc.status_code == 400, exc.status_code
        assert detail_part in str(exc.detail), exc.detail
        return
    raise AssertionError("预期返回 400，但实际成功")


def main():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        admin = User(
            employee_id="admin", name="管理员", password_hash="x",
            role="admin_manager", is_active=True,
        )
        db.add_all([
            admin,
            User(employee_id="E10086", name="李四", password_hash="x", role="employee", is_active=True),
            User(employee_id="E10087", name="王五", password_hash="x", role="employee", is_active=True),
        ])
        db.commit()

        print("[1] 正式员工：只能从用户管理开关开通")
        opened = update_portal_access("E10086", {"enabled": True}, None, admin, db)
        assert opened["portal_enabled"] is True
        row = db.query(PortalExternalUser).filter(
            PortalExternalUser.employee_id == "E10086"
        ).first()
        assert row and row.username == "E10086", row

        print("[2] 账号映射新增员工被拒绝")
        expect_400(lambda: create_portal_user(
            payload=PortalUserIn(employee_id="E10087", display_name="重复"),
            request=None, current_user=admin, db=db,
        ), "用户管理")

        print("[3] 外协：必须 guest_ 前缀")
        guest = create_portal_user(
            payload=PortalUserIn(username="guest_ext01", employee_id="", display_name="外协"),
            request=None, current_user=admin, db=db,
        )
        assert guest["username"] == "guest_ext01" and not guest["employee_id"]
        expect_400(lambda: create_portal_user(
            payload=PortalUserIn(username="outsource01", employee_id="", display_name="外协"),
            request=None, current_user=admin, db=db,
        ), "guest_")

        print("[4] 历史映射导出时按工号对齐")
        legacy = PortalExternalUser(
            username="designer02", employee_id="E10087", display_name="王五",
            roles="designer", is_active=True, created_by="admin",
        )
        db.add(legacy)
        db.commit()
        db.refresh(legacy)
        users = _user_rows(db)
        matched = [item for item in users if item["employee_id"] == "E10087"]
        assert matched and matched[0]["username"] == "E10087", matched

        print("[5] 编辑历史映射时账号自动改为工号")
        updated = update_portal_user(
            user_id=legacy.id,
            payload=PortalUserIn(employee_id="E10087", display_name="王五", roles="designer"),
            request=None, current_user=admin, db=db,
        )
        assert updated["username"] == "E10087", updated

        print("[6] 用户管理开关：开启后导出带初始口令，关闭后导出停用")
        plain = User(
            employee_id="E10088", name="赵六", password_hash="x",
            role="employee", is_active=True,
        )
        db.add(plain)
        db.commit()
        opened = update_portal_access("E10088", {"enabled": True}, None, admin, db)
        assert opened["portal_enabled"] is True
        active_rows = [item for item in _user_rows(db) if item["employee_id"] == "E10088"]
        assert active_rows, "开启映射后应出现在基线人员列表"
        assert active_rows[0]["username"] == "E10088"
        assert active_rows[0]["status"] == "active"
        assert active_rows[0]["initial_password"] == get_default_password(db, "E10088")

        update_portal_access("E10088", {"enabled": False}, None, admin, db)
        disabled_rows = [item for item in _user_rows(db) if item["employee_id"] == "E10088"]
        assert disabled_rows, "关闭映射后仍需下发停用状态"
        assert disabled_rows[0]["status"] == "disabled"
        assert "initial_password" not in disabled_rows[0]

        print("[7] 内网账号禁用时禁止开启外网映射")
        plain.is_active = False
        db.commit()
        try:
            update_portal_access("E10088", {"enabled": True}, None, admin, db)
        except HTTPException as exc:
            assert exc.status_code == 400
        else:
            raise AssertionError("内网账号禁用时不应允许开启外网映射")

        print("[8] MFRP服务开关：关闭后接口 403，重新开启恢复")
        assert get_feature_flags(db).get("mfrp") is True
        assert any(item["key"] == "mfrp" for item in FEATURE_META), "功能开关页应包含 MFRP服务"
        checker = require_feature_enabled("mfrp")
        checker(db=db)  # 默认开启，不抛异常
        update_config(db, FEATURE_MFRP_KEY, "0", "admin")
        db.commit()
        try:
            checker(db=db)
        except HTTPException as exc:
            assert exc.status_code == 403, exc.status_code
            assert "MFRP服务" in str(exc.detail), exc.detail
        else:
            raise AssertionError("关闭 MFRP服务后接口应返回 403")
        update_config(db, FEATURE_MFRP_KEY, "1", "admin")
        db.commit()
        checker(db=db)

        print("[9] 映射一律禁止删除，只能停用")
        mapped = db.query(PortalExternalUser).filter(
            PortalExternalUser.employee_id == "E10086"
        ).first()
        try:
            delete_portal_user(mapped.id, admin, db)
        except HTTPException as exc:
            assert exc.status_code == 400, exc.status_code
            assert "停用" in str(exc.detail), exc.detail
        else:
            raise AssertionError("账号映射不应允许删除")

        print("[10] 基线历史删除：仅超管、可删最新、计数器不回退")
        stamp = beijing_now().strftime("%Y%m%d")
        records = []
        paths = []
        for seq in (1, 2, 3):
            path = os.path.join(TEMP_ROOT, f"baseline-{seq}.zip")
            with open(path, "wb") as handle:
                handle.write(b"test")
            paths.append(path)
            record = PortalBaseline(
                baseline_version=f"BL-{stamp}-{seq:02d}-test{seq:04d}",
                package_name=f"baseline-{seq}.zip",
                file_path=path,
                operator="admin",
            )
            db.add(record)
            records.append(record)
        db.commit()
        for record in records:
            db.refresh(record)

        employee = db.query(User).filter(User.employee_id == "E10086").first()
        try:
            delete_baseline(records[1].id, None, employee, db)
        except HTTPException as exc:
            assert exc.status_code == 403, exc.status_code
        else:
            raise AssertionError("非超级管理员不应能删除基线")

        deleted = delete_baseline(records[1].id, None, admin, db)
        assert deleted["id"] == records[1].id
        assert not os.path.exists(paths[1]), "删除记录时应同步清理基线包文件"

        # 计数器首次使用会按现有最大序号回填：03 存在 → 下一个是 04
        assert _next_version(db).split("-")[2] == "04"

        # 最新基线也允许删除；计数器已持久化为 4，下一个必须是 05，不因删除回退
        delete_baseline(records[2].id, None, admin, db)
        assert not os.path.exists(paths[2]), "删除最新基线也应清理文件"
        assert _next_version(db).split("-")[2] == "05", "删除最新基线后版本序号仍应递增"

        print("[OK] 外网账号映射规则自测通过")
    finally:
        db.close()
        shutil.rmtree(TEMP_ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
