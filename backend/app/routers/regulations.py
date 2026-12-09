# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

# [修复 2026-09-01] 添加 Request 导入，用于获取客户端 IP 地址记录到系统日志
import logging
import os
import re

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import (
    ROLE_SUPER_ADMIN,
    get_current_user,
    require_permission,
    require_any_permission,
    PERM_REGULATION_VIEW, PERM_REGULATION_CREATE, PERM_REGULATION_EDIT, PERM_REGULATION_DELETE,
)
from app.models.design_file import DesignFile
from app.models.user import User
from app.models.regulation import Regulation, RegulationCategory, RegulationFile, RegulationHistory
# [新增 2026-11-05] 制度 PDF 在线预览与首页截图
from app.services.pdf_preview_service import render_pdf_first_page_jpeg
from app.services.upload_service import UPLOAD_ROOT
from app.schemas.regulation import (
    CategoryCreate, CategoryUpdate, CategoryOut,
    RegulationCreate, RegulationUpdate, RegulationOut, RegulationDetailOut, RegulationListOut,
    RegulationHistoryOut, RegulationHistoryDetailOut, RegulationReviewIn,
)
from app.services.audit_service import record_audit
# [新增 2026-09-15] 站内信提醒：制度 / 制度分类变更后通知管理方
from app.services.modification_notify import notify_super_admins
from app.utils import utc_now, get_client_ip

router = APIRouter(prefix="/api/regulations", tags=["制度管理"])

logger = logging.getLogger(__name__)


def _notify_regulation_change(db: Session, current_user: User, obj_label: str, summary: str) -> None:
    """[新增 2026-09-15] 制度变更站内信（制度 / 分类共用出口，失败静默）

    制度与分类的增删改此前只留痕不提醒，管理方无从知晓制度库变化；
    在每个写端点留痕后统一补发站内信（事件：regulation.changed）。
    """
    try:
        mod_user = db.query(User).filter(User.employee_id == current_user.employee_id).first()
        modifier_name = mod_user.name if mod_user else current_user.employee_id
        notify_super_admins(
            db,
            title=f"制度变更：{obj_label}",
            content=f"{modifier_name} {summary}",
            related_type="regulation",
            exclude_user_id=current_user.employee_id,
            event_code="regulation.changed",
            context={"操作人": modifier_name, "对象": obj_label, "变更内容": summary},
        )
        db.commit()
    except Exception:
        db.rollback()


# ==================== 类别管理 ====================

@router.get("/categories", response_model=list[CategoryOut])
def list_categories(
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """获取所有制度类别（需查看制度权限）"""
    return db.query(RegulationCategory).order_by(RegulationCategory.sort_order, RegulationCategory.id).all()


@router.post("/categories", response_model=CategoryOut)
def create_category(
    data: CategoryCreate,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_CREATE)),
    db: Session = Depends(get_db),
):
    """新增制度类别（需新增制度权限）

    [新增] 类别代码 code 必填且为3位大写英文字母，名称与代码均唯一。
    """
    if db.query(RegulationCategory).filter(RegulationCategory.name == data.name).first():
        raise HTTPException(400, "该类别名称已存在")
    if db.query(RegulationCategory).filter(RegulationCategory.code == data.code).first():
        raise HTTPException(400, f"类别代码 {data.code} 已存在")
    cat = RegulationCategory(name=data.name, code=data.code, sort_order=data.sort_order)
    db.add(cat)
    db.commit()
    db.refresh(cat)
    # [改进/A2] 类别新增留痕
    try:
        client_ip = get_client_ip(request)
        record_audit(db, "regulation_category_create", current_user.employee_id,
                     detail=f"name={cat.name} code={cat.code}", target=str(cat.id), ip_address=client_ip)
        db.commit()
    except Exception:
        db.rollback()
    # [新增 2026-09-15] 补发站内信（事件：regulation.changed）
    _notify_regulation_change(
        db, current_user, f"分类「{cat.name}」",
        f"新增了制度分类「{cat.name}」（代码 {cat.code}）",
    )
    return cat


