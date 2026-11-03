# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""内网角色体系整改自测（互补化 / 策略收敛 / 范围口径统一）"""

import os
import shutil
import sys
import tempfile

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_role_refactor_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(TEMP_ROOT, "medical.db")
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app import models  # noqa: E402,F401
from sqlalchemy import text  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.dependencies import get_role_dept_scope  # noqa: E402
from app.models.role import Permission, Role  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import role_initializer  # noqa: E402

Base.metadata.create_all(bind=engine)
db = SessionLocal()


def _perm_names(role: Role) -> set:
    """直接查关联表，避免 ORM 会话状态影响断言。"""
    rows = db.execute(
        text(
            "SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id"
            " WHERE rp.role_id = :r"
        ),
        {"r": role.id},
    ).fetchall()
    return {row[0] for row in rows}


def _has_perm(role: Role, perm_name: str) -> bool:
    rows = db.execute(
        text(
            "SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id"
            " WHERE rp.role_id = :r AND p.name = :n LIMIT 1"
        ),
        {"r": role.id, "n": perm_name},
    ).fetchall()
    return len(rows) > 0


def _grant(role: Role, perm_name: str) -> None:
    """模拟管理员在角色管理里授予权限（直接写关联表）。"""
    perm_id = db.execute(
        text("SELECT id FROM permissions WHERE name = :n"), {"n": perm_name},
    ).scalar()
    db.execute(
        text(
            "INSERT OR IGNORE INTO role_permissions(role_id, permission_id) VALUES(:r, :p)"
        ),
        {"r": role.id, "p": perm_id},
    )
    db.commit()


def _revoke(role: Role, perm_name: str) -> None:
    """模拟管理员在角色管理里回收权限。"""
    perm_id = db.execute(
        text("SELECT id FROM permissions WHERE name = :n"), {"n": perm_name},
    ).scalar()
    db.execute(
        text("DELETE FROM role_permissions WHERE role_id = :r AND permission_id = :p"),
        {"r": role.id, "p": perm_id},
    )
    db.commit()


def _role(name: str) -> Role:
    return db.query(Role).filter(Role.name == name).first()


# ── 准备：初始化默认角色与权限 ─────────────────────────────
role_initializer.init_default_roles(db)
db.commit()

# [1] 预设角色默认口径互补化：无「角色包含链」
dept = _role("dept_manager")
brand = _role("brand_staff")
employee = _role("employee")
purchaser = _role("purchaser")
assert dept is not None and brand is not None and employee is not None and purchaser is not None

dept_perms = _perm_names(dept)
brand_perms = _perm_names(brand)
emp_perms = _perm_names(employee)
purch_perms = _perm_names(purchaser)

# 品牌部不再兼管人员/科室/账号维护（这些归科室管理员与超管）
assert "staff.create" not in brand_perms, brand_perms
assert "department.edit" not in brand_perms, brand_perms
assert "user.create" not in brand_perms, brand_perms
assert "staff.view" in brand_perms and "staff.copy_detail" in brand_perms

# 品牌部与科室管理员不再互相包含
assert not brand_perms.issubset(dept_perms)
assert not dept_perms.issubset(brand_perms)

# 采购职能不再是品牌部的子集
assert not purch_perms.issubset(brand_perms)

# 菜单空洞消除：文件库 / 宣传物料 / 站内信 / 协作需求录入
assert "file.view" in emp_perms, emp_perms
assert "file.view" in dept_perms, dept_perms
assert "file.view" in purch_perms, purch_perms
assert "promo.view" in purch_perms, purch_perms
assert "message.view" in purch_perms, purch_perms
assert "task.create" in dept_perms, dept_perms

# [2] 策略收敛：管理员在角色管理里的调整不再被重启悄悄改回
#     前置：先跑一次升级流程，把本次新增的权限点建出来（之后不再属于"新增"）
role_initializer._add_new_permissions(db)
db.commit()
# 管理员给科室管理员勾上 data.export（该权限点原本在科室管理员的禁止集合里）
_grant(dept, "data.export")
role_initializer._add_new_permissions(db)
db.commit()
assert _has_perm(dept, "data.export"), "管理员授予的权限被启动流程回收了"

# 反向：默认表里的权限被管理员回收后，不再每次启动补回
_grant(brand, "promo.manage")
_revoke(brand, "promo.manage")
assert not _has_perm(brand, "promo.manage")
role_initializer._add_new_permissions(db)
db.commit()
assert not _has_perm(brand, "promo.manage"), "管理员回收的权限被启动流程补回"

# [3] 默认口径变更只对齐「未被人工调整过」的角色
#     人工调整过的角色（权限集合不再等于旧默认口径）不会被整体替换
_grant(dept, "data.export")
role_initializer._add_new_permissions(db)
db.commit()
assert _has_perm(dept, "data.export"), "人工调整过的角色被默认口径覆盖"

# [4] 范围判定统一：多角色取最宽（不再只看主角色）
multi = User(employee_id="U90001", name="多角色", password_hash="x",
             role="employee", role_id=_role("employee").id, is_active=True)
multi.roles = [_role("employee"), _role("dept_manager")]
db.add(multi)
db.commit()
assert get_role_dept_scope(multi) == "managed", get_role_dept_scope(multi)

print("[1] 预设角色默认口径互补化")
print("[2] 授权策略收敛：现场配置可持久")
print("[3] 默认口径变更只对齐未人工调整的角色")
print("[4] 范围判定统一为多角色取最宽")
print("[OK] 内网角色体系整改自测通过")

db.close()
shutil.rmtree(TEMP_ROOT, ignore_errors=True)
