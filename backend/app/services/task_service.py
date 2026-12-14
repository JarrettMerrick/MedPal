# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求业务服务（写入 + 可见性 + 状态机 + 通知 + 审计）

[新增 2026-09-30] 与计算逻辑（task_schedule.py）、导出（task_export_service.py）
分离，本模块负责"业务规则"：

    可见性    visible_task_query / can_view_task      —— 品牌部看全部，其余只看关联任务
    录入编辑  create_task / update_task / delete_task
    状态流转  change_status                           —— 跳步/回退/作废/恢复，全程留痕
    采购结算  save_purchase / save_install            —— 明细多行，金额仅品牌部可见
    附件      save_attachment / delete_attachment      —— 独立类型白名单，随任务可见性管控
    通知审计  由上述各方法在事务内 flush，由调用方统一 commit

事务约定：本模块只 `flush` 不 `commit`，与项目其余服务一致，保证"业务数据 + 通知 +
审计"要么一起成功要么一起回滚。
"""

import logging
import os
import re
import uuid
from datetime import date, datetime, timedelta

from fastapi import HTTPException, UploadFile
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import DATA_ROOT, settings
from app.dependencies import ROLE_SUPER_ADMIN, is_task_manager
from app.models.role import Role
from app.models.task import (
    ACTIVE_STATUSES, ALLOWED_TRANSITIONS, ALL_STATUSES, MEMBER_ROLE_APPLICANT,
    MEMBER_ROLE_RELATED, STATUS_CANCELLED, STATUS_COPY_CHECK, STATUS_DESIGNING,
    STATUS_INSTALLED, STATUS_LABELS, STATUS_PENDING_PURCHASE, STATUS_PURCHASING,
    STATUS_QUEUED, STATUS_REVIEWING, STATUS_REVISING, STATUS_TO_CONFIRM,
    TERMINAL_STATUSES, TRANSITION_ACTIONS,
    TASK_ATTACHMENT_EXTENSIONS, TASK_ATTACHMENT_MAX_COUNT, TASK_TYPE_LABELS,
    DesignTask, DesignTaskAttachment, DesignTaskInstallItem, DesignTaskMember,
    DesignTaskPurchaseItem, DesignTaskTimeline,
)
from app.models.user import User
from app.services import notification_center
from app.services.audit_service import record_audit
from app.services.queue_number_service import allocate_queue_no
from app.services.task_schedule import (
    URGENCY_LABELS, compute_urgency, estimate_finish, is_overdue, workdays_left,
)
from app.utils import beijing_date_start_utc, beijing_now, utc_now

logger = logging.getLogger(__name__)

# 附件落盘根目录：<DATA_ROOT>/uploads/tasks/<task_id>/
TASK_UPLOAD_ROOT = os.path.join(str(DATA_ROOT), "uploads", "tasks")

OA_NO_PATTERN = re.compile(r"^[^\s]{1,64}$")
MAX_ITEM_ROWS = 50          # 单次提交的明细行上限（防超长请求）
MAX_MEMBER_COUNT = 50       # 单任务关联账号上限

# ── 附件用途 ─────────────────────────────────────────────────────────
# [新增 2026-10-20] 「提交审核」时可上传审核聊天截图（可选），与普通附件分开存、分开展示。
ATTACHMENT_PURPOSE_ATTACHMENT = "attachment"
ATTACHMENT_PURPOSE_REVIEW_SHOT = "review_shot"
ATTACHMENT_PURPOSE_DESIGN_FILE = "design_file"  # [新增 2026-11-03] 设计文件
ATTACHMENT_PURPOSE_ACCEPTANCE = "acceptance_image"  # [新增 2026-11-03] 验收图片
ATTACHMENT_PURPOSES = (
    ATTACHMENT_PURPOSE_ATTACHMENT, ATTACHMENT_PURPOSE_REVIEW_SHOT,
    ATTACHMENT_PURPOSE_DESIGN_FILE, ATTACHMENT_PURPOSE_ACCEPTANCE,
)
# 验收图片只接受图片
ACCEPTANCE_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}

# ── [新增 2026-11-04] 设计文件逐份审核状态 ────────────────────────────
REVIEW_STATUS_PENDING = "pending"    # 待审核（上传后默认）
REVIEW_STATUS_APPROVED = "approved"  # 已通过（此时才登记进文件管理）
REVIEW_STATUS_REJECTED = "rejected"  # 已退回（保留 90 天后压缩、365 天后清理）
REVIEW_STATUS_LABELS = {
    REVIEW_STATUS_PENDING: "待审核",
    REVIEW_STATUS_APPROVED: "已通过",
    REVIEW_STATUS_REJECTED: "已退回",
}
# 退回文件保留策略
REJECTED_IMAGE_KEEP_DAYS = 90     # 满 90 天：压缩为 ≤1MB 的图片/缩略图
REJECTED_PURGE_DAYS = 365         # 满 365 天：删除物理文件，仅保留审核历史
REJECTED_COMPRESS_MAX_BYTES = 1024 * 1024  # 1MB
# 审核截图只接受图片（聊天截图），避免把 PDF/ZIP 混进截图区
REVIEW_SHOT_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


# ── 小工具 ───────────────────────────────────────────────────────────

def round2(value) -> float | None:
    """金额统一保留两位小数（Float 存储，避免前端出现 12.340000000000002）"""
    if value is None:
        return None
    return round(float(value), 2)


def _user_names(db: Session, employee_ids: list[str]) -> dict[str, str]:
    """批量取姓名（工号 → 姓名），用于列表/详情展示，避免逐条查询。"""
    ids = [i for i in {i for i in employee_ids if i}]
    if not ids:
        return {}
    rows = db.query(User.employee_id, User.name).filter(User.employee_id.in_(ids)).all()
    return {emp: name for emp, name in rows}


def _validate_owner(db: Session, owner_id: str | None, default_to: str | None = None) -> str | None:
    """校验项目负责人：**不限角色**，只要求是系统中已启用且存在的账号。

    [调整 2026-10-05] 原实现强制要求「品牌部员工」角色，实际使用中不成立 ——
    任务可能指派给跨科室协作人员、甚至院领导本人，角色限制会让"想把活派给某人"
    变成"必须先改对方的系统角色"。角色的职责是**决定权限**，不是决定谁能被派活，
    因此这里只校验账号有效性。

    `default_to`：未指定负责人时的兜底账号（录入场景传录入人自己）。
    """
    value = (owner_id or "").strip() or (default_to or "").strip()
    if not value:
        return None

    user = db.query(User).filter(User.employee_id == value).first()
    if user is None:
        raise HTTPException(status_code=400, detail=f"项目负责人账号不存在：{value}")
    if not user.is_active:
        raise HTTPException(
            status_code=400, detail=f"项目负责人账号已停用：{value}（请改派给其他在岗账号）",
        )
    return value


def _validate_task_type(value: str | None) -> str | None:
    """校验需求类型：必须是四个既定类型之一；留空表示未指定（兼容存量任务）。"""
    from app.models.task import TASK_TYPES, TASK_TYPE_LABELS

    text = (value or "").strip()
    if not text:
        return None
    if text not in TASK_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"未知的需求类型：{text}（可选：{'、'.join(TASK_TYPE_LABELS[t] for t in TASK_TYPES)}）",
        )
    return text


def _is_super(user: User) -> bool:
    """是否超级管理员（作废恢复、回退已安装任务等高影响操作仅超管可做）。

    [调整 2026-10-17] 多角色：任一角为超管即成立，不再只看主角色。
    """
    return bool(user and user.has_role(ROLE_SUPER_ADMIN))


def _display_name(user: User) -> str:
    return getattr(user, "name", None) or getattr(user, "employee_id", "") or ""


# ── 可见性 ───────────────────────────────────────────────────────────

def visible_task_query(db: Session, user: User):
    """按可见性返回任务查询。

    品牌部（拥有任一任务管理权限）→ 全部任务；
    其余员工 → 与本人相关的任务：关联账号（申请人 / 相关人）**或本人是项目负责人**。

    [调整 2026-10-05] 项目负责人不再限定「品牌部员工」角色后，负责人可能是一个
    没有任何任务管理权限的普通账号。若可见性只看"关联账号"，会出现"已经把活派给
    某人，那个人却在列表里看不到自己负责的任务"（通知能收到、点进去 404）。
    因此把 owner_user_id 纳入可见范围。
    """
    query = db.query(DesignTask)
    if is_task_manager(user):
        return query
    # outerjoin：负责人可能不是关联人，用内连接会直接漏掉他负责的任务
    return query.outerjoin(
        DesignTaskMember, DesignTaskMember.task_id == DesignTask.id,
    ).filter(or_(
        DesignTaskMember.user_id == user.employee_id,
        DesignTask.owner_user_id == user.employee_id,
    ))


def can_view_task(db: Session, user: User, task: DesignTask) -> bool:
    """单个任务的可见性判定（详情、附件下载、导出共用同一口径）。"""
    if is_task_manager(user):
        return True
    if task.applicant_user_id == user.employee_id:
        return True
    # [调整 2026-10-05] 负责人对本人负责的任务天然可见（角色不限，可见性必须跟上）
    if task.owner_user_id == user.employee_id:
        return True
    return (
        db.query(DesignTaskMember)
        .filter(
            DesignTaskMember.task_id == task.id,
            DesignTaskMember.user_id == user.employee_id,
        )
        .first()
        is not None
    )


def member_ids(db: Session, task_id: int) -> list[str]:
    """任务关联账号列表（通知收件人使用）"""
    rows = (
        db.query(DesignTaskMember.user_id)
        .filter(DesignTaskMember.task_id == task_id)
        .all()
    )
    return [r[0] for r in rows]


def require_task_access(db: Session, user: User, task: DesignTask | None) -> DesignTask:
    """取任务并校验可见性；不存在或不可见统一返回 404（不泄露"存在但无权"）。"""
    if task is None or not can_view_task(db, user, task):
        raise HTTPException(status_code=404, detail="需求不存在或无权查看")
    return task


# ── 序列化 ───────────────────────────────────────────────────────────

def _task_base_dict(
    db: Session, task: DesignTask, *, seq: int | None, stats: dict,
    include_amount: bool, names: dict[str, str],
) -> dict:
    urgency = compute_urgency(task.created_at, task.demand_date)
    estimate_date, estimated = estimate_finish(task, seq, stats)
    left = workdays_left(task)

    data = {
        "id": task.id,
        "oa_no": task.oa_no,
        # [新增 2026-10-30] 外网协作站来源标记（详情页展示"外网提交"）
        "source": getattr(task, "source", "manual") or "manual",
        "external_no": getattr(task, "external_no", None),
        "external_submitter": getattr(task, "external_submitter", None),
        "external_visible": bool(getattr(task, "external_visible", False)),
        "title": task.title,
        # [新增 2026-10-05] 任务类型（标识 / 平面 / 拍摄 / 宣传）
        "task_type": task.task_type,
        "task_type_label": TASK_TYPE_LABELS.get(task.task_type or "", None),
        # [新增 2026-10-17] 是否需要制作 / 制作规格要求（详情页与编辑页回显）
        "need_production": bool(task.need_production),
        "production_spec": task.production_spec,
        "requirement": task.requirement,
        "status": task.status,
        "status_label": STATUS_LABELS.get(task.status, task.status),
        "urgency": urgency,
        "urgency_label": URGENCY_LABELS.get(urgency, urgency),
        "is_overdue": is_overdue(task),
        "seq": seq,
        # [新增 2026-10-20] 排队号（建单时落库，非实时推算）；非排队任务也有值，前端按状态决定是否展示
        "queue_no": task.queue_no,
        "demand_date": task.demand_date.isoformat() if task.demand_date else None,
        "workdays_left": left,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "planned_finish_date": (
            task.planned_finish_date.date().isoformat() if task.planned_finish_date else None
        ),
        "estimated_finish_date": estimate_date.isoformat() if estimate_date else None,
        # estimated=True 时前端必须标注「系统估算」，实际以采购与安装进度为准
        "estimated": estimated,
        "applicant_user_id": task.applicant_user_id,
        "applicant_name": names.get(task.applicant_user_id or "", task.applicant_user_id),
        # [新增 2026-10-05] 项目负责人（品牌部员工）
        "owner_user_id": task.owner_user_id,
        "owner_name": names.get(task.owner_user_id or "", task.owner_user_id),
        "creator_user_id": task.creator_user_id,
        "remark": task.remark,
        "purchase_no": task.purchase_no,
        "purchase_owner": task.purchase_owner,
        "purchase_owner_name": names.get(task.purchase_owner or "", task.purchase_owner),
        "material_req_no": task.material_req_no,
        "pr_no": task.pr_no,
        "supplier_name": task.supplier_name,
        "supplier_contact": task.supplier_contact,
        "supplier_phone": task.supplier_phone,
        "cancel_reason": task.cancel_reason,
        "cancelled_by": task.cancelled_by,
        "updated_at": task.updated_at.isoformat() if task.updated_at else None,
    }
    if include_amount:
        data["install_total"] = round2(task.install_total)
    return data


def task_to_dict(
    db: Session, task: DesignTask, *, seq: int | None = None, stats: dict | None = None,
    include_amount: bool = False, include_detail: bool = False,
    names: dict[str, str] | None = None,
) -> dict:
    """任务 → 响应字典。

    include_amount=False 时**直接不输出**金额字段（采购/安装单价与总价），
    而不是输出后由前端隐藏 —— 敏感数据不应出现在无权限者的响应里。
    """
    stats = stats or {}
    if names is None:
        names = _user_names(db, [
            task.applicant_user_id or "", task.creator_user_id or "",
            task.purchase_owner or "", task.owner_user_id or "",
        ])
    data = _task_base_dict(
        db, task, seq=seq, stats=stats, include_amount=include_amount, names=names,
    )
    if not include_detail:
        return data

    members = db.query(DesignTaskMember).filter(DesignTaskMember.task_id == task.id).all()
    member_names = _user_names(db, [m.user_id for m in members])
    data["members"] = [
        {
            "user_id": m.user_id,
            "name": member_names.get(m.user_id, m.user_id),
            "member_role": m.member_role,
        }
        for m in sorted(members, key=lambda x: (x.member_role != MEMBER_ROLE_APPLICANT, x.id))
    ]

    data["purchase_items"] = [
        {
            "id": row.id, "item_name": row.item_name, "spec": row.spec, "craft": row.craft,
            "quantity": row.quantity, "remark": row.remark,
        }
        for row in task.purchase_items
    ]

    install_items = []
    for row in task.install_items:
        item = {
            "id": row.id, "item_name": row.item_name, "quantity": row.quantity,
            "remark": row.remark,
        }
        if include_amount:
            item["unit_price"] = round2(row.unit_price)
            item["amount"] = round2(row.amount)
        install_items.append(item)
    data["install_items"] = install_items

    data["attachments"] = [
        {
            "id": a.id, "file_name": a.file_name, "file_path": a.file_path,
            "file_size": a.file_size, "content_type": a.content_type,
            "uploader_id": a.uploader_id,
            # [新增 2026-10-20] 用途：前端据此把「审核聊天截图」与普通附件分区展示
            "purpose": a.purpose or "attachment",
            # [新增 2026-10-30] 外网来源与是否允许下发
            "source": getattr(a, "source", "manual") or "manual",
            "external_uploader": getattr(a, "external_uploader", None),
            "external_visible": bool(getattr(a, "external_visible", False)),
            # [新增 2026-11-04] 设计文件逐份审核状态（非设计文件为 None）
            "review_status": getattr(a, "review_status", None),
            "review_status_label": REVIEW_STATUS_LABELS.get(getattr(a, "review_status", None) or ""),
            "review_remark": getattr(a, "review_remark", None),
            "review_round": getattr(a, "review_round", None),
            "reviewed_at": (
                a.reviewed_at.isoformat() if getattr(a, "reviewed_at", None) else None
            ),
            "created_at": a.created_at.isoformat() if a.created_at else None,
        }
        for a in task.attachments
    ]
    # [新增 2026-11-04] 设计文件审核汇总（前端顶部显示「共 N · 通过 X · 退回 Y · 待审 Z」）
    data["design_file_summary"] = design_file_summary(task)

    # [新增 2026-09-30] 关联的文件库文件（"关联附件"）
    data["file_refs"] = task_file_refs_dict(db, task)

    data["timeline"] = [
        {
            "id": t.id, "from_status": t.from_status, "to_status": t.to_status,
            "from_status_label": STATUS_LABELS.get(t.from_status or "", None),
            "to_status_label": STATUS_LABELS.get(t.to_status, t.to_status),
            "operator_id": t.operator_id, "operator_name": t.operator_name,
            "remark": t.remark,
            "created_at": t.created_at.isoformat() if t.created_at else None,
        }
        for t in task.timeline
    ]

    # 各状态进入时间（详情页展示耗时）
    data["status_times"] = {
        "queued_at": task.queued_at.isoformat() if task.queued_at else None,
        "copy_check_at": task.copy_check_at.isoformat() if task.copy_check_at else None,
        "designing_at": task.designing_at.isoformat() if task.designing_at else None,
        "reviewing_at": task.reviewing_at.isoformat() if task.reviewing_at else None,
        "purchasing_at": task.purchasing_at.isoformat() if task.purchasing_at else None,
        "installed_at": task.installed_at.isoformat() if task.installed_at else None,
        "cancelled_at": task.cancelled_at.isoformat() if task.cancelled_at else None,
    }
    return data


# ── 录入 / 编辑 / 删除 ───────────────────────────────────────────────

def _normalize_members(db: Session, member_ids: list[str], applicant_id: str | None) -> list[str]:
    """校验并规范化关联账号（去重、限数量、必须存在于用户表）"""
    ids: list[str] = []
    for raw in member_ids or []:
        value = (raw or "").strip()
        if value and value not in ids:
            ids.append(value)
    if applicant_id and applicant_id not in ids:
        ids.insert(0, applicant_id)
    if len(ids) > MAX_MEMBER_COUNT:
        raise HTTPException(status_code=400, detail=f"关联账号最多 {MAX_MEMBER_COUNT} 个")
    if ids:
        found = {
            row[0] for row in db.query(User.employee_id).filter(User.employee_id.in_(ids)).all()
        }
        missing = [i for i in ids if i not in found]
        if missing:
            raise HTTPException(status_code=400, detail=f"关联账号不存在: {', '.join(missing)}")
    return ids


def _apply_members(db: Session, task: DesignTask, member_ids: list[str], applicant_id: str | None):
    """整体覆盖式写入关联账号（申请人与相关人分角色记录）"""
    db.query(DesignTaskMember).filter(DesignTaskMember.task_id == task.id).delete()
    for uid in member_ids:
        role = MEMBER_ROLE_APPLICANT if uid == applicant_id else MEMBER_ROLE_RELATED
        db.add(DesignTaskMember(task_id=task.id, user_id=uid, member_role=role))
    db.flush()


def _parse_date(value: str | None, field_name: str):
    """解析日期（接受 YYYY-MM-DD 或 ISO 时间串），空值返回 None"""
    if value in (None, ""):
        return None
    text = str(value).strip()
    try:
        if len(text) == 10:
            return datetime.strptime(text, "%Y-%m-%d")
        return datetime.fromisoformat(text.replace("Z", ""))
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{field_name}格式不正确（应为 YYYY-MM-DD）")


def _parse_created_bound(value: str, field_name: str, end_of_day: bool = False) -> datetime:
    """把「北京业务日期」转成 UTC 边界；格式非法时返回 400（与 _parse_date 口径一致）。

    [新增 2026-10-20] 直接调用 beijing_date_start_utc 会把 ValueError 抛成 500，
    导出接口是用户手动传参，必须按入参错误处理。
    """
    try:
        return beijing_date_start_utc(value, end_of_day=end_of_day)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail=f"{field_name}格式不正确（应为 YYYY-MM-DD）")


def _generate_req_no(db: Session) -> str:
    """生成需求编号（无 OA 申请时使用）：REQ-YYYYMMDD-NNN（按北京时间自然日编序）。

    [新增 2026-10-17] 现场存在"没有 OA 申请"的协作需求，编号不能只依赖 OA 单号：
    留空时由系统生成可引用的编号，保证每条需求都有唯一编号（导出、通知、
    流转留痕都以编号为业务主键）。取当日已有编号的最大序号 +1，最多尝试 999 个。
    """
    prefix = f"REQ-{beijing_now().strftime('%Y%m%d')}-"
    existing = {
        row[0] for row in
        db.query(DesignTask.oa_no).filter(DesignTask.oa_no.like(f"{prefix}%")).all()
    }
    for i in range(1, 1000):
        candidate = f"{prefix}{i:03d}"
        if candidate not in existing:
            return candidate
    raise HTTPException(status_code=400, detail="当日自动编号已达上限（999 条），请手工指定需求编号")


def _notify_context(task: DesignTask, **extra) -> dict:
    """通知模板变量：同时提供「需求编号」与「任务编号」两个键。

    [新增 2026-10-17] 模块更名后默认模板改用 {需求编号}；保留旧键 {任务编号}，
    使存量自定义模板（按旧变量名编写）继续可用，避免渲染时变量缺失。
    """
    context = {"需求编号": task.oa_no, "任务编号": task.oa_no, "标题": task.title}
    context.update(extra)
    return context


def create_task(db: Session, payload, user: User, ip: str | None = None) -> DesignTask:
    """新增需求（需求编号：有 OA 申请填 OA 编号；留空自动生成，全局唯一）"""
    oa_no = (payload.oa_no or "").strip()
    if oa_no:
        if not OA_NO_PATTERN.match(oa_no):
            raise HTTPException(status_code=400, detail="需求编号不能含空格，长度 1~64")
    else:
        # [新增 2026-10-17] 无 OA 申请：自动生成需求编号（REQ-YYYYMMDD-NNN）
        oa_no = _generate_req_no(db)
    title = (payload.title or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="需求标题不能为空")
    if db.query(DesignTask).filter(DesignTask.oa_no == oa_no).first():
        raise HTTPException(status_code=400, detail=f"需求编号已存在：{oa_no}")

    # [新增 2026-10-17] 是否需要制作：需要制作时规格要求必填（后端兜底，
    # 防止绕过前端直接调接口提交一条"需要制作但没有任何规格"的需求）
    need_production = bool(getattr(payload, "need_production", False))
    production_spec = (getattr(payload, "production_spec", None) or "").strip() or None
    if need_production and not production_spec:
        raise HTTPException(status_code=400, detail="勾选「需要制作」时请填写制作规格要求")

    demand_date = _parse_date(payload.demand_date, "需求时间")
    applicant_id = (payload.applicant_user_id or "").strip() or None
    member_list = _normalize_members(db, list(payload.member_ids or []), applicant_id)

    # [调整 2026-10-05] 项目负责人：不限角色；未指定时默认为录入人自己
    # （"谁录的谁先负责"是现场最常见的诉求，也避免出现无人负责的任务）
    owner_id = _validate_owner(
        db, getattr(payload, "owner_user_id", None), default_to=user.employee_id,
    )

    task = DesignTask(
        oa_no=oa_no,
        # [新增 2026-10-20] 建单即分配排队号（YYMM+当月三位序号）并落库，之后永不变动
        queue_no=allocate_queue_no(db),
        title=title,
        task_type=_validate_task_type(getattr(payload, "task_type", None)),
        requirement=payload.requirement,
        need_production=need_production,
        # 不需要制作时规格无意义：即使旧版前端误传也一律清空，避免残留误导
        production_spec=production_spec if need_production else None,
        # [新增 2026-11-03] 物资需求单号（下单采购时填写，可稍后补充）
        material_req_no=(getattr(payload, "material_req_no", None) or "").strip() or None,
        applicant_user_id=applicant_id,
        owner_user_id=owner_id,
        creator_user_id=user.employee_id,
        demand_date=demand_date,
        # [调整 2026-10-17] 「计划完成日期」录入项已下线（表单不再提供），
        # 解析保留以兼容旧版前端；新需求的完成时间一律以系统估算为准
        planned_finish_date=_parse_date(getattr(payload, "planned_finish_date", None), "计划完成日期"),
        status=STATUS_QUEUED,
        queued_at=utc_now(),
        remark=payload.remark,
    )
    db.add(task)
    db.flush()

    _apply_members(db, task, member_list, applicant_id)

    # [新增 2026-09-30] 录入时可直接关联文件库已有文件（不复制文件，仅存引用）
    file_ids = [int(value) for value in (getattr(payload, "file_ids", None) or []) if value]
    if file_ids:
        add_file_refs(db, task, file_ids, user, ip)

    db.add(DesignTaskTimeline(
        task_id=task.id, from_status=None, to_status=STATUS_QUEUED,
        operator_id=user.employee_id, operator_name=_display_name(user),
        remark="需求录入",
    ))
    db.flush()

    record_audit(
        db, action="task_create", actor=user.employee_id,
        detail=f"录入协作需求 {oa_no}：{title}（关联 {len(member_list)} 个账号）",
        target=str(task.id), ip_address=ip,
    )

    urgency = compute_urgency(task.created_at, task.demand_date)
    # 收件人：关联账号 + 项目负责人（负责人属品牌部，本就在"十分紧急"通知范围内，
    # 但普通任务的录入也需要他知道自己领到了活）
    notify_targets = list(dict.fromkeys(member_list + ([owner_id] if owner_id else [])))
    _notify(
        db, "task.created", task, user,
        context=_notify_context(
            task,
            需求时间=demand_date.strftime("%Y-%m-%d") if demand_date else "无",
            录入人=_display_name(user),
        ),
        recipients=notify_targets,
        content_tail=f"需求编号 {task.oa_no}：{task.title}",
    )
    if urgency == "critical":
        _notify_managers(
            db, "task.urgent_created", task, user,
            context=_notify_context(
                task,
                需求时间=demand_date.strftime("%Y-%m-%d") if demand_date else "无",
                录入人=_display_name(user),
            ),
            content_tail=f"十分紧急需求 {task.oa_no}：{task.title}（需求时间 {demand_date}）",
        )
    return task


def update_task(db: Session, task: DesignTask, payload, user: User, ip: str | None = None) -> DesignTask:
    """编辑需求基础信息（需求编号录入后不可改，保证审计链完整）"""
    if (payload.title or "").strip():
        task.title = payload.title.strip()
    if payload.requirement is not None:
        task.requirement = payload.requirement
    if payload.demand_date is not None:
        task.demand_date = _parse_date(payload.demand_date, "需求时间")
    # [调整 2026-10-17] 「计划完成日期」录入项已下线，解析保留以兼容旧版前端
    if getattr(payload, "planned_finish_date", None) is not None:
        task.planned_finish_date = _parse_date(payload.planned_finish_date, "计划完成日期")
    if payload.remark is not None:
        task.remark = payload.remark

    # [新增 2026-10-17] 「是否制作」一旦进入采购环节就不可再改：
    # 待采购/采购中/任务完成的语义是"已确定需要制作"，此时回改成"不需要"
    # 会让已产生的采购单与验收明细失去归属，且状态机无法退回。
    need_prod_in = getattr(payload, "need_production", None)
    if need_prod_in is not None and bool(need_prod_in) != bool(task.need_production):
        if task.status in (STATUS_PENDING_PURCHASE, STATUS_PURCHASING, STATUS_INSTALLED):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"需求已进入「{STATUS_LABELS.get(task.status, task.status)}」，"
                    "不能再修改「是否需要制作」"
                ),
            )

    # [新增 2026-10-17] 是否需要制作 / 制作规格要求：更新完成后统一校验 ——
    # 需要制作必须带规格（后端兜底）；不需要制作时规格一律清空，避免残留误导
    if getattr(payload, "need_production", None) is not None:
        task.need_production = bool(payload.need_production)
    if getattr(payload, "production_spec", None) is not None:
        task.production_spec = (payload.production_spec or "").strip() or None
    if not task.need_production:
        task.production_spec = None
    elif not task.production_spec:
        raise HTTPException(status_code=400, detail="勾选「需要制作」时请填写制作规格要求")
    # [新增 2026-11-03] 物资需求单号（可编辑）
    if getattr(payload, "material_req_no", None) is not None:
        task.material_req_no = (payload.material_req_no or "").strip() or None

    if getattr(payload, "applicant_user_id", None) is not None:
        task.applicant_user_id = (payload.applicant_user_id or "").strip() or None
    if getattr(payload, "member_ids", None) is not None:
        member_list = _normalize_members(db, list(payload.member_ids or []), task.applicant_user_id)
        _apply_members(db, task, member_list, task.applicant_user_id)
    if getattr(payload, "file_ids", None) is not None:
        sync_file_refs(db, task, list(payload.file_ids or []), user, ip)
    if getattr(payload, "owner_user_id", None) is not None:
        # 传空串表示"不指定负责人" → 回到录入人（负责人恒不为空，避免任务无人负责）
        task.owner_user_id = _validate_owner(
            db, payload.owner_user_id, default_to=task.creator_user_id,
        )
    if getattr(payload, "task_type", None) is not None:
        task.task_type = _validate_task_type(payload.task_type)

    db.flush()
    record_audit(
        db, action="task_update", actor=user.employee_id,
        detail=f"编辑协作需求 {task.oa_no}：{task.title}", target=str(task.id), ip_address=ip,
    )
    return task


def delete_task(db: Session, task: DesignTask, user: User, ip: str | None = None) -> None:
    """删除任务（不可逆）。

    [调整 2026-10-05] 规则放宽：原实现限制"仅排队中且未产生流转"才可删除，
    结果是任务一旦推进到核对文案/设计/审核等状态，超管既看不到删除按钮、也删不掉
    （现场反馈 905182 超管无删除入口）。现改为：**拥有 `task.delete` 权限即可删除
    任何状态的任务**，包括已安装完成。

    风险控制由三点承担：
      - `task.delete` 默认只授予超级管理员（品牌部员工预设角色不含该项）；
      - 前端二次确认弹窗明确告知"过程记录、明细与附件都会一并删除；如只是终止
        任务建议用「作废」"；
      - 写入审计日志（谁、何时、删的是哪个 OA 编号、删除时处于什么状态）。

    删除时同步清理：流转轨迹、采购/安装明细、附件数据库行与磁盘文件（级联/显式）。
    """
    oa_no = task.oa_no
    title = task.title
    status_label = STATUS_LABELS.get(task.status, task.status)
    _remove_attachment_files(db, task)
    db.delete(task)
    db.flush()
    record_audit(
        db, action="task_delete", actor=user.employee_id,
        detail=(
            f"删除协作需求 {oa_no}（{title}），删除时状态：{status_label}；"
            "关联账号、流转轨迹、采购与安装明细、附件一并删除"
        ),
        target=str(task.id), ip_address=ip,
    )


# ── 状态流转 ─────────────────────────────────────────────────────────

def _validate_purchase_payload(rows, material_req_no: str | None, purchase_owner: str | None):
    """采购必填校验：物资需求单号 + 负责人 + 至少一行明细（项目/规格/工艺/数量）"""
    if not (material_req_no or "").strip():
        raise HTTPException(status_code=400, detail="下单采购需填写物资需求单号")
    if not (purchase_owner or "").strip():
        raise HTTPException(status_code=400, detail="下单采购需指定采购负责人")
    if not rows:
        raise HTTPException(status_code=400, detail="下单采购需至少填写一行采购明细")
    if len(rows) > MAX_ITEM_ROWS:
        raise HTTPException(status_code=400, detail=f"采购明细最多 {MAX_ITEM_ROWS} 行")
    for index, row in enumerate(rows, start=1):
        if not (row.item_name or "").strip():
            raise HTTPException(status_code=400, detail=f"采购明细第 {index} 行缺少采购项目")


def _validate_install_payload(rows, purchase_items=None):
    """安装结算必填校验。

    [调整 2026-10-17] 验收明细改为**沿用下单采购时的条目**后，校验规则同步调整：
      - 有采购明细：行数必须与采购明细一一对应，每行只要求填「采购价格」，
        项目名称/数量由采购明细带入，不再要求客户端提供；
      - 无采购明细（历史任务 / 超管跳步）：沿用旧规则，要求项目名称 + 单价。
    """
    if not rows:
        raise HTTPException(status_code=400, detail="验收完成需至少填写一行采购价格")
    if len(rows) > MAX_ITEM_ROWS:
        raise HTTPException(status_code=400, detail=f"安装明细最多 {MAX_ITEM_ROWS} 行")
    if purchase_items:
        if len(rows) != len(purchase_items):
            raise HTTPException(
                status_code=400,
                detail=f"验收明细须与采购明细一一对应（采购明细共 {len(purchase_items)} 行）",
            )
    for index, row in enumerate(rows, start=1):
        if not purchase_items and not (getattr(row, "item_name", None) or "").strip():
            raise HTTPException(status_code=400, detail=f"安装明细第 {index} 行缺少项目名称")
        if row.unit_price is None:
            raise HTTPException(status_code=400, detail=f"安装明细第 {index} 行需填写采购价格")


def _install_rows_to_save(rows, purchase_items):
    """确定最终落库的结算行。

    [调整 2026-10-20] 规则微调：项目名称一律取自采购明细（避免结算条目跑偏），
    但**数量与采购价格允许现场修改**——验收时按实际安装数量结算属于常见诉求。

    返回 (item_name, quantity, unit_price, remark) 四元组列表。
    """
    if not purchase_items:
        return [
            (
                (getattr(row, "item_name", None) or "").strip(),
                getattr(row, "quantity", None),
                row.unit_price,
                (getattr(row, "remark", None) or "").strip() or None,
            )
            for row in rows
        ]

    merged = []
    for index, item in enumerate(purchase_items):
        payload_row = rows[index] if index < len(rows) else None
        remark = (getattr(payload_row, "remark", None) or "").strip() or item.remark
        # [调整 2026-10-20] 数量允许现场修改：实际安装数量可能与采购数量不一致
        # （损耗、补装、按实结算）。传了就以提交值为准，未传才回退采购数量。
        quantity = getattr(payload_row, "quantity", None)
        if quantity is None:
            quantity = item.quantity
        merged.append((
            item.item_name,
            quantity,
            getattr(payload_row, "unit_price", None),
            remark,
        ))
    return merged


def _validate_transition(task: DesignTask, to_status: str, user: User) -> None:
    """校验本次流转是否符合状态机与「是否制作」开关（不合法直接 400/403）。

    设计取舍：
      - 正常流转严格按 ALLOWED_TRANSITIONS 推进，跳步会被拒绝并提示下一步；
      - 超级管理员保留跳步/回退能力（原有纠错手段，线上出现脏状态时不必改库）；
      - 终态（任务完成）不再允许普通角色改动，避免数据被误改后失去审计意义。
    """
    from_status = task.status

    # 1) 作废：任意非终态均可（原因在调用处校验），终态不可作废
    if to_status == STATUS_CANCELLED:
        if from_status in TERMINAL_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"「{STATUS_LABELS.get(from_status, from_status)}」的需求不能作废",
            )
        return

    # 2) 从作废恢复：仅超管，且只能回到排队
    if from_status == STATUS_CANCELLED:
        if to_status != STATUS_QUEUED:
            raise HTTPException(status_code=400, detail="已作废的需求只能恢复到「排队」")
        if not _is_super(user):
            raise HTTPException(status_code=403, detail="恢复已作废的需求需超级管理员操作")
        return

    # 3) 终态纠错：任务完成后调整状态仅超管可做
    if from_status == STATUS_INSTALLED and not _is_super(user):
        raise HTTPException(
            status_code=403, detail="「任务完成」的需求仅超级管理员可调整状态"
        )

    # 4) 「是否制作」开关：不需要制作的需求不进采购环节
    if to_status in (STATUS_PENDING_PURCHASE, STATUS_PURCHASING) and not task.need_production:
        raise HTTPException(
            status_code=400,
            detail="该需求选择「不需要制作」，不经过采购环节，无需流转到采购相关状态",
        )
    if from_status == STATUS_REVIEWING and to_status == STATUS_TO_CONFIRM and task.need_production:
        raise HTTPException(
            status_code=400,
            detail="该需求选择「需要制作」，审核通过后请先流转到「待采购」",
        )

    # 5) 主流程白名单（超管可跳步纠错）
    if to_status in ALLOWED_TRANSITIONS.get(from_status, ()):
        return
    if _is_super(user):
        return

    allowed = " / ".join(
        STATUS_LABELS.get(status, status)
        for status in ALLOWED_TRANSITIONS.get(from_status, ())
    ) or "无"
    raise HTTPException(
        status_code=400,
        detail=(
            f"当前状态「{STATUS_LABELS.get(from_status, from_status)}」不能直接流转到"
            f"「{STATUS_LABELS.get(to_status, to_status)}」，可流转到：{allowed}"
        ),
    )


def _assert_review_matches_status(summary: dict, to_status: str) -> None:
    """[新增 2026-12-11] 判定结论与目标状态必须一致（申请人 / 品牌部共用）。

    抽出公共校验的原因：申请人逐份判定与品牌部逐份判定走的是同一套
    「全部通过 ↔ 审核通过、有退回 ↔ 退回修改」约束，两处各写一遍容易走偏。
    """
    if summary["all_approved"] and to_status == STATUS_REVISING:
        raise HTTPException(
            status_code=400,
            detail="设计文件已全部通过，请选择「审核通过」流转，而非「退回修改」",
        )
    if not summary["all_approved"] and to_status != STATUS_REVISING:
        raise HTTPException(
            status_code=400,
            detail="存在被退回的设计文件，请选择「退回修改」流转",
        )


def change_status(
    db: Session, task: DesignTask, payload, user: User, ip: str | None = None,
) -> DesignTask:
    """状态流转：按「需求/生产流程」状态机推进，全程留痕。

    [调整 2026-10-17] 由「任意状态互跳」改为显式状态机：
        排队 →(开始任务) 核对文案 →(文案核对完成) 设计 →(提交审核) 待审核
        →(审核完成) 待采购（仅需要制作）→(提交采购单) 采购中
        →(验收完成) 任务完成
      不需要制作的需求：待审核 →(审核完成) 任务完成，跳过采购与验收。

    规则：
      - 目标状态必须是合法状态，且符合 ALLOWED_TRANSITIONS（超管可跳步纠错）；
      - 「任务完成」为终态：不参与排期、不能作废，如需修正仅超管可回退；
      - 作废需填原因，且不能作废终态需求；从「已作废」恢复为「排队」仅超管可操作；
      - 流转到「采购中」必须带齐采购信息；
      - 需要制作的需求流转到「任务完成」必须带齐验收（安装结算）明细。
    """
    from_status = task.status
    to_status = (payload.to_status or "").strip()
    if to_status not in ALL_STATUSES:
        raise HTTPException(status_code=400, detail=f"未知状态: {to_status}")
    if to_status == from_status:
        raise HTTPException(status_code=400, detail="目标状态与当前状态相同")

    _validate_transition(task, to_status, user)

    # [新增 2026-11-04] 审核结论处理：
    #   1) 设计文件逐份判定（全部通过 → 只能选「审核通过」；有退回 → 只能选「退回修改」）；
    #   2) 审核文件留痕必填（「无需审核」显式豁免，此时设计文件自动置为通过并入库）。
    #   [新增 2026-12-11] 申请人审核：由需求发起人直接放行，不需要审核附件；
    #   申请人路径与设计师路径等价，谁先审核成功谁生效（状态离开「审核中」后另一路径即不可用）。
    if from_status == STATUS_REVIEWING and to_status in (
        STATUS_PENDING_PURCHASE, STATUS_TO_CONFIRM, STATUS_REVISING,
    ):
        is_applicant = (task.applicant_user_id or "") == user.employee_id
        if is_applicant:
            pending = pending_design_files(task)
            review_remark = (getattr(payload, "remark", None) or "").strip() or None
            reviews = getattr(payload, "design_file_reviews", None) or []
            if pending and reviews:
                # [新增 2026-12-11] 申请人逐份判定：与品牌部同一套校验（必须覆盖全部
                # 待审文件、退回必填原因、结论与目标状态一致），但仍豁免审核附件上传。
                summary = apply_design_file_reviews(db, task, reviews, user)
                _assert_review_matches_status(summary, to_status)
            elif pending:
                # 未传逐份判定时保持既有简化行为：退回 = 全部退回，通过 = 全部通过
                if to_status == STATUS_REVISING:
                    apply_design_file_reviews(
                        db, task,
                        [
                            {
                                "attachment_id": item.id,
                                "result": REVIEW_STATUS_REJECTED,
                                "remark": review_remark or "申请人退回修改",
                            }
                            for item in pending
                        ],
                        user,
                    )
                else:
                    approve_all_design_files(db, task, user)
            logger.info(
                "[task-review] 申请人直接审核 task=%s to=%s files=%s 逐份=%s",
                task.id, to_status, len(pending), bool(reviews),
            )
        else:
            skip_review = bool(getattr(payload, "skip_review", False))
            if skip_review:
                approved_count = approve_all_design_files(db, task, user)
                if approved_count:
                    logger.info(
                        "[task-review] 无需审核，设计文件自动通过 task=%s count=%s",
                        task.id, approved_count,
                    )
            else:
                pending = pending_design_files(task)
                if pending:
                    reviews = getattr(payload, "design_file_reviews", None) or []
                    if not reviews:
                        raise HTTPException(
                            status_code=400,
                            detail=f"请先完成全部设计文件判定，仍有 {len(pending)} 个待审核",
                        )
                    summary = apply_design_file_reviews(db, task, reviews, user)
                    _assert_review_matches_status(summary, to_status)
                has_review_file = any(
                    (item.purpose or ATTACHMENT_PURPOSE_ATTACHMENT) == ATTACHMENT_PURPOSE_REVIEW_SHOT
                    for item in task.attachments
                )
                if not has_review_file:
                    raise HTTPException(
                        status_code=400,
                        detail="审核通过或退回修改前请先上传审核文件（审核截图/审核意见）",
                    )

    remark = (getattr(payload, "remark", None) or "").strip() or None

    # [新增 2026-11-03] 采购完成时可填写 PR 单号与供应商（可选）
    if to_status == STATUS_TO_CONFIRM and from_status == STATUS_PURCHASING:
        pr_no = (getattr(payload, "pr_no", None) or "").strip()
        supplier_name = (getattr(payload, "supplier_name", None) or "").strip()
        if pr_no:
            task.pr_no = pr_no
        if supplier_name:
            task.supplier_name = supplier_name
            # [新增 2026-11-03] 快照供应商联系方式（联系人 + 电话），避免供应商信息变更影响历史单据
            from app.models.signage_settings import Supplier
            supplier = (
                db.query(Supplier)
                .filter(Supplier.name == supplier_name, Supplier.is_active.is_(True))
                .first()
            )
            if supplier:
                task.supplier_contact = supplier.contact_person
                task.supplier_phone = supplier.phone

    # 采购信息（可随流转一并提交；也可稍后单独保存）
    if to_status == STATUS_PURCHASING:
        purchase = getattr(payload, "purchase", None)
        rows = list(getattr(purchase, "items", None) or []) if purchase else []
        material_req_no = (
            (getattr(purchase, "material_req_no", None) or "").strip()
            or task.material_req_no
            or ""
        )
        owner = (getattr(purchase, "purchase_owner", None) or task.purchase_owner or "").strip()
        if purchase is None and task.purchase_items:
            rows = task.purchase_items
        _validate_purchase_payload(rows, material_req_no, owner)
        save_purchase(db, task, purchase, user, ip, validate=False)

    # 验收（安装结算）：[调整 2026-11-03] 从 to_confirm → installed 时填写验收明细
    # 需要制作的需求仍保留采购明细对齐校验；不需要制作的需求免填价格
    if to_status == STATUS_INSTALLED and task.need_production:
        install = getattr(payload, "install", None)
        rows = list(getattr(install, "items", None) or []) if install else []
        purchase_items = list(task.purchase_items or []) if install is not None else []
        if install is None and task.install_items:
            rows = task.install_items
        _validate_install_payload(rows, purchase_items)
        save_install(db, task, install, user, ip, validate=False)

    if to_status == STATUS_CANCELLED:
        if not remark:
            raise HTTPException(status_code=400, detail="作废需求需填写作废原因")
        task.cancelled_at = utc_now()
        task.cancelled_by = user.employee_id
        task.cancel_reason = remark

    # 记状态进入时间（耗时统计与"停留过久"提醒依据）
    now = utc_now()
    time_field = {
        STATUS_QUEUED: "queued_at",
        STATUS_COPY_CHECK: "copy_check_at",
        STATUS_DESIGNING: "designing_at",
        STATUS_REVIEWING: "reviewing_at",
        STATUS_REVISING: "revising_at",
        STATUS_PENDING_PURCHASE: "pending_purchase_at",
        STATUS_PURCHASING: "purchasing_at",
        STATUS_TO_CONFIRM: "to_confirm_at",
        STATUS_INSTALLED: "installed_at",
    }.get(to_status)
    if time_field:
        setattr(task, time_field, now)
    if from_status == STATUS_CANCELLED and to_status == STATUS_QUEUED:
        # 恢复：清空作废痕迹，重新排队（保留 timeline 里的历史记录）
        task.cancel_reason = None
        task.cancelled_by = None
        task.cancelled_at = None
        task.last_idle_notify_at = None

    task.status = to_status
    db.add(DesignTaskTimeline(
        task_id=task.id, from_status=from_status, to_status=to_status,
        operator_id=user.employee_id, operator_name=_display_name(user),
        remark=remark,
    ))
    db.flush()

    record_audit(
        db, action="task_status", actor=user.employee_id,
        detail=(
            f"需求 {task.oa_no} 状态变更（{TRANSITION_ACTIONS.get((from_status, to_status), '状态更新')}）："
            f"{STATUS_LABELS.get(from_status, from_status)}"
            f" → {STATUS_LABELS.get(to_status, to_status)}"
            + (f"（{remark}）" if remark else "")
        ),
        target=str(task.id), ip_address=ip,
    )

    # 状态变更通知：关联账号 + 项目负责人
    recipients = list(dict.fromkeys(
        member_ids(db, task.id) + ([task.owner_user_id] if task.owner_user_id else [])
    ))
    _notify(
        db, "task.status_changed", task, user,
        context=_notify_context(
            task,
            原状态=STATUS_LABELS.get(from_status, from_status),
            新状态=STATUS_LABELS.get(to_status, to_status),
            操作人=_display_name(user),
            说明=remark or "无",
        ),
        recipients=recipients,
        content_tail=(
            f"需求 {task.oa_no}（{task.title}）状态更新为「{STATUS_LABELS.get(to_status, to_status)}」"
        ),
    )
    if to_status == STATUS_INSTALLED and task.applicant_user_id:
        _notify(
            db, "task.installed", task, user,
            context=_notify_context(
                task,
                完成日期=(task.installed_at or now).strftime("%Y-%m-%d"),
                操作人=_display_name(user),
            ),
            recipients=[task.applicant_user_id],
            content_tail=f"需求 {task.oa_no}（{task.title}）已完成",
        )
    # [新增 2026-11-03] 审核退回通知（revising）
    if to_status == STATUS_REVISING and from_status == STATUS_REVIEWING:
        _notify(
            db, "task.review_rejected", task, user,
            context=_notify_context(
                task,
                修改意见=remark or "无",
                操作人=_display_name(user),
            ),
            recipients=recipients,
            content_tail=f"需求 {task.oa_no}（{task.title}）审核退回，请修改后重新提交",
        )
    # [新增 2026-11-03] 验收不通过通知（to_confirm → revising）
    if to_status == STATUS_REVISING and from_status == STATUS_TO_CONFIRM:
        _notify(
            db, "task.acceptance_rejected", task, user,
            context=_notify_context(
                task,
                异议说明=remark or "无",
                操作人=_display_name(user),
            ),
            recipients=recipients,
            content_tail=f"需求 {task.oa_no}（{task.title}）验收不通过，请修改后重新验收",
        )
    return task


# ── 采购 / 安装明细 ──────────────────────────────────────────────────

def save_purchase(
    db: Session, task: DesignTask, payload, user: User, ip: str | None = None,
    validate: bool = True,
) -> DesignTask:
    """保存采购信息（物资需求单号 + 负责人 + 明细多行，整体覆盖式保存）"""
    if payload is None:
        return task
    rows = list(getattr(payload, "items", None) or [])
    # [调整 2026-11-03] 「采购单号」改为「物资需求单号」；旧字段 purchase_no 兜底兼容
    material_req_no = (
        (getattr(payload, "material_req_no", None) or "").strip()
        or (getattr(payload, "purchase_no", None) or "").strip()
        or None
    )
    owner = (getattr(payload, "purchase_owner", None) or "").strip() or None
    if validate:
        _validate_purchase_payload(rows, material_req_no, owner)

    if owner:
        exists = db.query(User.employee_id).filter(User.employee_id == owner).first()
        if not exists:
            raise HTTPException(status_code=400, detail=f"采购负责人账号不存在: {owner}")

    task.material_req_no = material_req_no
    task.purchase_owner = owner

    db.query(DesignTaskPurchaseItem).filter(DesignTaskPurchaseItem.task_id == task.id).delete()
    for index, row in enumerate(rows):
        db.add(DesignTaskPurchaseItem(
            task_id=task.id, item_name=(row.item_name or "").strip(),
            spec=(getattr(row, "spec", None) or "").strip() or None,
            craft=(getattr(row, "craft", None) or "").strip() or None,
            quantity=getattr(row, "quantity", None),
            remark=(getattr(row, "remark", None) or "").strip() or None,
            sort_order=index,
        ))
    db.flush()
    record_audit(
        db, action="task_purchase", actor=user.employee_id,
        detail=f"任务 {task.oa_no} 采购信息：物资需求单号 {material_req_no or '-'}，负责人 {owner or '-'}，明细 {len(rows)} 行",
        target=str(task.id), ip_address=ip,
    )
    return task


def save_install(
    db: Session, task: DesignTask, payload, user: User, ip: str | None = None,
    validate: bool = True,
) -> DesignTask:
    """保存安装结算明细，并回写总价（金额仅 brand 部可见，但必须落库以便统计）。

    [调整 2026-10-17] 验收明细不再自由录入：条目（项目/数量）取自下单采购时的
    design_task_purchase_items，请求里只需要每行对应的采购价格。
    采购明细存在时即使调用方跳过校验，也在此处强制行数一致，避免落库错位。
    """
    if payload is None:
        return task
    rows = list(getattr(payload, "items", None) or [])
    purchase_items = list(task.purchase_items or [])
    if validate:
        _validate_install_payload(rows, purchase_items)
    elif purchase_items and len(rows) != len(purchase_items):
        raise HTTPException(
            status_code=400,
            detail=f"验收明细须与采购明细一一对应（采购明细共 {len(purchase_items)} 行）",
        )

    merged = _install_rows_to_save(rows, purchase_items)

    db.query(DesignTaskInstallItem).filter(DesignTaskInstallItem.task_id == task.id).delete()
    total = 0.0
    for index, (item_name, quantity, unit_price, remark) in enumerate(merged):
        amount = round2((unit_price or 0) * (quantity if quantity else 1))
        total += amount or 0
        db.add(DesignTaskInstallItem(
            task_id=task.id, item_name=item_name,
            unit_price=round2(unit_price), quantity=quantity, amount=amount,
            remark=remark, sort_order=index,
        ))
    task.install_total = round2(total) if rows else None
    db.flush()
    record_audit(
        db, action="task_install", actor=user.employee_id,
        detail=f"任务 {task.oa_no} 安装结算：明细 {len(rows)} 行，总价 {task.install_total}",
        target=str(task.id), ip_address=ip,
    )
    return task


# ── 附件 ─────────────────────────────────────────────────────────────

def _task_attachment_dir(task_id: int) -> str:
    return os.path.join(TASK_UPLOAD_ROOT, str(task_id))


def _remove_attachment_files(db: Session, task: DesignTask) -> None:
    """删除任务时清理磁盘附件（数据库行由级联删除处理）"""
    for item in list(task.attachments):
        # file_path 形如 /uploads/tasks/<id>/<文件名>，去掉前导斜杠即为 DATA_ROOT 下的相对路径
        path = os.path.join(str(DATA_ROOT), item.file_path.lstrip("/"))
        try:
            if os.path.isfile(path):
                os.remove(path)
        except OSError as exc:
            logger.warning("删除任务附件失败（忽略）: %s -> %s", item.file_path, exc)
    # 上传目录里可能存在"上传成功但未登记"的残留文件，一并清理
    directory = _task_attachment_dir(task.id)
    try:
        if os.path.isdir(directory) and not os.listdir(directory):
            os.rmdir(directory)
    except OSError:
        pass


def assert_attachment_allowed(task: DesignTask, user: User, purpose: str) -> None:
    """[新增 2026-11-04] 附件上传的阶段与角色约束（前后端同一口径，后端为准）。

    现场规则：
      文案附件 —— 仅创建人、且需求处于「核对文案」阶段可上传；
      设计文件 —— 仅需求处于「设计中」阶段可上传/关联；
      审核文件 —— 仅需求处于「待审核」阶段（审核通过/退回修改弹窗内）可上传；
      验收图片 —— 验收确认环节（待验收/已完成）可上传。
    目的：避免在错误阶段补传文件造成"审核前已改稿""设计未开始就传终稿"等口径混乱。
    """
    if purpose == ATTACHMENT_PURPOSE_ATTACHMENT:
        # 「排队」阶段放行是为了兼容录入表单：新增需求保存后立即上传所选文案附件
        # （此时状态还是 queued）；进入设计中后文案附件即冻结，避免审核前被替换。
        if task.status not in (STATUS_QUEUED, STATUS_COPY_CHECK):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」"
                    "不可上传文案附件，仅「核对文案」阶段可上传"
                ),
            )
        if task.creator_user_id and user.employee_id != task.creator_user_id:
            raise HTTPException(status_code=403, detail="仅需求创建人可上传文案附件")
        return
    if purpose == ATTACHMENT_PURPOSE_DESIGN_FILE:
        if task.status != STATUS_DESIGNING:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」"
                    "不可上传设计文件，仅「设计中」阶段可上传"
                ),
            )
        return
    if purpose == ATTACHMENT_PURPOSE_REVIEW_SHOT:
        if task.status != STATUS_REVIEWING:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」"
                    "不可上传审核文件，审核文件仅在审核通过/退回修改时上传"
                ),
            )
        return
    if purpose == ATTACHMENT_PURPOSE_ACCEPTANCE:
        if task.status not in (STATUS_TO_CONFIRM, STATUS_INSTALLED):
            raise HTTPException(
                status_code=400,
                detail="验收图片仅在「待验收」阶段可上传",
            )


def save_attachment_bytes(
    db: Session, task: DesignTask, content: bytes, original: str,
    content_type: str | None, user: User,
    purpose: str = ATTACHMENT_PURPOSE_ATTACHMENT,
) -> DesignTaskAttachment:
    """[新增 2026-11-04] 按字节内容保存任务附件（分片上传合并后复用同一落盘逻辑）。

    与人员照片分离：不受 700×700 最小分辨率限制，允许 PDF / Office / ZIP，
    扩展名与大小仍受白名单约束（防路径穿越与超大文件）。

    设计文件（purpose=design_file）额外登记到「文件管理」文件库，
    保证协作需求里上传的设计文件在文件库可查、可归类、可复用。
    """
    if purpose not in ATTACHMENT_PURPOSES:
        raise HTTPException(status_code=400, detail=f"未知的附件用途: {purpose}")
    # [新增 2026-11-04] 阶段与角色约束（文案附件仅创建人+核对文案；设计文件仅设计中；审核文件仅待审核）
    assert_attachment_allowed(task, user, purpose)
    if len(task.attachments) >= TASK_ATTACHMENT_MAX_COUNT:
        raise HTTPException(status_code=400, detail=f"单个任务最多上传 {TASK_ATTACHMENT_MAX_COUNT} 个附件")

    original = (original or "").strip()
    if not original:
        raise HTTPException(status_code=400, detail="文件名为空")
    ext = os.path.splitext(original)[1].lower()
    if ext not in TASK_ATTACHMENT_EXTENSIONS:
        allowed = "、".join(sorted(e.lstrip(".") for e in TASK_ATTACHMENT_EXTENSIONS))
        raise HTTPException(status_code=400, detail=f"不支持的文件类型，仅允许：{allowed}")
    if purpose == ATTACHMENT_PURPOSE_REVIEW_SHOT and ext not in REVIEW_SHOT_EXTENSIONS:
        raise HTTPException(status_code=400, detail="审核聊天截图仅支持 JPG / PNG / WebP 图片")
    if purpose == ATTACHMENT_PURPOSE_ACCEPTANCE and ext not in ACCEPTANCE_IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="验收图片仅支持 JPG / PNG / WebP 图片")

    # [调整 2026-11-04] 设计文件单独放宽到 300MB；其余附件沿用全局 20MB
    limit_mb = (
        settings.task_design_file_max_size_mb
        if purpose == ATTACHMENT_PURPOSE_DESIGN_FILE
        else settings.upload_max_size_mb
    )
    max_bytes = limit_mb * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件超过大小上限（{limit_mb}MB）",
        )
    if not content:
        raise HTTPException(status_code=400, detail="文件内容为空")

    directory = _task_attachment_dir(task.id)
    os.makedirs(directory, exist_ok=True)
    # 落盘文件名不使用原始名（防路径穿越与中文乱码），原始名保存在数据库
    stored_name = f"{int(utc_now().timestamp())}_{uuid.uuid4().hex[:8]}{ext}"
    full_path = os.path.join(directory, stored_name)
    with open(full_path, "wb") as handle:
        handle.write(content)

    record = DesignTaskAttachment(
        task_id=task.id,
        file_name=original[:255],
        file_path=f"/uploads/tasks/{task.id}/{stored_name}",
        file_size=len(content),
        content_type=content_type,
        uploader_id=user.employee_id,
        purpose=purpose,
        # [调整 2026-11-04] 设计文件上传后为「待审核」，审核通过才登记进文件库
        review_status=REVIEW_STATUS_PENDING if purpose == ATTACHMENT_PURPOSE_DESIGN_FILE else None,
        review_round=1,
    )
    db.add(record)
    db.flush()

    record_audit(
        db, action="task_attachment", actor=user.employee_id,
        detail=f"任务 {task.oa_no} 上传附件：{original}", target=str(task.id),
    )
    return record


def save_attachment(
    db: Session, task: DesignTask, upload: UploadFile, user: User,
    purpose: str = ATTACHMENT_PURPOSE_ATTACHMENT,
) -> DesignTaskAttachment:
    """保存任务附件（直传：一次读入内存后交给 save_attachment_bytes）。"""
    return save_attachment_bytes(
        db, task, upload.file.read(), upload.filename or "",
        upload.content_type, user, purpose,
    )


def pending_design_files(task: DesignTask) -> list[DesignTaskAttachment]:
    """当前待审核的设计文件（按上传顺序）。"""
    return [
        item for item in task.attachments
        if (item.purpose or "") == ATTACHMENT_PURPOSE_DESIGN_FILE
        and (item.review_status or REVIEW_STATUS_PENDING) == REVIEW_STATUS_PENDING
    ]


def design_file_summary(task: DesignTask) -> dict:
    """设计文件审核汇总：总数 / 待审核 / 已通过 / 已退回。"""
    files = [
        item for item in task.attachments
        if (item.purpose or "") == ATTACHMENT_PURPOSE_DESIGN_FILE
    ]
    counts = {REVIEW_STATUS_PENDING: 0, REVIEW_STATUS_APPROVED: 0, REVIEW_STATUS_REJECTED: 0}
    for item in files:
        key = item.review_status or REVIEW_STATUS_PENDING
        counts[key] = counts.get(key, 0) + 1
    return {
        "total": len(files),
        "pending": counts[REVIEW_STATUS_PENDING],
        "approved": counts[REVIEW_STATUS_APPROVED],
        "rejected": counts[REVIEW_STATUS_REJECTED],
    }


def apply_design_file_reviews(
    db: Session, task: DesignTask, reviews: list, user: User,
) -> dict:
    """[新增 2026-11-04] 逐份判定设计文件（审核通过 / 退回）。

    校验规则（缺一即 400）：
      1) 任务必须处于「待审核」；
      2) 本次提交必须覆盖**全部**待审核文件，不允许留 pending；
      3) 退回必须填写原因。

    副作用：
      - 通过的：review_status=approved，并在此刻登记进「文件管理」；
      - 退回的：review_status=rejected + 退回原因 + 保留期起算时间，轮次 +1；
      - 每条判定都写一条 DesignFileReview 历史（附件被 365 天清理后仍可追溯）。
    """
    from app.models.task import DesignFileReview
    from app.services.design_file_service import register_task_design_file

    if task.status != STATUS_REVIEWING:
        raise HTTPException(
            status_code=400,
            detail=f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」不可审核设计文件",
        )

    pending = {item.id: item for item in pending_design_files(task)}
    if not pending:
        return {"total": 0, "approved": 0, "rejected": 0, "all_approved": True}

    def pick(row, key):
        """兼容 Pydantic 模型与普通字典两种入参。"""
        value = row.get(key) if isinstance(row, dict) else getattr(row, key, None)
        return value

    decisions: dict[int, tuple[str, str | None]] = {}
    for row in reviews or []:
        attachment_id = pick(row, "attachment_id")
        result = (pick(row, "result") or "").strip()
        remark = (pick(row, "remark") or "").strip() or None
        if attachment_id not in pending:
            raise HTTPException(
                status_code=400,
                detail=f"设计文件 {attachment_id} 不属于本任务的待审核文件",
            )
        if attachment_id in decisions:
            raise HTTPException(status_code=400, detail=f"设计文件 {attachment_id} 重复提交判定")
        if result not in (REVIEW_STATUS_APPROVED, REVIEW_STATUS_REJECTED):
            raise HTTPException(
                status_code=400,
                detail=f"设计文件 {attachment_id} 的判定必须是 approved 或 rejected",
            )
        if result == REVIEW_STATUS_REJECTED and not remark:
            raise HTTPException(
                status_code=400,
                detail=f"退回设计文件「{pending[attachment_id].file_name}」必须填写原因",
            )
        decisions[attachment_id] = (result, remark)

    missing = [item.file_name for item in pending.values() if item.id not in decisions]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"请先完成全部设计文件判定，仍有 {len(missing)} 个未处理：{'、'.join(missing[:5])}",
        )

    now = utc_now()
    reviewer_name = _display_name(user)
    approved = rejected = 0
    for attachment_id, (result, remark) in decisions.items():
        item = pending[attachment_id]
        item.reviewed_by = user.employee_id
        item.reviewed_at = now
        if result == REVIEW_STATUS_APPROVED:
            item.review_status = REVIEW_STATUS_APPROVED
            item.review_remark = None
            approved += 1
            # 通过瞬间才进入文件管理（未通过的物理上不存在于文件库）
            stored_path = (item.file_path or "").lstrip("/")
            if stored_path.startswith("uploads/"):
                stored_path = stored_path[len("uploads/"):]
            register_task_design_file(
                db, stored_path, item.file_name,
                operator=item.uploader_id or user.employee_id,
                operator_name=reviewer_name,
                source_task_id=task.id, source_attachment_id=item.id,
            )
        else:
            item.review_status = REVIEW_STATUS_REJECTED
            item.review_remark = remark
            item.rejected_at = now
            item.review_round = (item.review_round or 1) + 1
            rejected += 1
        db.add(DesignFileReview(
            task_id=task.id, attachment_id=item.id, file_name=item.file_name,
            round=item.review_round or 1, result=result, remark=remark,
            reviewer_id=user.employee_id, reviewer_name=reviewer_name,
        ))

    db.flush()
    return {
        "total": len(decisions), "approved": approved, "rejected": rejected,
        "all_approved": rejected == 0,
    }


def approve_all_design_files(db: Session, task: DesignTask, user: User) -> int:
    """[新增 2026-11-04] 「无需审核」：把待审核设计文件全部置为通过并入库。

    免审不等于文件不可用——仍需沉淀到文件管理，供后续复用。
    """
    pending = pending_design_files(task)
    if not pending:
        return 0
    apply_design_file_reviews(
        db, task,
        [{"attachment_id": item.id, "result": REVIEW_STATUS_APPROVED} for item in pending],
        user,
    )
    return len(pending)


def delete_attachment(db: Session, task: DesignTask, attachment_id: int, user: User) -> None:
    """删除附件。

    [调整 2026-11-04] 设计文件同时登记在「文件管理」文件库，删除时：
      - 文件库记录移入回收站（保留物理文件，可从文件库恢复）；
      - 其余附件维持原逻辑：直接删除物理文件。
    """
    record = (
        db.query(DesignTaskAttachment)
        .filter(DesignTaskAttachment.id == attachment_id, DesignTaskAttachment.task_id == task.id)
        .first()
    )
    if record is None:
        raise HTTPException(status_code=404, detail="附件不存在")
    # [新增 2026-11-04] 删除与上传同口径：文案附件仅创建人+核对文案阶段；
    # 设计文件仅设计中也；审核文件是审核结论依据，流转后不可删（仅待审核阶段可删）。
    purpose = record.purpose or ATTACHMENT_PURPOSE_ATTACHMENT
    if purpose == ATTACHMENT_PURPOSE_ATTACHMENT:
        if task.status not in (STATUS_QUEUED, STATUS_COPY_CHECK):
            raise HTTPException(
                status_code=400,
                detail=f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」不可删除文案附件",
            )
        if task.creator_user_id and user.employee_id != task.creator_user_id:
            raise HTTPException(status_code=403, detail="仅需求创建人可删除文案附件")
    elif purpose == ATTACHMENT_PURPOSE_DESIGN_FILE:
        # [调整 2026-11-04] 已通过的文件是定稿，永久锁定；待审核/已退回的
        # 只允许在「设计中」或「需修改」阶段清理，避免审核前后被悄悄替换。
        if (record.review_status or REVIEW_STATUS_PENDING) == REVIEW_STATUS_APPROVED:
            raise HTTPException(
                status_code=400, detail="已通过审核的设计文件不可删除",
            )
        if task.status not in (STATUS_DESIGNING, STATUS_REVISING):
            raise HTTPException(
                status_code=400,
                detail=f"当前状态「{STATUS_LABELS.get(task.status, task.status)}」不可删除设计文件",
            )
    elif purpose == ATTACHMENT_PURPOSE_REVIEW_SHOT and task.status != STATUS_REVIEWING:
        raise HTTPException(
            status_code=400,
            detail="审核文件是审核结论依据，审核完成后不可删除",
        )

    file_name = record.file_name
    is_design_file = record.purpose == ATTACHMENT_PURPOSE_DESIGN_FILE
    if is_design_file:
        from app.models.design_file import DesignFile
        stored_path = record.file_path.lstrip("/")
        if stored_path.startswith("uploads/"):
            stored_path = stored_path[len("uploads/"):]
        library = db.query(DesignFile).filter(DesignFile.stored_path == stored_path).first()
        if library is not None and not library.is_deleted:
            library.is_deleted = True
            library.deleted_at = utc_now()
            library.deleted_by = user.employee_id
    else:
        file_path = os.path.join(str(DATA_ROOT), record.file_path.lstrip("/"))
        try:
            if os.path.isfile(file_path):
                os.remove(file_path)
        except OSError as exc:
            logger.warning("删除附件文件失败（忽略）: %s -> %s", record.file_path, exc)
    db.delete(record)
    db.flush()
    record_audit(
        db, action="task_attachment_delete", actor=user.employee_id,
        detail=f"任务 {task.oa_no} 删除附件：{file_name}", target=str(task.id),
    )


# ── 关联文件库文件（"关联附件"） ─────────────────────────────────────

def task_file_refs_dict(db: Session, task: DesignTask) -> list[dict]:
    """任务关联的文件库文件清单（含文件元信息）。

    文件可能已被删除或彻底清除，此时：
      - 软删（回收站）→ is_deleted=True，前端提示"已进回收站"；
      - 彻底删除 → missing=True，前端提示"文件已不存在"，任务详情不受影响。
    """
    refs = list(task.file_refs)
    if not refs:
        return []
    from app.models.design_file import DesignFile

    file_ids = [r.file_id for r in refs]
    files = {
        row.id: row
        for row in db.query(DesignFile).filter(DesignFile.id.in_(file_ids)).all()
    }
    result = []
    for ref in refs:
        record = files.get(ref.file_id)
        result.append({
            "id": ref.id,
            "file_id": ref.file_id,
            "note": ref.note,
            "created_by": ref.created_by,
            "created_at": ref.created_at.isoformat() if ref.created_at else None,
            "name": record.name if record else None,
            "file_ext": record.file_ext if record else None,
            "file_size": record.file_size if record else None,
            "is_standard": bool(record.is_standard) if record else False,
            "category_name": record.category.name if record and record.category else None,
            "is_deleted": bool(record.is_deleted) if record else None,
            "missing": record is None,
        })
    return result


def add_file_refs(
    db: Session, task: DesignTask, file_ids: list[int], user: User,
    ip: str | None = None, note: str | None = None,
) -> int:
    """关联文件库文件（幂等：重复关联同一文件不报错也不重复写入）。

    校验：
      - 文件必须存在且**不在回收站**（关联一个待删文件没有意义）；
      - 单个任务的关联总数不超过 TASK_FILE_REF_MAX_COUNT。
    """
    from app.models.design_file import DesignFile
    from app.models.task import TASK_FILE_REF_MAX_COUNT, DesignTaskFileRef

    ids = [int(value) for value in (file_ids or []) if value]
    if not ids:
        return 0

    found = {
        row.id
        for row in db.query(DesignFile).filter(DesignFile.id.in_(ids)).all()
        if not row.is_deleted
    }
    missing = [value for value in ids if value not in found]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"以下文件不存在或已在回收站，无法关联：{', '.join(str(m) for m in missing)}",
        )

    current = {ref.file_id for ref in task.file_refs}
    if len(current | set(ids)) > TASK_FILE_REF_MAX_COUNT:
        raise HTTPException(
            status_code=400, detail=f"单个任务最多关联 {TASK_FILE_REF_MAX_COUNT} 个文件库文件",
        )

    added = 0
    for file_id in ids:
        if file_id in current:
            continue
        db.add(DesignTaskFileRef(
            task_id=task.id, file_id=file_id, note=note, created_by=user.employee_id,
        ))
        added += 1
    db.flush()
    if added:
        record_audit(
            db, action="task_file_ref", actor=user.employee_id,
            detail=f"任务 {task.oa_no} 关联文件库文件 {added} 个：{ids}",
            target=str(task.id), ip_address=ip,
        )
    return added


def delete_file_ref(
    db: Session, task: DesignTask, ref_id: int, user: User, ip: str | None = None,
) -> None:
    """解除关联（不删除文件本身 —— 文件库里的文件仍归文件库管理）"""
    ref = next((item for item in task.file_refs if item.id == ref_id), None)
    if ref is None:
        raise HTTPException(status_code=404, detail="关联记录不存在")
    file_id = ref.file_id
    db.delete(ref)
    db.flush()
    record_audit(
        db, action="task_file_unref", actor=user.employee_id,
        detail=f"任务 {task.oa_no} 解除文件关联：file_id={file_id}",
        target=str(task.id), ip_address=ip,
    )


def sync_file_refs(
    db: Session, task: DesignTask, file_ids: list[int], user: User, ip: str | None = None,
) -> None:
    """整体覆盖式同步（编辑任务时使用）：新增缺的、移除多的。"""
    target = {int(value) for value in (file_ids or []) if value}
    current = {ref.file_id for ref in task.file_refs}
    to_remove = current - target
    if to_remove:
        for ref in list(task.file_refs):
            if ref.file_id in to_remove:
                db.delete(ref)
        db.flush()
    if target - current:
        add_file_refs(db, task, list(target - current), user, ip)


# ── 通知封装 ─────────────────────────────────────────────────────────

def _notify(
    db: Session, event_code: str, task: DesignTask, actor: User, *,
    context: dict, recipients: list[str], content_tail: str,
) -> int:
    """发送业务通知（收件人为任务关联账号，自动排除操作者本人）"""
    return notification_center.emit(
        db, event_code,
        context=context,
        recipients=list(recipients or []),
        actor_id=actor.employee_id,
        related_type="task",
        related_id=task.id,
        fallback_title=f"协作需求：{task.title}",
        fallback_content=content_tail,
    )


def _notify_managers(
    db: Session, event_code: str, task: DesignTask, actor: User, *,
    context: dict, content_tail: str,
) -> int:
    """发送给「品牌部」（品牌部员工 + 超级管理员，见 task_manager_ids）。"""
    return notification_center.emit(
        db, event_code,
        context=context,
        recipients=task_manager_ids(db),
        actor_id=actor.employee_id,
        related_type="task",
        related_id=task.id,
        fallback_title=f"协作需求：{task.title}",
        fallback_content=content_tail,
    )


def task_manager_ids(db: Session) -> list[str]:
    """所有「可见全部任务」的账号（定时提醒 / 紧急需求通知使用）。

    [调整 2026-11-05] 与可见性同口径：持有 `task.view_all`（查看全部任务）的账号。
    默认即品牌部员工与超级管理员；管理者后续给其他角色勾选该权限后，
    他们同样纳入通知范围（反之被回收后不再收到）。
    """
    from sqlalchemy.orm import joinedload

    from app.dependencies import PERM_TASK_VIEW_ALL, has_permission

    users = (
        db.query(User)
        .options(
            joinedload(User.roles).joinedload(Role.permissions),
            joinedload(User.role_obj).joinedload(Role.permissions),
        )
        .filter(User.is_active.is_(True))
        .all()
    )
    return [user.employee_id for user in users if has_permission(user, PERM_TASK_VIEW_ALL)]


# ── 批量查询辅助（列表接口使用） ─────────────────────────────────────

def fetch_tasks(
    db: Session, user: User, *,
    status: str | None = None, status_group: str | None = None,
    urgency: str | None = None,
    overdue: bool | None = None, applicant: str | None = None,
    owner: str | None = None, task_type: str | None = None,
    keyword: str | None = None, demand_from: str | None = None, demand_to: str | None = None,
    created_from: str | None = None, created_to: str | None = None,
) -> list[DesignTask]:
    """按条件取任务（可见性由 visible_task_query 保证）。返回全部匹配项，排序在服务层做。

    [调整 2026-10-20] 新增生成时间区间（created_from / created_to，均为**日期且含当天**）：
    数据管理页「协作需求导出」需要按申请日期筛选，created_at 落库为 UTC，
    这里统一按北京业务日期换算边界，避免 00:00-08:00 创建的任务被漏掉/多算。
    需求时间区间同步改为「含截止当天」，与界面日期选择的直觉一致。
    """
    query = visible_task_query(db, user)
    # [新增 2026-10-20] 页面顶部页签：all 全部 / active 未完成 / completed 已完成 / cancelled 已作废
    # 与 status（精确状态）可叠加；页签是粗筛，精确状态是细筛。
    if status_group == "active":
        query = query.filter(DesignTask.status.notin_(TERMINAL_STATUSES))
    elif status_group == "completed":
        query = query.filter(DesignTask.status == STATUS_INSTALLED)
    elif status_group == "cancelled":
        query = query.filter(DesignTask.status == STATUS_CANCELLED)
    if status:
        query = query.filter(DesignTask.status == status)
    if applicant:
        query = query.filter(DesignTask.applicant_user_id == applicant)
    if owner:
        query = query.filter(DesignTask.owner_user_id == owner)
    if task_type:
        query = query.filter(DesignTask.task_type == task_type)
    if keyword:
        like = f"%{keyword.strip()}%"
        query = query.filter(or_(DesignTask.oa_no.like(like), DesignTask.title.like(like)))
    if demand_from:
        query = query.filter(DesignTask.demand_date >= _parse_date(demand_from, "需求时间起"))
    if demand_to:
        # 含截止当天：需求时间是用户录入的本地日期时间，加一天做开区间即可
        query = query.filter(
            DesignTask.demand_date < _parse_date(demand_to, "需求时间止") + timedelta(days=1)
        )
    if created_from:
        query = query.filter(
            DesignTask.created_at >= _parse_created_bound(created_from, "生成时间起")
        )
    if created_to:
        query = query.filter(
            DesignTask.created_at < _parse_created_bound(created_to, "生成时间止", end_of_day=True)
        )
    tasks = query.order_by(DesignTask.created_at.asc()).all()

    # 紧急度与逾期是计算值，无法在 SQL 层过滤（依赖工作日口径），故在内存里筛
    if urgency:
        tasks = [t for t in tasks if compute_urgency(t.created_at, t.demand_date) == urgency]
    if overdue is not None:
        tasks = [t for t in tasks if is_overdue(t) == overdue]
    return tasks


# ── 定时提醒（由 backup_service 的调度器每日调用） ───────────────────

# 「停留排队中过久」阈值与提醒间隔（均按工作日，已与需求确认）
IDLE_ALERT_WORKDAYS = 15
IDLE_REMIND_EVERY_WORKDAYS = 7


def run_daily_reminders(db: Session) -> dict:
    """每日检查并发送两类提醒，返回统计信息。

    1. 停留过久：仍在「排队中」且生成至今满 15 个工作日 —— 说明任务被"钉"在队列里
       迟迟未开工；满 15 个工作日后每 7 个工作日提醒一次（避免天天打扰）。
    2. 已逾期：超过需求时间仍未安装完成 —— 每个自然日最多提醒一次。

    收件人 = 任务关联账号 + 品牌部；同一任务同一轮只发一条（两类同时命中时优先
    「已逾期」）。事件开关关闭时 emit 内部直接返回 0，不影响业务数据。
    """
    from app.services.task_schedule import workdays_between

    today = date.today()
    managers = task_manager_ids(db)
    tasks = (
        db.query(DesignTask)
        .filter(DesignTask.status.notin_((STATUS_INSTALLED, STATUS_CANCELLED)))
        .all()
    )

    idle_sent = 0
    overdue_sent = 0
    for task in tasks:
        # [调整 2026-10-05] 收件人补上项目负责人：负责人不再限定品牌部角色，
        # 可能是没有任务管理权限的普通账号，需要单独收到停留过久 / 逾期提醒
        recipients = list(dict.fromkeys(
            member_ids(db, task.id) + [task.owner_user_id or ""] + managers,
        ))
        recipients = [r for r in recipients if r]
        if not recipients:
            continue

        if is_overdue(task, today):
            # 同一自然日只提醒一次
            if task.last_overdue_notify_at and task.last_overdue_notify_at.date() == today:
                continue
            sent = notification_center.emit(
                db, "task.overdue",
                context=_notify_context(
                    task,
                    需求时间=task.demand_date.strftime("%Y-%m-%d") if task.demand_date else "",
                    当前状态=STATUS_LABELS.get(task.status, task.status),
                    逾期工作日=abs(workdays_between(today, task.demand_date) or 0),
                ),
                recipients=recipients,
                related_type="task", related_id=task.id,
                fallback_title=f"需求已逾期：{task.oa_no}",
                fallback_content=(
                    f"需求 {task.oa_no}（{task.title}）已超过需求时间 "
                    f"{task.demand_date.strftime('%Y-%m-%d') if task.demand_date else ''}，"
                    f"当前状态：{STATUS_LABELS.get(task.status, task.status)}"
                ),
            )
            if sent:
                task.last_overdue_notify_at = utc_now()
                overdue_sent += 1
            continue

        if task.status != STATUS_QUEUED:
            continue
        idle_workdays = workdays_between(task.created_at, today)
        if idle_workdays < IDLE_ALERT_WORKDAYS:
            continue
        if task.last_idle_notify_at:
            since_last = workdays_between(task.last_idle_notify_at, today)
            if since_last < IDLE_REMIND_EVERY_WORKDAYS:
                continue
        sent = notification_center.emit(
            db, "task.idle_15d",
            context=_notify_context(
                task,
                停留工作日=idle_workdays,
                需求时间=task.demand_date.strftime("%Y-%m-%d") if task.demand_date else "无",
            ),
            recipients=recipients,
            related_type="task", related_id=task.id,
            fallback_title=f"需求停留过久：{task.oa_no}",
            fallback_content=(
                f"需求 {task.oa_no}（{task.title}）在「排队中」已停留 {idle_workdays} 个工作日，"
                "请安排推进或调整排期"
            ),
        )
        if sent:
            task.last_idle_notify_at = utc_now()
            idle_sent += 1

    if idle_sent or overdue_sent:
        logger.info("协作需求提醒：停留过久 %d 条、逾期 %d 条", idle_sent, overdue_sent)
    return {"idle": idle_sent, "overdue": overdue_sent}


def scheduled_task_reminders() -> dict:
    """调度器入口（无参数，自行管理会话与事务）"""
    from app.database import SessionLocal
    from app.services.system_config_service import get_feature_flags, is_feature_default_enabled

    db = SessionLocal()
    try:
        # [调整 2026-11-30] 兜底取功能默认值（协作需求默认关闭），与接口层判定口径一致
        if not get_feature_flags(db).get("tasks", is_feature_default_enabled("tasks")):
            return {"skipped": "功能开关已关闭"}
        result = run_daily_reminders(db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        logger.error("协作需求每日提醒执行失败", exc_info=True)
        return {"error": True}
    finally:
        db.close()