@router.delete("/categories/{category_id}")
def delete_category(
    category_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_DELETE)),
    db: Session = Depends(get_db),
):
    """删除制度类别（需删除制度权限）"""
    cat = db.query(RegulationCategory).filter(RegulationCategory.id == category_id).first()
    if not cat:
        raise HTTPException(404, "类别不存在")
    count = db.query(Regulation).filter(Regulation.category_id == category_id).count()
    if count > 0:
        raise HTTPException(400, f"该类别下有 {count} 条制度，无法删除")
    cat_name = cat.name
    db.delete(cat)
    db.commit()
    # [改进/A2] 类别删除留痕
    try:
        client_ip = get_client_ip(request)
        record_audit(db, "regulation_category_delete", current_user.employee_id,
                     detail=f"name={cat_name}", target=str(category_id), ip_address=client_ip)
        db.commit()
    except Exception:
        db.rollback()
    # [新增 2026-09-15] 补发站内信（事件：regulation.changed）
    _notify_regulation_change(db, current_user, f"分类「{cat_name}」", f"删除了制度分类「{cat_name}」")
    return {"message": "删除成功"}


@router.put("/categories/{category_id}", response_model=CategoryOut)
def update_category(
    category_id: int,
    data: CategoryUpdate,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_EDIT)),
    db: Session = Depends(get_db),
):
    """[新增] 编辑制度类别名称/代码（需编辑制度权限）"""
    cat = db.query(RegulationCategory).filter(RegulationCategory.id == category_id).first()
    if not cat:
        raise HTTPException(404, "类别不存在")
    # 记录修改前的值
    old_name, old_code = cat.name, cat.code
    changes = []
    if data.name is not None:
        if not data.name.strip():
            raise HTTPException(400, "类别名称不能为空")
        dup = db.query(RegulationCategory).filter(
            RegulationCategory.name == data.name,
            RegulationCategory.id != category_id,
        ).first()
        if dup:
            raise HTTPException(400, "该类别名称已存在")
        if data.name != old_name:
            changes.append(f"名称: {old_name} → {data.name}")
        cat.name = data.name
    if data.code is not None:
        dup = db.query(RegulationCategory).filter(
            RegulationCategory.code == data.code,
            RegulationCategory.id != category_id,
        ).first()
        if dup:
            raise HTTPException(400, f"类别代码 {data.code} 已存在")
        if data.code != old_code:
            changes.append(f"代码: {old_code} → {data.code}")
        cat.code = data.code
    db.commit()
    db.refresh(cat)
    # [修复 2026-09-01] 类别编辑留痕（原先缺失）
    if changes:
        try:
            client_ip = get_client_ip(request)
            record_audit(db, "regulation_category_update", current_user.employee_id,
                         detail="；".join(changes), target=str(category_id), ip_address=client_ip)
            db.commit()
        except Exception:
            db.rollback()
        # [新增 2026-09-15] 补发站内信（事件：regulation.changed；仅在字段确有变化时发送）
        _notify_regulation_change(
            db, current_user, f"分类「{cat.name}」",
            "修改了制度分类「{}」：{}".format(cat.name, "；".join(changes)),
        )
    return cat


# ==================== 版本号生成 ====================

def _gen_version(reg: Regulation, category_code: str) -> str:
    """[新增] 自动生成下一个版本号：V{01-99}_{类别代码}_{YYMMDD}

    数字从 01 开始，每次+1，99 后变 00。类别代码从 category.code 取，无类别用 "XXX"。
    """
    num = 1
    if reg.id and reg.history and len(reg.history) > 0:
        m = re.match(r'^V(\d{2})_', reg.history[0].version or '')
        if m:
            num = int(m.group(1)) + 1
            if num > 99:
                num = 0
    date_part = utc_now().strftime("%y%m%d")
    return f"V{num:02d}_{category_code}_{date_part}"


