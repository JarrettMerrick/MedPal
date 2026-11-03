# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""内网角色到公网协作角色的映射契约自测

运行：
    cd backend
    python tests/test_portal_role_mapping.py

隔离：临时 DATA_ROOT 与 SQLite，不触碰项目 data/。

覆盖：
  1. 内网角色按映射表转换；
  2. 公网协作角色白名单校验；
  3. 建议角色优先级：内网显式指定 > 内网角色自动映射；
  4. 基线 users.json 下发建议角色与内网角色；
  5. 基线 manifest 带映射契约版本；
  6. 账号映射接口入参角色受白名单约束。
"""

import json
import os
import shutil
import sys
import tempfile
import zipfile

TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_role_mapping_")
os.environ["DATA_ROOT"] = TEMP_ROOT
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(TEMP_ROOT, "medical.db")
os.environ.setdefault("ENVIRONMENT", "development")

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from app import models  # noqa: E402,F401
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.models.portal_sync import PortalExternalUser  # noqa: E402
from app.models.user import User  # noqa: E402
from app.routers.portal_sync import PortalUserIn  # noqa: E402
from app.services.portal_baseline_service import build_baseline  # noqa: E402
from app.services.portal_role_mapping import (  # noqa: E402
    ROLE_MAPPING_VERSION,
    map_internal_roles,
    resolve_portal_roles,
    validate_portal_roles,
)

Base.metadata.create_all(bind=engine)
db = SessionLocal()

# [1] 内网角色按映射表转换
assert map_internal_roles(["dept_manager"]) == ["inspector"]
assert map_internal_roles(["brand_staff"]) == ["designer"]
assert map_internal_roles(["employee"]) == []
assert map_internal_roles(["admin_manager"]) == []
assert map_internal_roles(["brand_staff", "dept_manager"]) == ["designer", "inspector"]
assert map_internal_roles(None) == []

# [2] 公网协作角色白名单校验
assert validate_portal_roles("designer,inspector") == ["designer", "inspector"]
assert validate_portal_roles(["designer", "designer"]) == ["designer"]
assert validate_portal_roles("") == []
assert validate_portal_roles(None) == []
try:
    validate_portal_roles("root")
    raise AssertionError("非法角色应被拒绝")
except ValueError:
    pass

# [3] 建议角色优先级：显式指定 > 自动映射
assert resolve_portal_roles(["brand_staff"], "inspector") == ["inspector"]
assert resolve_portal_roles(["brand_staff"], "") == ["designer"]
assert resolve_portal_roles(["brand_staff"], "root") == ["designer"]

# ── 基线下发：建议角色与内网角色随包下发 ─────────────────────
operator = User(employee_id="admin", name="管理员", password_hash="x",
                role="admin_manager", is_active=True)
brand = User(employee_id="E20001", name="品牌专员", password_hash="x",
             role="brand_staff", department="品牌宣传部", is_active=True)
db.add_all([operator, brand])
db.flush()
db.add(
    PortalExternalUser(
        username="E20001",
        employee_id="E20001",
        display_name="品牌专员",
        department="品牌宣传部",
        roles="",
        is_active=True,
    )
)
db.commit()

record = build_baseline(db, {}, operator)
with zipfile.ZipFile(record.file_path) as zf:
    users_payload = json.loads(zf.read("collab/users.json").decode("utf-8"))
    manifest = json.loads(zf.read("manifest.json").decode("utf-8"))

entry = next(item for item in users_payload["users"] if item["employee_id"] == "E20001")
# [4] 内网角色映射出建议角色，并原样下发内网角色
assert entry["roles"] == ["designer"], entry
assert entry["internal_roles"] == ["brand_staff"], entry

# [5] manifest 带映射契约版本与公网角色白名单
assert manifest["role_mapping"]["version"] == ROLE_MAPPING_VERSION, manifest["role_mapping"]
assert "designer" in manifest["role_mapping"]["portal_roles"], manifest["role_mapping"]

# 显式指定优先：把映射角色改为 inspector 后重新生成
mapping = db.query(PortalExternalUser).filter(
    PortalExternalUser.employee_id == "E20001"
).first()
mapping.roles = "inspector"
db.commit()
record2 = build_baseline(db, {}, operator)
with zipfile.ZipFile(record2.file_path) as zf:
    users_payload2 = json.loads(zf.read("collab/users.json").decode("utf-8"))
entry2 = next(item for item in users_payload2["users"] if item["employee_id"] == "E20001")
assert entry2["roles"] == ["inspector"], entry2

# [6] 账号映射接口入参角色受白名单约束
try:
    PortalUserIn(username="guest_x1", roles="root")
    raise AssertionError("非法角色应被拒绝")
except Exception as exc:
    assert "非法的公网协作角色" in str(exc), str(exc)
normalized = PortalUserIn(username="guest_x2", roles="designer,designer,inspector")
assert normalized.roles == "designer,inspector", normalized.roles

print("[1] 内网角色按映射表转换")
print("[2] 公网协作角色白名单校验")
print("[3] 建议角色优先级：显式指定优先")
print("[4] 基线下发建议角色与内网角色")
print("[5] manifest 带映射契约版本")
print("[6] 账号映射入参角色受白名单约束")
print("[OK] 内网角色映射契约自测通过")

db.close()
shutil.rmtree(TEMP_ROOT, ignore_errors=True)
