# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-11-02] 内网角色到公网协作角色的映射契约。

内外网此前各有一套角色词典且零交集，内网下发的角色在公网只是死数据、
从不参与鉴权，实际权限要在公网二次人工勾选。本模块建立唯一映射契约：

  1. 内网是权威来源：内网角色按固定规则映射为公网协作角色，随基线下发；
  2. 公网按基线建议自动授权；公网管理员的本地修改保留为本地覆盖并展示差异；
  3. 映射契约带版本号，随 manifest 下发，两端可识别契约是否一致。
"""

from __future__ import annotations

# 公网协作角色白名单（与公网侧 PORTAL_ROLES 保持一致）
PORTAL_ROLES: tuple[str, ...] = ("admin", "designer", "inspector")

# 内网角色到公网协作角色的映射
#   admin_manager：内网超管，公网协作权限需显式授权，不自动下发
#   dept_manager：科室管理员，默认承担现场巡检
#   brand_staff：品牌部员工，默认承担协作需求
#   employee / purchaser：内网职责不含外网协作，不自动下发
INTERNAL_ROLE_TO_PORTAL_ROLES: dict[str, tuple[str, ...]] = {
    "admin_manager": (),
    "dept_manager": ("inspector",),
    "brand_staff": ("designer",),
    "employee": (),
    "purchaser": (),
}

# 映射契约版本：映射规则变更时递增，随 manifest 下发
ROLE_MAPPING_VERSION = "1"


def map_internal_roles(role_names) -> list[str]:
    """内网角色名集合转公网协作角色集合（去重且保持映射顺序）。"""
    result: list[str] = []
    for name in role_names or ():
        for portal_role in INTERNAL_ROLE_TO_PORTAL_ROLES.get((name or "").strip(), ()):
            if portal_role not in result:
                result.append(portal_role)
    return result


def validate_portal_roles(roles) -> list[str]:
    """校验公网协作角色白名单，非法值抛 ValueError（对外 400）。

    接受 list 或逗号分隔字符串，去重且保持给定顺序。
    """
    if roles is None:
        return []
    if isinstance(roles, str):
        candidates = [item.strip() for item in roles.split(",") if item.strip()]
    elif isinstance(roles, (list, tuple)):
        candidates = [str(item).strip() for item in roles if str(item).strip()]
    else:
        raise ValueError("公网协作角色必须是字符串或数组")

    result: list[str] = []
    for candidate in candidates:
        if candidate not in PORTAL_ROLES:
            raise ValueError(
                "非法的公网协作角色: %s（可选: %s）" % (candidate, "、".join(PORTAL_ROLES))
            )
        if candidate not in result:
            result.append(candidate)
    return result


def resolve_portal_roles(internal_roles, explicit_roles=None) -> list[str]:
    """计算下发给公网的建议协作角色。

    优先级：内网显式指定高于内网角色自动映射；显式指定为空或非法时回退到映射结果。
    """
    try:
        explicit = validate_portal_roles(explicit_roles)
    except ValueError:
        explicit = []
    if explicit:
        return explicit
    return map_internal_roles(internal_roles)