def _record_history(
    reg: Regulation, version: str, content: str, editor: str, change_summary: str = "",
) -> RegulationHistory:
    """[新增] 创建一条版本历史记录（含版本号+内容快照）"""
    return RegulationHistory(
        regulation_id=reg.id,
        version=version,
        content=content,
        edited_by=editor,
        change_summary=change_summary,
    )


def _sync_regulation_files(db: Session, reg: Regulation, file_ids: list[int], operator: str) -> int:
    """[新增 2026-11-04] 覆盖式同步制度关联的文件库文件。

    入参为空数组表示「清空关联」；调用方仅在显式传了 file_ids 时才调用本函数，
    避免不传字段被误判为清空。返回最终关联数量。
    """
    from app.models.design_file import DesignFile
    from app.models.regulation import RegulationFile

    wanted = list(dict.fromkeys(int(item) for item in file_ids if item))
    existing = {row.file_id: row for row in db.query(RegulationFile).filter(
        RegulationFile.regulation_id == reg.id,
    ).all()}

    # 删除不再需要的关联
    for file_id, row in existing.items():
        if file_id not in wanted:
            db.delete(row)

    # 新增关联（校验文件存在，避免脏引用）
    to_add = [file_id for file_id in wanted if file_id not in existing]
    if to_add:
        valid_ids = {
            row.id for row in db.query(DesignFile.id).filter(DesignFile.id.in_(to_add)).all()
        }
        for file_id in to_add:
            if file_id not in valid_ids:
                raise HTTPException(400, f"文件不存在：{file_id}")
            db.add(RegulationFile(
                regulation_id=reg.id, file_id=file_id, created_by=operator,
            ))
    return len(wanted)


# ==================== [新增 2026-11-05] PDF 优先与文件预览 ====================

# 在线预览支持的扩展名（与文件库口径一致：图片 + PDF）
_PREVIEW_MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


def _content_blank(html: str | None) -> bool:
    """富文本是否为空：富文本编辑器提交的空内容通常是 `<p><br></p>` 之类的标签串。"""
    if not html:
        return True
    text = re.sub(r"<[^>]+>", "", html).replace("&nbsp;", " ")
    return not text.strip()


def _pdf_file_ids(db: Session, file_ids) -> set[int]:
    """入参文件 ID 中实际为 PDF 的那部分（用于判断「以 PDF 为准」是否成立）。"""
    wanted = [int(item) for item in (file_ids or []) if item]
    if not wanted:
        return set()
    rows = db.query(DesignFile.id, DesignFile.file_ext).filter(
        DesignFile.id.in_(wanted),
        DesignFile.is_deleted.is_(False),
    ).all()
    return {row[0] for row in rows if (row[1] or "").lower() == ".pdf"}


def _assert_content_or_pdf(db: Session, file_ids, content: str | None) -> None:
    """制度正文二选一：关联了 PDF 文件则富文本可留空，否则必须填写。"""
    if not _content_blank(content):
        return
    if _pdf_file_ids(db, file_ids):
        return
    raise HTTPException(400, "未关联 PDF 制度文件时必须填写制度内容")


def _linked_file_or_404(db: Session, regulation_id: int, file_id: int) -> DesignFile:
    """取制度关联文件；未关联、已删除或记录缺失一律 404（避免跨制度越权取文件）。"""
    link = db.query(RegulationFile.id).filter(
        RegulationFile.regulation_id == regulation_id,
        RegulationFile.file_id == file_id,
    ).first()
    if not link:
        raise HTTPException(404, "该文件未关联到此制度")
    record = db.query(DesignFile).filter(DesignFile.id == file_id).first()
    if not record:
        raise HTTPException(404, "文件不存在")
    if record.is_deleted:
        raise HTTPException(404, "文件已移入回收站")
    return record


# ==================== [新增 2026-11-05] 制度来源与审核发布 ====================

REVIEW_PENDING = "pending"
REVIEW_APPROVED = "approved"
REVIEW_REJECTED = "rejected"
REVIEW_STATUSES = (REVIEW_PENDING, REVIEW_APPROVED, REVIEW_REJECTED)
REVIEW_STATUS_LABELS = {
    REVIEW_PENDING: "待审核",
    REVIEW_APPROVED: "已通过",
    REVIEW_REJECTED: "已驳回",
}


