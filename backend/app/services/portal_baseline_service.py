# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-30] 外网协作站基线导出

生成 baseline.zip：
  manifest.json / dict.json / collab/users.json / collab/tasks.json
  collab/files/*（仅 external_visible=1 的普通附件）
  inspection/targets.json / checksums.sha256

设计约束：
  - 字段白名单：金额、采购、安装、内部备注、审核截图一律不下发；
  - 附件总量默认 50MB，超出停止复制并在 manifest 告警；
  - 巡检目标用聚合查询取最近巡检日期，避免 3 万条逐条加载 ORM。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import uuid
import zipfile
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, text
from sqlalchemy.orm import Session

from app.config import DATA_ROOT
from app.models.department import Department
from app.models.portal_sync import PortalBaseline, PortalExternalUser
from app.models.signage import Signage, SignageInspection
from app.models.signage_settings import SignageCategory
from app.models.task import (
    ACTIVE_STATUSES, DesignTask, DesignTaskAttachment, STATUS_CANCELLED, STATUS_INSTALLED,
    STATUS_LABELS,
)
from app.models.user import User
from app.services.auth_service import get_default_password
from app.services.package_guard import sha256_bytes
from app.services.portal_role_mapping import (
    PORTAL_ROLES,
    ROLE_MAPPING_VERSION,
    resolve_portal_roles,
)
from app.services.signage_import_service import build_dictionary
from app.utils import beijing_now, beijing_today, to_beijing_date
from app.version import APP_VERSION

logger = logging.getLogger(__name__)

# 基线包需要长期可下载，不能放在 temp_exports（会被每日清理任务删除）
BASELINE_ROOT = os.path.join(str(DATA_ROOT), "portal_baselines")
DEFAULT_ATTACHMENT_MB = 50
MAX_TARGETS = 30000


class BaselineError(ValueError):
    """基线导出参数不合法（对外 400）。"""


def _safe_task_key(task: DesignTask) -> str:
    """附件在包内的 ASCII 文件名前缀，避免 OA 编号含中文导致包路径不合法。"""
    return f"T{task.id}"


def _user_rows(db: Session) -> list[dict]:
    """导出外网账号映射（含停用记录，供外网同步停用）。

    - 正式员工：账号=工号，`portal_enabled` 且有内网账号时下发初始口令，
      外网首次同步自动建号；
    - 停用：映射关闭或内网账号禁用，下发 `status=disabled`，外网停用账号；
    - 外协：沿用 `guest_` 账号，不自动建号、不下发口令。
    """
    rows = (
        db.query(PortalExternalUser)
        .order_by(PortalExternalUser.id)
        .all()
    )
    users = []
    for row in rows:
        try:
            scope = json.loads(row.scope_json) if row.scope_json else {"buildings": [], "floors": []}
        except json.JSONDecodeError:
            scope = {"buildings": [], "floors": []}
        employee_id = (row.employee_id or "").strip() or None
        owner = (
            db.query(User).filter(User.employee_id == employee_id).first()
            if employee_id else None
        )
        # 外协没有内网账号，映射自身的启停就是最终状态
        is_active = bool(row.is_active) and (owner.is_active if owner else True)
        entry = {
            # 工号即账号：正式员工下发工号作为外网账号，历史映射自动对齐
            "username": employee_id or row.username,
            "employee_id": employee_id,
            "display_name": row.display_name or (owner.name if owner else "") or row.username,
            "department": row.department or (owner.department if owner else "") or "",
            # [新增 2026-11-02] 建议公网协作角色：内网显式指定优先，否则按内网角色自动映射
            "roles": resolve_portal_roles(
                owner.role_names if owner else [],
                row.roles,
            ),
            # 内网角色原样下发，供公网展示「内网建议」与审计
            "internal_roles": list(owner.role_names) if owner else [],
            "inspection_scope": scope if isinstance(scope, dict) else {"buildings": [], "floors": []},
            "status": "active" if is_active else "disabled",
        }
        if is_active:
            # 仅新建账号时使用；外网已存在账号不会被重置密码。
            # [新增 2026-11-02] 外协账号同样下发初始口令：否则外协必须在公网再手工建一次，
            # 形成「内网维护一份、公网再维护一份」的双份维护。
            entry["initial_password"] = get_default_password(db, employee_id or row.username)
        users.append(entry)
    return users


def _mapped_employee_ids(db: Session) -> set[str]:
    return {
        row[0] for row in
        db.query(PortalExternalUser.employee_id)
        .filter(
            PortalExternalUser.is_active.is_(True),
            PortalExternalUser.employee_id.isnot(None),
        )
        .all()
        if row[0]
    }


def _task_query(db: Session, filters: dict, mapped_ids: set[str]):
    query = db.query(DesignTask)
    include_active = bool(filters.get("include_active", True))
    completed_days = int(filters.get("include_completed_days", 90) or 90)
    cutoff = datetime.utcnow() - timedelta(days=completed_days)

    conditions = []
    if include_active:
        conditions.append(DesignTask.status.in_(ACTIVE_STATUSES + ("queued",)))
    conditions.append(
        (DesignTask.status == STATUS_INSTALLED) & (DesignTask.created_at >= cutoff)
    )
    # 作废记录不下发；活跃任务与近期完成任务是 OR 关系
    query = query.filter(DesignTask.status != STATUS_CANCELLED)
    if conditions:
        query = query.filter(or_(*conditions))

    task_types = filters.get("task_types") or []
    if task_types:
        query = query.filter(DesignTask.task_type.in_(task_types))

    if filters.get("share_mode", "flagged_or_owned") == "flagged_only":
        query = query.filter(DesignTask.external_visible.is_(True))
    else:
        if mapped_ids:
            query = query.filter(
                or_(DesignTask.external_visible.is_(True), DesignTask.owner_user_id.in_(mapped_ids))
            )
        else:
            query = query.filter(DesignTask.external_visible.is_(True))
    return query.order_by(DesignTask.created_at.asc())


def _task_payload(task: DesignTask, names: dict[str, str]) -> dict:
    return {
        "oa_no": task.oa_no,
        "queue_no": task.queue_no or "",
        "title": task.title,
        "task_type": task.task_type or "",
        "requirement": task.requirement or "",
        "need_production": bool(task.need_production),
        "production_spec": task.production_spec or "",
        "status": task.status,
        "status_label": STATUS_LABELS.get(task.status, task.status),
        "demand_date": task.demand_date.date().isoformat() if task.demand_date else None,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "updated_at": task.updated_at.isoformat() if task.updated_at else None,
        "owner": {
            "employee_id": task.owner_user_id or "",
            "display_name": names.get(task.owner_user_id or "", ""),
        },
        "applicant": {
            "employee_id": task.applicant_user_id or "",
            "display_name": names.get(task.applicant_user_id or "", ""),
        },
        "attachments": [],
    }


def _target_query(db: Session, filters: dict):
    query = (
        db.query(Signage, SignageCategory.inspection_cycle_days, Department.name.label("dept_name"))
        .outerjoin(SignageCategory, Signage.category == SignageCategory.name)
        .outerjoin(Department, Signage.department_id == Department.id)
    )
    if not filters.get("include_removed"):
        query = query.filter(Signage.status != "removed")
    buildings = filters.get("buildings") or []
    if buildings:
        query = query.filter(Signage.building.in_(buildings))
    floors = filters.get("floors") or []
    if floors:
        query = query.filter(Signage.floor.in_(floors))
    categories = filters.get("categories") or []
    if categories:
        query = query.filter(Signage.category.in_(categories))
    departments = filters.get("departments") or []
    if departments:
        query = query.filter(Department.name.in_(departments))
    return query.order_by(Signage.building, Signage.floor, Signage.code)


def _build_targets(db: Session, filters: dict) -> tuple[list[dict], dict[int, Any]]:
    rows = _target_query(db, filters).limit(MAX_TARGETS + 1).all()
    if len(rows) > MAX_TARGETS:
        raise BaselineError(f"巡检目标超过 {MAX_TARGETS} 条，请缩小楼栋/楼层/到期范围")

    last_dates = dict(
        db.query(SignageInspection.signage_id, func.max(SignageInspection.inspection_date))
        .group_by(SignageInspection.signage_id)
        .all()
    )
    today = beijing_today()
    due_mode = filters.get("due") or "due_and_abnormal"
    targets = []
    for signage, cycle, dept_name in rows:
        last = last_dates.get(signage.id)
        due = None
        days_left = None
        if cycle:
            base = last or (to_beijing_date(signage.created_at) if signage.created_at else today)
            due = base + timedelta(days=int(cycle))
            days_left = (due - today).days

        abnormal = signage.status in ("damaged", "severely_damaged", "repair_in_progress")
        if due_mode == "overdue" and (due is None or days_left is None or days_left > 0):
            continue
        if due_mode == "due_soon" and (due is None or days_left is None or not (0 < days_left <= 7)):
            continue
        if due_mode == "abnormal" and not abnormal:
            continue
        if due_mode == "due_and_abnormal":
            due_hit = due is not None and days_left is not None and days_left <= 7
            if not (due_hit or abnormal):
                continue

        targets.append({
            "code": signage.code,
            "name": signage.name,
            "category": signage.category or "",
            "building": signage.building or "",
            "floor": signage.floor or "",
            "area": signage.area or "",
            "location_desc": signage.location_desc or "",
            "department": dept_name or "",
            "status": signage.status or "",
            "cycle_days": int(cycle) if cycle else None,
            "last_inspection_date": last.isoformat() if last else None,
            "due_date": due.isoformat() if due else None,
            "updated_at": signage.updated_at.isoformat() if signage.updated_at else None,
        })
    return targets, last_dates


def _write_json(zf: zipfile.ZipFile, name: str, payload: dict, checksums: dict[str, str]) -> None:
    raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    zf.writestr(name, raw)
    checksums[name] = sha256_bytes(raw)


def _next_version(db: Session) -> str:
    """分配当日基线序号：持久化计数器递增，删除历史不回退、不复用。

    首次运行（升级前已有基线）会以现有最大序号为起点回填计数器；
    单条 upsert + RETURNING 保证并发下也不会重复。
    """
    stamp = beijing_now().strftime("%Y%m%d")
    prefix = f"BL-{stamp}-"
    max_seq = 0
    for (version,) in db.query(PortalBaseline.baseline_version).filter(
        PortalBaseline.baseline_version.like(f"{prefix}%")
    ).all():
        parts = str(version or "").split("-")
        if len(parts) >= 3 and parts[2].isdigit():
            max_seq = max(max_seq, int(parts[2]))

    seq = db.execute(
        text(
            "INSERT INTO portal_baseline_seq(day, seq, updated_at)"
            " VALUES(:day, :initial, CURRENT_TIMESTAMP)"
            " ON CONFLICT(day) DO UPDATE SET"
            " seq = MAX(portal_baseline_seq.seq + 1, :initial),"
            " updated_at = CURRENT_TIMESTAMP"
            " RETURNING seq"
        ),
        {"day": stamp, "initial": max_seq + 1},
    ).scalar_one()
    return f"BL-{stamp}-{int(seq):02d}-{uuid.uuid4().hex[:8]}"


def build_baseline(db: Session, payload: dict, operator: User) -> PortalBaseline:
    """生成基线 zip 并登记历史。payload 见 schema。"""
    os.makedirs(BASELINE_ROOT, exist_ok=True)
    task_scope = payload.get("task_scope") or {}
    inspection_scope = payload.get("inspection_scope") or {}
    max_attachment_mb = min(int(task_scope.get("max_attachment_mb", DEFAULT_ATTACHMENT_MB) or DEFAULT_ATTACHMENT_MB), 100)

    version = _next_version(db)
    filename = f"portal_baseline_{version}.zip"
    path = os.path.join(BASELINE_ROOT, filename)

    dict_payload = build_dictionary(db)
    users = _user_rows(db)
    mapped_ids = {u["employee_id"] for u in users if u.get("employee_id")}
    tasks = _task_query(db, task_scope, mapped_ids).limit(5000).all()
    targets, _ = _build_targets(db, inspection_scope)

    checksums: dict[str, str] = {}
    attachment_count = 0
    attachment_bytes = 0
    warnings: list[str] = []
    max_attachment_bytes = max_attachment_mb * 1024 * 1024

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        _write_json(zf, "dict.json", dict_payload, checksums)
        _write_json(zf, "collab/users.json", {
            "generated_at": beijing_now().isoformat(timespec="seconds"),
            "users": users,
        }, checksums)

        # 附件先收集，写入 collab/files/
        attachment_rows = []
        if tasks:
            attachment_rows = (
                db.query(DesignTaskAttachment)
                .filter(
                    DesignTaskAttachment.task_id.in_([t.id for t in tasks]),
                    DesignTaskAttachment.purpose == "attachment",
                    DesignTaskAttachment.external_visible.is_(True),
                )
                .order_by(DesignTaskAttachment.id)
                .all()
            )
        by_task: dict[int, list[dict]] = {}
        for item in attachment_rows:
            if attachment_bytes >= max_attachment_bytes:
                warnings.append(f"附件总量超过 {max_attachment_mb}MB，其余附件未下发")
                break
            abs_path = os.path.join(str(DATA_ROOT), item.file_path.lstrip("/"))
            if not os.path.isfile(abs_path):
                continue
            ext = os.path.splitext(item.file_name or "")[1].lower()
            if ext not in (".jpg", ".jpeg", ".png", ".webp", ".pdf", ".docx", ".xlsx", ".zip"):
                continue
            task = next((t for t in tasks if t.id == item.task_id), None)
            if not task:
                continue
            index = len(by_task.get(task.id, [])) + 1
            arcname = f"collab/files/{_safe_task_key(task)}_{index}{ext}"
            zf.write(abs_path, arcname, compress_type=zipfile.ZIP_STORED)
            checksums[arcname] = _sha256_stream(abs_path)
            size = os.path.getsize(abs_path)
            attachment_count += 1
            attachment_bytes += size
            by_task.setdefault(task.id, []).append({
                "file": arcname,
                "original_name": item.file_name,
                "bytes": size,
                "sha256": checksums[arcname],
                "content_type": item.content_type or "",
            })

        name_map = dict(db.query(User.employee_id, User.name).all())
        task_items = []
        for task in tasks:
            data = _task_payload(task, name_map)
            data["attachments"] = by_task.get(task.id, [])
            task_items.append(data)
            task.external_synced_at = datetime.utcnow()
        _write_json(zf, "collab/tasks.json", {
            "generated_at": beijing_now().isoformat(timespec="seconds"),
            "tasks": task_items,
        }, checksums)

        _write_json(zf, "inspection/targets.json", {
            "generated_at": beijing_now().isoformat(timespec="seconds"),
            "baseline_version": version,
            "filters": inspection_scope,
            "targets": targets,
        }, checksums)

        has_initial_passwords = any(item.get("initial_password") for item in users)
        if has_initial_passwords:
            warnings.append("基线包含外网新建账号的初始口令，请按敏感文件保管，导入后及时删除")

        manifest = {
            "package_version": 1,
            "schema_version": "1.0",
            "package_type": "baseline",
            "package_id": uuid.uuid4().hex,
            "direction": "internal_to_external",
            "created_at": beijing_now().isoformat(timespec="seconds"),
            "baseline_version": version,
            "expires_at": (beijing_now() + timedelta(days=60)).isoformat(timespec="seconds"),
            "dict_version": dict_payload.get("dict_version"),
            "source": {"system": "medpal-main", "app_version": APP_VERSION},
            # [新增 2026-11-02] 角色映射契约版本：公网据此识别建议角色来自哪套规则
            "role_mapping": {
                "version": ROLE_MAPPING_VERSION,
                "portal_roles": list(PORTAL_ROLES),
                "source": "internal",
            },
            "operator": {"employee_id": operator.employee_id, "display_name": operator.name},
            "filters": {"task_scope": task_scope, "inspection_scope": inspection_scope},
            "counts": {
                "users": len(users), "tasks": len(task_items), "targets": len(targets),
                "attachments": attachment_count, "attachment_bytes": attachment_bytes,
            },
            "warnings": warnings,
            "contains_initial_passwords": has_initial_passwords,
            "files": ["dict.json", "collab/users.json", "collab/tasks.json", "inspection/targets.json"],
        }
        _write_json(zf, "manifest.json", manifest, checksums)
        checksum_lines = "\n".join(f"{digest}  {name}" for name, digest in sorted(checksums.items()))
        zf.writestr("checksums.sha256", checksum_lines.encode("utf-8"))

    record = PortalBaseline(
        baseline_version=version,
        package_name=filename,
        file_path=path,
        file_hash=_sha256_stream(path),
        package_bytes=os.path.getsize(path),
        dict_version=dict_payload.get("dict_version"),
        generated_at=datetime.utcnow(),
        expires_at=datetime.utcnow() + timedelta(days=60),
        operator=operator.employee_id,
        task_count=len(task_items),
        target_count=len(targets),
        user_count=len(users),
        attachment_count=attachment_count,
        filters=json.dumps({"task_scope": task_scope, "inspection_scope": inspection_scope}, ensure_ascii=False),
        status="active",
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    logger.info(
        "[外网基线] 生成 %s：任务 %s / 目标 %s / 人员 %s / 附件 %s（%.1fMB）",
        version, len(task_items), len(targets), len(users), attachment_count,
        attachment_bytes / 1024 / 1024,
    )
    return record


def _sha256_stream(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
