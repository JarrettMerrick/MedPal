# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-11-02] 账号权限现状盘点

角色治理（预设角色互补化、双轨数据源收敛）动手之前，先把「现在到底谁能干什么」
一次性导出来，作为整改前的基线快照：

  1. 逐账号列出实际生效的角色、权限点与数据范围；
  2. 标出双轨数据源（users.role 镜像列 vs user_roles 关联表）的不一致账号；
  3. 标出「权限为零」「范围很宽却看不到数据」这类角色配置空洞；
  4. 标出与外网账号映射的对照情况，避免内外网两套角色各查各的。

本模块只读，不修改任何数据。
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.orm import Session, joinedload

from app.dependencies import ROLE_SUPER_ADMIN
from app.models.portal_sync import PortalExternalUser
from app.models.role import Role
from app.models.user import User

logger = logging.getLogger(__name__)

# 科室范围由窄到宽的排序（与 dependencies._SCOPE_RANK 语义一致）
_SCOPE_RANK = {"own": 1, "managed": 2, "all": 3}
_SCOPE_LABELS = {"own": "仅本科室", "managed": "管辖科室", "all": "所有科室"}

# 权限点数量低于该值视为「权限空洞」（如仅 5 项的采购职能）
MIN_PERMISSION_COUNT = 6

# 异常项编码 → 中文说明
ISSUE_LABELS = {
    "role_link_missing": "仅主角色镜像、缺 user_roles 关联",
    "primary_role_not_linked": "主角色未出现在关联表中",
    "no_permission": "无任何权限点",
    "permission_too_few": "权限点过少，菜单可能大面积不可见",
    "scope_all_but_no_read": "范围为所有科室但无任何查看类权限",
    "portal_role_empty": "有外网账号映射但未配置公网角色",
}


def _effective_roles(user: User) -> list[Role]:
    """账号实际生效的角色对象。

    [新增 2026-11-02] 与 dependencies.get_user_roles 保持同一口径：
    优先取 user_roles 关联表，为空时回退主角色列（兼容历史数据未回填）。
    """
    roles = [r for r in (user.roles or []) if r is not None]
    if not roles and user.role_obj is not None:
        roles = [user.role_obj]
    return roles


def _permission_names(roles: list[Role]) -> list[str]:
    """多角色权限点的并集（去重后按名称排序）。"""
    names: set[str] = set()
    for role in roles:
        for perm in role.permissions:
            names.add(perm.name)
    return sorted(names)


def _department_scope(roles: list[Role]) -> str:
    """多角色取最宽的科室范围（与 dependencies._get_role_dept_scope 同口径）。"""
    best = "own"
    for role in roles:
        scope = role.department_scope or "own"
        if _SCOPE_RANK.get(scope, 0) > _SCOPE_RANK.get(best, 0):
            best = scope
    return best


def _collect_issues(
    user: User,
    roles: list[Role],
    permissions: list[str],
    scope: str,
    portal_user: PortalExternalUser | None,
) -> list[str]:
    """汇总该账号的异常项编码（空列表表示配置正常）。"""
    issues: list[str] = []
    linked = [r for r in (user.roles or []) if r is not None]
    role_names = {r.name for r in roles}
    is_super = ROLE_SUPER_ADMIN in role_names

    if not linked:
        issues.append("role_link_missing")
    elif user.role and user.role not in {r.name for r in linked}:
        issues.append("primary_role_not_linked")

    if not permissions:
        issues.append("no_permission")
    elif len(permissions) < MIN_PERMISSION_COUNT and not is_super:
        # 超管天然持有全部权限，权限点数量少只说明权限表本身没建全，不算账号配置问题
        issues.append("permission_too_few")

    if scope == "all" and not any(name.endswith(".view") for name in permissions):
        issues.append("scope_all_but_no_read")

    if portal_user is not None and not (portal_user.roles or "").strip():
        issues.append("portal_role_empty")

    return issues


def build_account_permission_report(db: Session) -> list[dict[str, Any]]:
    """生成账号权限现状报告（逐账号一行）。

    返回按工号排序的列表，每项包含账号基本信息、生效角色、权限点、
    数据范围、外网账号对照与异常项编码。
    """
    users = (
        db.query(User)
        .options(joinedload(User.roles).joinedload(Role.permissions))
        .order_by(User.employee_id)
        .all()
    )
    portal_map = {
        row.employee_id: row
        for row in db.query(PortalExternalUser).all()
        if row.employee_id
    }

    report: list[dict[str, Any]] = []
    for user in users:
        roles = _effective_roles(user)
        permissions = _permission_names(roles)
        scope = _department_scope(roles)
        portal_user = portal_map.get(user.employee_id)
        issues = _collect_issues(user, roles, permissions, scope, portal_user)

        report.append(
            {
                "employee_id": user.employee_id,
                "name": user.name or "",
                "department": user.department or "",
                "is_active": bool(user.is_active),
                "primary_role": user.role or "",
                "role_names": [role.name for role in roles],
                "role_display_names": [role.display_name or role.name for role in roles],
                "permission_count": len(permissions),
                "permission_names": permissions,
                "department_scope": scope,
                "department_scope_label": _SCOPE_LABELS.get(scope, scope),
                "has_portal_account": portal_user is not None,
                "portal_username": portal_user.username if portal_user else "",
                "portal_roles": portal_user.roles if portal_user else "",
                "portal_active": bool(portal_user.is_active) if portal_user else False,
                "issues": issues,
                "issue_labels": [ISSUE_LABELS[code] for code in issues],
            }
        )
    return report


def summarize_report(report: list[dict[str, Any]]) -> dict[str, Any]:
    """报告摘要：总数与各类异常账号数，用于前端顶部概览。"""
    counters: dict[str, int] = {}
    for item in report:
        for code in item["issues"]:
            counters[code] = counters.get(code, 0) + 1
    return {
        "total": len(report),
        "inactive": sum(1 for item in report if not item["is_active"]),
        "with_portal_account": sum(1 for item in report if item["has_portal_account"]),
        "issue_counts": counters,
    }