def _is_super_admin(user: User) -> bool:
    return ROLE_SUPER_ADMIN in (user.role_names or [])


def _status_of(reg: Regulation) -> str:
    """审核状态（存量记录无值时视为已通过，保持既有可见性）。"""
    return (reg.review_status or REVIEW_APPROVED).strip() or REVIEW_APPROVED


def _resolve_source(db: Session, source_user_id: str | None) -> User:
    """校验制度来源人：必须是在职账号，返回该账号（用于取姓名冗余展示）。"""
    employee_id = (source_user_id or "").strip()
    if not employee_id:
        raise HTTPException(400, "请选择制度来源人")
    owner = db.query(User).filter(User.employee_id == employee_id).first()
    if not owner or not owner.is_active:
        raise HTTPException(400, "制度来源人不存在或已停用")
    return owner


def _can_read_regulation(user: User, reg: Regulation) -> bool:
    """未发布的制度仅创建人、来源人、超级管理员可见。"""
    if _status_of(reg) == REVIEW_APPROVED:
        return True
    if _is_super_admin(user):
        return True
    return user.employee_id in (reg.creator_id, reg.source_user_id)


def _get_readable_regulation_or_404(db: Session, regulation_id: int, user: User) -> Regulation:
    """取制度并校验可见性（详情 / 历史版本 / 附件预览共用同一口径）。"""
    reg = db.query(Regulation).filter(Regulation.id == regulation_id).first()
    if not reg or not _can_read_regulation(user, reg):
        raise HTTPException(404, "制度不存在")
    return reg


def _notify_review_event(
    db: Session, reg: Regulation, event_code: str, *,
    title: str, content: str, context: dict, recipients: list[str],
) -> None:
    """审核类站内信（失败静默，不影响主流程事务结果）。"""
    from app.services import notification_center

    try:
        notification_center.emit(
            db, event_code,
            context=context,
            recipients=[item for item in recipients if item],
            related_type="regulation",
            related_id=reg.id,
            fallback_title=title,
            fallback_content=content,
        )
        db.commit()
    except Exception:
        db.rollback()
        logger.warning("[制度审核] 站内信发送失败: regulation_id=%s event=%s", reg.id, event_code, exc_info=True)


# ==================== 制度管理 ====================

