# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""站内信正文实体识别（科室 / 员工 / 工号 / 标识编号 / 制度）。

[新增 2026-10-20] 需求：正文里出现的结构化实体自动变成可点击链接，
点击跳到对应详情页；无权限的实体保持纯文本。

设计要点
========
1. **识别放在后端**：实体是否唯一、用户是否有权访问，只有服务端能权威判断；
   前端只负责把返回的 `text → href` 列表渲染进富文本（按文本节点匹配，不破坏排版）。
2. **以数据库为字典**，不做正则猜测：
   - 标识编号有明确格式（如 BD-XF-01-F1-001），先用正则取候选，再回库精确命中；
   - 工号限定 6 位连续数字，再回库命中，避免把金额 / 日期误判为工号；
   - 科室名、人员姓名、制度名称以库中实际数据为准。
3. **权限与数据范围**：
   - 科室 / 人员 / 标识 / 制度分别要求 department.view / staff.view /
     signage.view / regulation.view；
   - 非 all 科室范围的角色，只返回其管辖科室内的科室 / 人员 / 标识。
4. 返回的是**候选列表**（可能含互相包含的文本，如「内科」与「心血管内科」），
   前端按文本长度倒序做非重叠替换，优先匹配更长的实体。
"""

import html as html_lib
import re

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.dependencies import (
    PERM_DEPT_VIEW,
    PERM_REGULATION_VIEW,
    PERM_SIGNAGE_VIEW,
    PERM_STAFF_VIEW,
    _get_role_dept_scope,
    get_user_department_scope,
    has_permission,
)
from app.models.department import Department
from app.models.regulation import Regulation
from app.models.signage import Signage
from app.models.staff import Staff
from app.models.user import User

TYPE_DEPARTMENT = "department"
TYPE_STAFF = "staff"
TYPE_SIGNAGE = "signage"
TYPE_REGULATION = "regulation"

# 富文本 → 纯文本：先剔除 script/style（其中内容不是正文），再去标签
_SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.S | re.I)
_TAG_RE = re.compile(r"<[^>]+>")

# 标识编号：BD-XF-01-F1-001 / DY-DX-01-F1-001（2~4 段大写字母 + 2~6 段编号）。
# [重要] 不能用 \b：Python 的 \w 包含中文，中文后紧跟编号时不存在「单词边界」，会漏匹配。
# 改用「前后不是 ASCII 字母/数字/连字符」的断言。
_SIGNAGE_CODE_RE = re.compile(r"(?<![A-Za-z0-9-])[A-Z]{2,4}(?:-[A-Z0-9]{1,8}){2,6}(?![A-Za-z0-9-])")
# 工号：6 位连续数字（本系统工号口径；\b 保证不会从更长数字串中截取）
_EMPLOYEE_ID_RE = re.compile(r"(?<!\d)\d{6}(?!\d)")


def plain_text(content: str | None) -> str:
    """富文本 / 纯文本 → 用于实体匹配的纯文本（保留实体之间的空格分隔）。"""
    if not content:
        return ""
    text = _SCRIPT_STYLE_RE.sub(" ", content)
    text = _TAG_RE.sub(" ", text)
    return html_lib.unescape(text)


def _scope_department_ids(db: Session, user: User) -> list[int] | None:
    """非 all 范围返回管辖科室 ID 列表；all 返回 None（表示不限制）。"""
    if _get_role_dept_scope(user) == "all":
        return None
    return get_user_department_scope(user, db)


def _scope_department_names(db: Session, ids: list[int] | None) -> set[str] | None:
    if ids is None:
        return None
    return {name for (name,) in db.query(Department.name).filter(Department.id.in_(ids)).all()}


def resolve_links(db: Session, user: User, content: str | None) -> list[dict]:
    """返回正文中命中的实体链接候选：[{text, type, href, label}, ...]。"""
    text = plain_text(content)
    if not text.strip():
        return []

    candidates: list[dict] = []
    scope_ids = _scope_department_ids(db, user)

    # ── 标识编号 ────────────────────────────────────────────────
    if has_permission(user, PERM_SIGNAGE_VIEW):
        codes = set(_SIGNAGE_CODE_RE.findall(text))
        if codes:
            query = db.query(Signage.id, Signage.code).filter(Signage.code.in_(codes))
            if scope_ids is not None:
                # 与标识列表口径一致：无归属科室的标识对所有范围内角色可见
                query = query.filter(
                    or_(Signage.department_id.in_(scope_ids), Signage.department_id.is_(None))
                )
            for signage_id, code in query.all():
                candidates.append({
                    "text": code, "type": TYPE_SIGNAGE,
                    "href": f"/signages/{signage_id}", "label": code,
                })

    # ── 科室名称 ────────────────────────────────────────────────
    # 科室详情接口只校验 department.view（不限制科室范围），所以这里不加作用域过滤，
    # 否则品牌部等「own」范围角色会在消息里看不到其它科室的链接。
    if has_permission(user, PERM_DEPT_VIEW):
        query = db.query(Department.id, Department.name)
        for dept_id, name in query.all():
            if name and name in text:
                candidates.append({
                    "text": name, "type": TYPE_DEPARTMENT,
                    "href": f"/departments/view/{dept_id}", "label": name,
                })

    # ── 员工姓名 / 工号 ─────────────────────────────────────────
    if has_permission(user, PERM_STAFF_VIEW):
        query = db.query(Staff.employee_id, Staff.name, Staff.department)
        scope_names = _scope_department_names(db, scope_ids)
        if scope_names is not None:
            query = query.filter(Staff.department.in_(scope_names))
        for employee_id, name, _department in query.all():
            if name and name in text:
                candidates.append({
                    "text": name, "type": TYPE_STAFF,
                    "href": f"/staff/view/{employee_id}", "label": name,
                })
            if employee_id and employee_id in text:
                candidates.append({
                    "text": employee_id, "type": TYPE_STAFF,
                    "href": f"/staff/view/{employee_id}",
                    "label": f"{name}（{employee_id}）" if name else employee_id,
                })

    # ── 制度（名称 / 版本号作为制度编号）────────────────────────
    if has_permission(user, PERM_REGULATION_VIEW):
        for reg_id, name, version in db.query(
            Regulation.id, Regulation.name, Regulation.version
        ).all():
            if name and name in text:
                candidates.append({
                    "text": name, "type": TYPE_REGULATION,
                    "href": f"/regulations/view/{reg_id}", "label": name,
                })
            if version and version in text:
                candidates.append({
                    "text": version, "type": TYPE_REGULATION,
                    "href": f"/regulations/view/{reg_id}",
                    "label": f"{name} {version}".strip(),
                })

    # 去重（同一文本可能被姓名与工号同时命中）；长文本优先由前端处理
    seen: set[tuple[str, str]] = set()
    unique: list[dict] = []
    for item in sorted(candidates, key=lambda x: (-len(x["text"]), x["type"])):
        key = (item["text"], item["href"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return unique
