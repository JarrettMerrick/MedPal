# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""账号权限现状盘点自测

运行：
    cd backend
    python tests/test_role_permission_report.py

隔离：临时 DATA_ROOT 与 SQLite，不触碰项目 data/。

覆盖：
  1. 报告逐账号一行，覆盖全部账号；
  2. 多角色权限取并集、科室范围取最宽；
  3. 双轨数据源异常：仅主角色镜像、主角色未在关联表；
  4. 权限空洞：无权限点、权限点过少；
  5. 范围与权限不匹配：所有科室却无查看类权限；
  6. 外网账号映射对照：缺公网角色时标记异常；
  7. 摘要统计与排序。
"""

import os
import shutil
import sys
import tempfile

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_role_report_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(TEMP_ROOT, 'medical.db')}"
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app import models  # noqa: E402,F401
from app.database import Base, SessionLocal, engine, get_db  # noqa: E402
from app.dependencies import get_current_user  # noqa: E402
from app.main import app  # noqa: E402
from app.models.portal_sync import PortalExternalUser  # noqa: E402
from app.models.role import Permission, Role, user_roles  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services.role_report_service import (  # noqa: E402
    build_account_permission_report,
    summarize_report,
)

Base.metadata.create_all(bind=engine)
db = SessionLocal()


def _mk_permission(name, display_name, category="staff"):
    perm = Permission(name=name, display_name=display_name, category=category)
    db.add(perm)
    db.flush()
    return perm


def _mk_role(name, display_name, scope, permissions):
    role = Role(
        name=name,
        display_name=display_name,
        is_system=True,
        department_scope=scope,
        work_type_scope="all",
    )
    role.permissions = list(permissions)
    db.add(role)
    db.flush()
    return role


def _mk_user(employee_id, role_name, name="测试用户", department="内科"):
    user = User(
        employee_id=employee_id,
        name=name,
        password_hash="x",
        role=role_name,
        department=department,
        is_active=True,
    )
    db.add(user)
    db.flush()
    return user


def _link(employee_id, role):
    db.execute(
        user_roles.insert().values(employee_id=employee_id, role_id=role.id)
    )


def _by_id(report, employee_id):
    return next(item for item in report if item["employee_id"] == employee_id)


# ── 基础数据 ───────────────────────────────────────────────
perm_staff_view = _mk_permission("staff.view", "查看人员")
perm_data_export = _mk_permission("data.export", "导出数据", category="data")
perm_task_view = _mk_permission("task.view", "查看需求", category="task")
perm_role_view = _mk_permission("role.view", "查看角色", category="role")

role_admin = _mk_role(
    "admin_manager", "超级管理员", "all",
    [perm_staff_view, perm_data_export, perm_task_view, perm_role_view],
)
role_emp = _mk_role("employee", "职员", "own", [perm_staff_view])
role_mgr = _mk_role("dept_manager", "科室管理员", "managed", [perm_task_view])
role_zero = _mk_role("purchaser", "采购职能", "all", [])

# 1) 正常超管
admin = _mk_user("900001", "admin_manager", "张明远")
_link("900001", role_admin)

# 2) 单角色、权限过少
emp = _mk_user("900002", "employee", "李静怡")
_link("900002", role_emp)

# 3) 仅主角色镜像、无 user_roles 关联
_mk_user("900003", "employee", "王海涛")

# 4) 零权限 + 范围为所有科室
zero = _mk_user("900004", "purchaser", "陈晓雯")
_link("900004", role_zero)

# 5) 主角色不在关联表内
mismatch = _mk_user("900005", "admin_manager", "赵启帆")
_link("900005", role_emp)

# 6) 外网账号映射但未配置公网角色
db.add(
    PortalExternalUser(
        username="900002",
        employee_id="900002",
        display_name="李静怡",
        department="内科",
        roles="",
        is_active=True,
    )
)
db.commit()

report = build_account_permission_report(db)

# [1] 覆盖全部账号且按工号排序
assert len(report) == 5, f"报告条数应为 5，实际 {len(report)}"
assert [item["employee_id"] for item in report] == sorted(
    item["employee_id"] for item in report
), "报告应按工号升序"

# [2] 多角色权限并集 + 范围取最宽
admin_item = _by_id(report, "900001")
assert admin_item["permission_count"] == 4, admin_item["permission_count"]
assert admin_item["department_scope"] == "all", admin_item["department_scope"]
assert admin_item["issues"] == [], admin_item["issues"]

# [3] 仅主角色镜像 → role_link_missing
mirror_item = _by_id(report, "900003")
assert "role_link_missing" in mirror_item["issues"], mirror_item["issues"]
# 回退到主角色后仍能算出权限
assert mirror_item["permission_count"] == 1, mirror_item["permission_count"]

# [4] 主角色未在关联表 → primary_role_not_linked
mismatch_item = _by_id(report, "900005")
assert "primary_role_not_linked" in mismatch_item["issues"], mismatch_item["issues"]
# 权限取关联表角色的并集
assert mismatch_item["permission_count"] == 1, mismatch_item["permission_count"]

# [5] 权限空洞：无权限点 + 权限过少
zero_item = _by_id(report, "900004")
assert "no_permission" in zero_item["issues"], zero_item["issues"]
assert "scope_all_but_no_read" in zero_item["issues"], zero_item["issues"]
emp_item = _by_id(report, "900002")
assert "permission_too_few" in emp_item["issues"], emp_item["issues"]

# [6] 外网账号对照与公网角色缺失标记
assert emp_item["has_portal_account"] is True
assert emp_item["portal_username"] == "900002"
assert "portal_role_empty" in emp_item["issues"], emp_item["issues"]
assert _by_id(report, "900001")["has_portal_account"] is False

# [7] 摘要统计
summary = summarize_report(report)
assert summary["total"] == 5, summary
assert summary["with_portal_account"] == 1, summary
assert summary["issue_counts"]["no_permission"] == 1, summary
assert summary["issue_counts"]["role_link_missing"] == 1, summary

print("[1] 报告覆盖全部账号并按工号排序")
print("[2] 多角色权限并集与科室范围取最宽")
print("[3] 双轨数据源异常可识别")
print("[4] 权限空洞可识别")
print("[5] 范围与权限不匹配可识别")
print("[6] 外网账号对照与公网角色缺失可识别")
print("[7] 摘要统计正确")

# ── HTTP 层：超管可查看，非超管 403 ────────────────────────
from fastapi.testclient import TestClient  # noqa: E402

admin_user = db.query(User).filter(User.employee_id == "900001").first()
emp_user = db.query(User).filter(User.employee_id == "900002").first()


def _override_db():
    yield db


app.dependency_overrides[get_db] = _override_db
client = TestClient(app)

app.dependency_overrides[get_current_user] = lambda: admin_user
resp = client.get("/api/roles/account-permission-report")
assert resp.status_code == 200, resp.status_code
body = resp.json()
assert body["summary"]["total"] == 5, body["summary"]
assert len(body["items"]) == 5, len(body["items"])

app.dependency_overrides[get_current_user] = lambda: emp_user
resp = client.get("/api/roles/account-permission-report")
assert resp.status_code == 403, resp.status_code

app.dependency_overrides.clear()
print("[8] 盘点接口仅超管可访问（超管 200 / 非超管 403）")
print("[OK] 账号权限现状盘点自测通过")

db.close()
shutil.rmtree(TEMP_ROOT, ignore_errors=True)