@router.get("", response_model=RegulationListOut)
def list_regulations(
    keyword: str = Query("", description="搜索关键词"),
    category_id: int = Query(0, description="类别筛选"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """获取制度列表（需查看制度权限）

    [调整 2026-11-05] 只发布「来源人审核通过」的制度；待审核 / 已驳回的记录
    仅创建人、来源人与超级管理员可见，便于其跟踪与处理。
    """
    q = db.query(Regulation)
    if not _is_super_admin(current_user):
        q = q.filter(or_(
            Regulation.review_status == REVIEW_APPROVED,
            Regulation.review_status.is_(None),
            Regulation.creator_id == current_user.employee_id,
            Regulation.source_user_id == current_user.employee_id,
        ))
    if keyword:
        q = q.filter(Regulation.name.contains(keyword))
    if category_id:
        q = q.filter(Regulation.category_id == category_id)
    total = q.count()
    items = q.order_by(Regulation.updated_at.desc()).offset((page - 1) * page_size).limit(page_size).all()
    return RegulationListOut(items=items, total=total)


@router.get("/review-items", response_model=RegulationListOut)
def list_regulation_review_items(
    status: str = Query(REVIEW_PENDING, description="审核状态筛选"),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 我的制度审核清单（信息审核 → 制度审核）。

    普通账号只看「我是来源人」的制度；超级管理员看全部（避免来源人离职后无法处理）。
    """
    q = db.query(Regulation)
    if not _is_super_admin(current_user):
        q = q.filter(Regulation.source_user_id == current_user.employee_id)
    if status in REVIEW_STATUSES:
        q = q.filter(Regulation.review_status == status)
    total = q.count()
    items = (
        q.order_by(Regulation.updated_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return RegulationListOut(items=items, total=total)


@router.get("/review-items/pending-count")
def regulation_review_pending_count(
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 待我确认的制度数量（信息审核菜单角标）。"""
    q = db.query(Regulation).filter(Regulation.review_status == REVIEW_PENDING)
    if not _is_super_admin(current_user):
        q = q.filter(Regulation.source_user_id == current_user.employee_id)
    return {"count": q.count()}


@router.get("/source-options")
def regulation_source_options(
    keyword: str = Query("", description="按工号 / 姓名搜索"),
    limit: int = Query(50, ge=1, le=100),
    current_user: User = Depends(require_any_permission(PERM_REGULATION_CREATE, PERM_REGULATION_EDIT)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 制度来源人选项（在职账号）。

    不复用 `GET /api/users`：制度创建/编辑者不一定有 user.view 权限，
    这里只暴露工号、姓名、科室三个字段，供下拉选择使用。
    """
    q = db.query(User).filter(User.is_active.is_(True))
    text = (keyword or "").strip()
    if text:
        q = q.filter(or_(User.employee_id.contains(text), User.name.contains(text)))
    rows = q.order_by(User.employee_id).limit(limit).all()
    return {
        "items": [
            {
                "employee_id": row.employee_id,
                "name": row.name or row.employee_id,
                "department": row.department or "",
            }
            for row in rows
        ],
    }


@router.get("/{regulation_id}", response_model=RegulationDetailOut)
def get_regulation(
    regulation_id: int,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """获取制度详情（含修改历史，需查看制度权限；未发布的仅相关人可见）"""
    return _get_readable_regulation_or_404(db, regulation_id, current_user)


@router.post("", response_model=RegulationOut)
def create_regulation(
    data: RegulationCreate,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_CREATE)),
    db: Session = Depends(get_db),
):
    """新增制度（需新增制度权限，版本号自动生成 V01_{类别代码}_{年月日}）

    [调整 2026-11-05] 必须指定制度来源人；新增后处于「待审核」，
    由来源人确认通过后才发布、才允许修改。
    """
    editor = current_user.name or current_user.employee_id

    # [新增 2026-11-05] 正文二选一：未关联 PDF 制度文件时必须填写富文本内容
    _assert_content_or_pdf(db, data.file_ids, data.content)
    # 制度来源人必填且必须是有效在职账号
    source = _resolve_source(db, data.source_user_id)

    # 查找类别名称和代码
    cat = None
    if data.category_id:
        cat = db.query(RegulationCategory).filter(RegulationCategory.id == data.category_id).first()
    cat_name = cat.name if cat else (data.category_name or None)
    cat_code = (cat.code if cat and cat.code else "XXX")

    reg = Regulation(
        name=data.name,
        category_id=data.category_id,
        category_name=cat_name,
        content=data.content,
        created_by=editor,
        creator_id=current_user.employee_id,
        updated_by=editor,
        source_user_id=source.employee_id,
        source_name=source.name,
        review_status=REVIEW_PENDING,
    )
    db.add(reg)
    db.commit()
    db.refresh(reg)

    # [新增] 自动生成版本号：V01_{类别代码}_{年月日}
    version = f"V01_{cat_code}_{utc_now().strftime('%y%m%d')}"
    reg.version = version

    # [新增 2026-11-04] 关联制度设计文件（引用文件库，不复制）
    if data.file_ids is not None:
        _sync_regulation_files(db, reg, data.file_ids, current_user.employee_id)

    # [新增] 记录初始版本历史（含内容快照）
    db.add(_record_history(reg, version, reg.content or '', editor))
    db.commit()

    # [改进/A2] 制度新增留痕
    try:
        client_ip = get_client_ip(request)
        record_audit(db, "regulation_create", current_user.employee_id,
                     detail=f"name={reg.name} version={version}", target=str(reg.id), ip_address=client_ip)
        db.commit()
    except Exception:
        db.rollback()
    # [新增 2026-09-15] 补发站内信（事件：regulation.changed）
    _notify_regulation_change(
        db, current_user, f"制度「{reg.name}」",
        f"新增了制度「{reg.name}」（版本 {version}）",
    )
    # [新增 2026-11-05] 审核提醒：通知制度来源人确认后发布
    _notify_review_event(
        db, reg, "regulation.review_required",
        title=f"制度待审核：{reg.name}",
        content=f"{editor} 提交的制度「{reg.name}」（版本 {version}）待您确认，确认通过后才会发布。",
        context={"操作人": editor, "制度名称": reg.name, "版本": version},
        recipients=[source.employee_id],
    )
    return reg


@router.put("/{regulation_id}", response_model=RegulationOut)
def update_regulation(
    regulation_id: int,
    data: RegulationUpdate,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_EDIT)),
    db: Session = Depends(get_db),
):
    """修改制度（需编辑制度权限；版本号自动递增，每次修改创建历史版本含内容快照）

    [调整 2026-11-05] 待审核的制度不可修改（来源人确认后才可更新）；
    制度来源人同样必填；驳回后修改视为重新提交，来源人变更也需重新确认。
    """
    reg = db.query(Regulation).filter(Regulation.id == regulation_id).first()
    if not reg:
        raise HTTPException(404, "制度不存在")
    if _status_of(reg) == REVIEW_PENDING:
        raise HTTPException(400, "该制度待来源人审核确认，审核通过后才可修改")

    editor = current_user.name or current_user.employee_id

    # [新增 2026-11-05] 修改同样必须指定制度来源人
    source = _resolve_source(db, data.source_user_id)
    source_changed = (reg.source_user_id or "") != source.employee_id

    # [新增 2026-11-05] 正文二选一：按本次提交值（未提交则按现有值）校验
    if data.file_ids is not None or data.content is not None:
        _assert_content_or_pdf(
            db,
            data.file_ids if data.file_ids is not None else [row.file_id for row in reg.files],
            data.content if data.content is not None else reg.content,
        )

    # 记录修改摘要
    changes = []
    if data.name is not None and data.name != reg.name:
        changes.append(f"制度名称: {reg.name} → {data.name}")
    if data.content is not None and data.content != reg.content:
        changes.append("制度内容已更新")
    if data.category_id is not None and data.category_id != reg.category_id:
        changes.append("所属类别已变更")
    # [新增 2026-11-04] 关联文件变更也计入修改摘要，便于历史版本追溯
    if data.file_ids is not None:
        old_ids = {row.file_id for row in reg.files}
        if old_ids != {int(item) for item in data.file_ids if item}:
            changes.append("关联制度文件已变更")
    # [新增 2026-11-05] 制度来源人变更同样留痕
    if source_changed:
        changes.append(f"制度来源: {reg.source_name or '未指定'} → {source.name}")

    if data.category_id is not None and not data.category_name:
        cat = db.query(RegulationCategory).filter(RegulationCategory.id == data.category_id).first()
        if cat:
            data.category_name = cat.name

    # 更新字段
    if data.name is not None:
        reg.name = data.name
    if data.category_id is not None:
        reg.category_id = data.category_id
    if data.category_name is not None:
        reg.category_name = data.category_name
    if data.content is not None:
        reg.content = data.content
    reg.updated_by = editor

    # [新增 2026-11-05] 制度来源人更新；驳回后修改或来源人变更需重新审核
    reg.source_user_id = source.employee_id
    reg.source_name = source.name
    need_review = _status_of(reg) == REVIEW_REJECTED or source_changed
    if need_review:
        reg.review_status = REVIEW_PENDING
        reg.reviewed_by = None
        reg.reviewed_at = None
        reg.review_comment = None

    # [新增] 自动生成递增版本号
    cat = db.query(RegulationCategory).filter(RegulationCategory.id == reg.category_id).first()
    cat_code = (cat.code if cat and cat.code else "XXX")
    new_version = _gen_version(reg, cat_code)
    reg.version = new_version

    # [新增 2026-11-04] 关联制度设计文件（不传则不改动）
    if data.file_ids is not None:
        _sync_regulation_files(db, reg, data.file_ids, current_user.employee_id)

    # [改进] 每次修改创建版本历史记录（含版本号+内容快照）
    db.add(_record_history(reg, new_version, reg.content or '', editor,
                           change_summary="；".join(changes) if changes else ""))

    db.commit()
    db.refresh(reg)

    # [修复 2026-09-01] 制度编辑留痕（原先完全缺失）
    if changes:
        try:
            client_ip = get_client_ip(request)
            changes_str = "；".join(changes)
            record_audit(db, "regulation_update", current_user.employee_id,
                         detail=f"name={reg.name} version={new_version} changes={changes_str}",
                         target=str(regulation_id), ip_address=client_ip)
            db.commit()
        except Exception:
            db.rollback()
        # [新增 2026-09-15] 补发站内信（事件：regulation.changed；仅在字段确有变化时发送）
        _notify_regulation_change(
            db, current_user, f"制度「{reg.name}」",
            "修改了制度「{}」（版本 {}）：{}".format(reg.name, new_version, "；".join(changes)),
        )
    # [新增 2026-11-05] 需重新审核时提醒制度来源人
    if need_review:
        _notify_review_event(
            db, reg, "regulation.review_required",
            title=f"制度待审核：{reg.name}",
            content=f"{editor} 修改了制度「{reg.name}」（版本 {new_version}），待您确认后才会发布。",
            context={"操作人": editor, "制度名称": reg.name, "版本": new_version},
            recipients=[source.employee_id],
        )
    return reg


@router.post("/{regulation_id}/review")
def review_regulation(
    regulation_id: int,
    data: RegulationReviewIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 制度来源人审核确认（通过 = 发布并解锁修改；驳回 = 退回修改）。

    仅制度来源人本人可审核；超级管理员兜底（来源人离职/停用时不至于卡死）。
    """
    reg = db.query(Regulation).filter(Regulation.id == regulation_id).first()
    if not reg:
        raise HTTPException(404, "制度不存在")
    if _status_of(reg) != REVIEW_PENDING:
        raise HTTPException(400, "该制度不在待审核状态，请刷新后重试")
    if not _is_super_admin(current_user) and reg.source_user_id != current_user.employee_id:
        raise HTTPException(403, "仅制度来源人可审核该制度")

    reviewer = current_user.name or current_user.employee_id
    comment = (data.comment or "").strip()
    if data.decision == "reject" and not comment:
        raise HTTPException(400, "请填写驳回原因")

    reg.review_status = REVIEW_APPROVED if data.decision == "approve" else REVIEW_REJECTED
    reg.reviewed_by = reviewer
    reg.reviewed_at = utc_now()
    reg.review_comment = comment or None
    db.commit()
    db.refresh(reg)

    # 审核留痕
    try:
        client_ip = get_client_ip(request)
        record_audit(
            db, "regulation_review", current_user.employee_id,
            detail=f"name={reg.name} decision={data.decision} comment={comment}",
            target=str(regulation_id), ip_address=client_ip,
        )
        db.commit()
    except Exception:
        db.rollback()

    # [新增 2026-11-05] 审核结果通知创建人
    result_label = REVIEW_STATUS_LABELS.get(reg.review_status, reg.review_status)
    _notify_review_event(
        db, reg, "regulation.reviewed",
        title=f"制度审核结果：{reg.name}",
        content=f"制度「{reg.name}」的审核结果为「{result_label}」"
                + (f"，原因：{comment}" if comment else "") + "。",
        context={"制度名称": reg.name, "审核结果": result_label, "驳回原因": comment or "无"},
        recipients=[reg.creator_id or ""],
    )
    logger.info(
        "[制度审核] regulation_id=%s decision=%s reviewer=%s",
        regulation_id, data.decision, current_user.employee_id,
    )
    return {"message": "审核通过，制度已发布" if data.decision == "approve" else "已驳回，创建人可修改后重新提交",
            "review_status": reg.review_status}


@router.get("/{regulation_id}/history", response_model=list[RegulationHistoryOut])
def get_regulation_history(
    regulation_id: int,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增] 获取制度历史版本列表（按时间倒序，不含完整内容）"""
    _get_readable_regulation_or_404(db, regulation_id, current_user)
    return db.query(RegulationHistory).filter(
        RegulationHistory.regulation_id == regulation_id,
    ).order_by(RegulationHistory.edited_at.desc()).all()


@router.get("/{regulation_id}/history/{history_id}", response_model=RegulationHistoryDetailOut)
def get_regulation_history_detail(
    regulation_id: int,
    history_id: int,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增] 获取历史版本详情（含该版本的完整制度内容快照）"""
    _get_readable_regulation_or_404(db, regulation_id, current_user)
    h = db.query(RegulationHistory).filter(
        RegulationHistory.id == history_id,
        RegulationHistory.regulation_id == regulation_id,
    ).first()
    if not h:
        raise HTTPException(404, "历史版本不存在")
    return h


@router.get("/{regulation_id}/files/{file_id}/preview")
def preview_regulation_file(
    regulation_id: int,
    file_id: int,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 制度关联文件在线预览（PDF/图片内联返回）。

    只要求「查看制度」权限：上墙制度页的用户不一定有文件库权限；
    但必须先确认该制度对当前账号可见、且文件确实关联在本制度下，
    避免借未发布制度或其它制度的文件 ID 越权读取。
    """
    _get_readable_regulation_or_404(db, regulation_id, current_user)
    record = _linked_file_or_404(db, regulation_id, file_id)
    ext = (record.file_ext or "").lower()
    if ext not in _PREVIEW_MEDIA_TYPES:
        raise HTTPException(400, "该文件类型不支持在线预览，请下载后查看")
    absolute_path = os.path.join(UPLOAD_ROOT, record.stored_path or "")
    if not os.path.isfile(absolute_path):
        raise HTTPException(404, "文件已丢失，请联系管理员")
    return FileResponse(
        absolute_path,
        media_type=_PREVIEW_MEDIA_TYPES[ext],
        headers={"Content-Disposition": "inline"},
    )


@router.get("/{regulation_id}/files/{file_id}/cover")
def regulation_file_cover(
    regulation_id: int,
    file_id: int,
    current_user: User = Depends(require_permission(PERM_REGULATION_VIEW)),
    db: Session = Depends(get_db),
):
    """[新增 2026-11-05] 制度 PDF 首页截图（JPEG），详情页直接铺开显示。"""
    _get_readable_regulation_or_404(db, regulation_id, current_user)
    record = _linked_file_or_404(db, regulation_id, file_id)
    if (record.file_ext or "").lower() != ".pdf":
        raise HTTPException(400, "仅 PDF 文件提供首页截图")
    absolute_path = os.path.join(UPLOAD_ROOT, record.stored_path or "")
    image = render_pdf_first_page_jpeg(absolute_path)
    if not image:
        raise HTTPException(404, "PDF 首页截图生成失败，请使用在线预览")
    return Response(
        content=image,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=600"},
    )


@router.delete("/{regulation_id}")
def delete_regulation(
    regulation_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_REGULATION_DELETE)),
    db: Session = Depends(get_db),
):
    """删除制度（需删除制度权限）"""
    reg = db.query(Regulation).filter(Regulation.id == regulation_id).first()
    if not reg:
        raise HTTPException(404, "制度不存在")
    reg_name = reg.name
    db.delete(reg)
    db.commit()
    # [改进/A2] 制度删除留痕
    try:
        client_ip = get_client_ip(request)
        record_audit(db, "regulation_delete", current_user.employee_id,
                     detail=f"name={reg_name}", target=str(regulation_id), ip_address=client_ip)
        db.commit()
    except Exception:
        db.rollback()
    # [新增 2026-09-15] 补发站内信（事件：regulation.changed）
    _notify_regulation_change(db, current_user, f"制度「{reg_name}」", f"删除了制度「{reg_name}」")
    return {"message": "删除成功"}
