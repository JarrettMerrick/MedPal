# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-30] 外网协作站同步接口

  POST /api/portal-sync/baselines                 生成 baseline
  GET  /api/portal-sync/baselines                 基线历史
  GET  /api/portal-sync/baselines/{id}/download   下载 baseline
  POST /api/portal-sync/preview                   上传 uplink → 预检
  POST /api/portal-sync/commit                    提交导入
  GET  /api/portal-sync/tasks/{id}                进度
  GET  /api/portal-sync/tasks/{id}/items          逐条结果
  GET  /api/portal-sync/tasks/{id}/report         结果报告 xlsx
  GET  /api/portal-sync/batches                   批次列表
  GET  /api/portal-sync/reviews                   异常待确认
  POST /api/portal-sync/reviews/{id}/promote      提升为正式巡检
  POST /api/portal-sync/reviews/{id}/ignore       忽略
  CRUD /api/portal-sync/users                     外网账号映射

权限：基线导出 data.export；回传导入/映射/异常处理 data.import。
"""

import logging
import os
import uuid

from fastapi import (
    APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Request, UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.config import DATA_ROOT
from app.database import get_db
from app.dependencies import (
    PERM_DATA_EXPORT, PERM_DATA_IMPORT, PERM_SIGNAGE_INSPECTION, ROLE_SUPER_ADMIN,
    get_current_user, has_permission, require_any_permission,
)
from app.models.portal_sync import (
    PortalBaseline, PortalExternalUser, PortalImportBatch, PortalImportItem, PortalInspectionReview,
)
from app.models.signage import Signage, SignageInspection
from app.models.user import User
from app.services import portal_baseline_service as baseline_svc
from app.services import portal_import_service as import_svc
# [新增 2026-11-02] 内外网角色映射契约：公网协作角色白名单
from app.services.portal_role_mapping import resolve_portal_roles, validate_portal_roles
from app.services.audit_service import record_audit
from app.utils import beijing_today, get_client_ip, to_beijing_date, utc_now

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/portal-sync", tags=["外网同步"])

XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
UPLOAD_ROOT = os.path.join(import_svc.IMPORT_ROOT, "uploads")


class CommitIn(BaseModel):
    preview_token: str
    time_mode: str = "import"
    owner_mode: str = "submitter"
    default_owner: str | None = None
    force_dict: bool = False
    force_baseline: bool = False


class ReviewPromoteIn(BaseModel):
    signage_code: str | None = None
    result: str | None = None


class PortalUserIn(BaseModel):
    # [调整 2026-11-02] 工号即账号：正式员工的 username 由 employee_id 派生，可留空
    username: str = Field("", max_length=64)
    employee_id: str | None = Field(None, max_length=64)
    display_name: str | None = Field(None, max_length=100)
    department: str | None = Field(None, max_length=100)
    # [新增 2026-11-02] 公网协作角色（designer / inspector / admin），留空表示交由内网角色映射
    roles: str = Field("designer", max_length=100)
    scope_json: str | None = None
    is_active: bool = True

    @field_validator("roles")
    @classmethod
    def _validate_roles(cls, value: str) -> str:
        """校验并归一化公网协作角色：白名单校验 + 去重 + 逗号分隔。"""
        try:
            roles = validate_portal_roles(value)
        except ValueError as exc:
            raise ValueError(str(exc))
        return ",".join(roles)


# ══════════════════════════════════════════════════════════════════════════
# 基线
# ══════════════════════════════════════════════════════════════════════════

@router.post("/baselines")
def create_baseline(
    payload: dict,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_EXPORT)),
    db: Session = Depends(get_db),
):
    try:
        record = baseline_svc.build_baseline(db, payload or {}, current_user)
    except baseline_svc.BaselineError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        logger.error("[外网基线] 生成失败", exc_info=True)
        raise HTTPException(status_code=500, detail="基线生成失败，请查看系统日志")
    try:
        record_audit(
            db, "portal_baseline_export", current_user.employee_id,
            detail=f"{record.baseline_version}: task={record.task_count}, target={record.target_count}",
            target=str(record.id), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return _baseline_dict(record)


def _baseline_dict(row: PortalBaseline) -> dict:
    return {
        "id": row.id,
        "baseline_version": row.baseline_version,
        "package_name": row.package_name,
        "package_bytes": row.package_bytes or 0,
        "dict_version": row.dict_version,
        "generated_at": row.generated_at.isoformat() if row.generated_at else None,
        "expires_at": row.expires_at.isoformat() if row.expires_at else None,
        "operator": row.operator,
        "task_count": row.task_count or 0,
        "target_count": row.target_count or 0,
        "user_count": row.user_count or 0,
        "attachment_count": row.attachment_count or 0,
        "status": row.status,
    }


@router.get("/baselines")
def list_baselines(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_any_permission(PERM_DATA_EXPORT, PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    query = db.query(PortalBaseline).order_by(PortalBaseline.id.desc())
    total = query.count()
    rows = query.offset((page - 1) * page_size).limit(page_size).all()
    return {"total": total, "items": [_baseline_dict(row) for row in rows]}


@router.get("/baselines/{baseline_id}/download")
def download_baseline(
    baseline_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_EXPORT)),
    db: Session = Depends(get_db),
):
    row = db.query(PortalBaseline).filter(PortalBaseline.id == baseline_id).first()
    if not row or not row.file_path or not os.path.isfile(row.file_path):
        raise HTTPException(status_code=404, detail="基线包不存在或文件已清理")
    return FileResponse(
        row.file_path, media_type="application/zip",
        filename=row.package_name or os.path.basename(row.file_path),
    )


@router.delete("/baselines/{baseline_id}")
def delete_baseline(
    baseline_id: int,
    request: Request = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """删除基线历史（仅超级管理员）。

    版本号由持久化计数器分配（portal_baseline_seq），删除任意记录后下一次仍继续递增，
    因此最新基线也可以删除；仅清理历史记录与包文件，已导入外网的数据不受影响。
    """
    if not current_user.has_role(ROLE_SUPER_ADMIN):
        raise HTTPException(status_code=403, detail="仅超级管理员可以删除基线历史")
    row = db.query(PortalBaseline).filter(PortalBaseline.id == baseline_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="基线记录不存在")
    path = row.file_path
    version = row.baseline_version
    db.delete(row)
    db.commit()
    if path and os.path.isfile(path):
        try:
            os.remove(path)
        except OSError:
            logger.warning("[外网基线] 基线文件清理失败 version=%s", version, exc_info=True)
    try:
        record_audit(
            db, "portal_baseline_delete", current_user.employee_id,
            detail=f"删除基线 {version}", target=str(baseline_id),
            ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return {"message": "基线历史已删除", "id": baseline_id, "baseline_version": version}


# ══════════════════════════════════════════════════════════════════════════
# 回传包
# ══════════════════════════════════════════════════════════════════════════

@router.post("/preview")
async def preview_package(
    file: UploadFile = File(...),
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="仅支持 .zip 格式的回传包")
    os.makedirs(UPLOAD_ROOT, exist_ok=True)
    temp_path = os.path.join(UPLOAD_ROOT, f"{uuid.uuid4().hex}.zip")
    size = 0
    try:
        with open(temp_path, "wb") as handle:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > 100 * 1024 * 1024:
                    raise HTTPException(status_code=413, detail="包超过 100MB，请拆分后再上传")
                handle.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail="文件为空")
        return import_svc.preview_package(db, temp_path, file.filename, current_user.employee_id)
    except import_svc.PortalImportError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except HTTPException:
        raise
    except Exception:
        logger.error("[外网导入] 预检异常", exc_info=True)
        raise HTTPException(status_code=500, detail="回传包解析失败，请查看系统日志")
    finally:
        if os.path.isfile(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


@router.post("/commit", status_code=202)
def commit_package(
    payload: CommitIn,
    background_tasks: BackgroundTasks,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    try:
        result = import_svc.commit_package(
            db, payload.preview_token, current_user.employee_id,
            {
                "time_mode": payload.time_mode,
                "owner_mode": payload.owner_mode,
                "default_owner": payload.default_owner,
                "force_dict": payload.force_dict,
                "force_baseline": payload.force_baseline,
            },
        )
    except import_svc.PortalImportError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    background_tasks.add_task(
        run_in_threadpool,
        import_svc.run_import_task,
        result["batch_id"], payload.preview_token,
        {
            "time_mode": payload.time_mode,
            "owner_mode": payload.owner_mode,
            "default_owner": payload.default_owner,
        },
    )
    try:
        record_audit(
            db, "portal_import_package", current_user.employee_id,
            detail=f"batch={result['batch_id']}, total={result.get('total')}",
            target=str(result["batch_id"]), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return result


def _batch_dict(row: PortalImportBatch) -> dict:
    return {
        "id": row.id,
        "package_name": row.package_name,
        "package_type": row.package_type,
        "package_bytes": row.package_bytes or 0,
        "status": row.status,
        "progress": row.progress or 0,
        "attempt": row.attempt or 1,
        "baseline_version": row.baseline_version,
        "dict_version": row.dict_version,
        "total_tasks": row.total_tasks or 0,
        "created_tasks": row.created_tasks or 0,
        "skipped_tasks": row.skipped_tasks or 0,
        "failed_tasks": row.failed_tasks or 0,
        "total_files": row.total_files or 0,
        "created_files": row.created_files or 0,
        "failed_files": row.failed_files or 0,
        "total_inspections": row.total_inspections or 0,
        "created_inspections": row.created_inspections or 0,
        "skipped_inspections": row.skipped_inspections or 0,
        "failed_inspections": row.failed_inspections or 0,
        "review_inspections": row.review_inspections or 0,
        "operator": row.operator,
        "error_detail": row.error_detail,
        "has_report": bool(row.report_path and os.path.isfile(row.report_path)),
        "has_receipt": bool(row.receipt_path and os.path.isfile(row.receipt_path)),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "finished_at": row.finished_at.isoformat() if row.finished_at else None,
    }


@router.get("/tasks/{batch_id}")
def task_status(
    batch_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = import_svc.get_batch(db, batch_id)
    if not row:
        raise HTTPException(status_code=404, detail="导入批次不存在")
    return _batch_dict(row)


@router.get("/tasks/{batch_id}/items")
def task_items(
    batch_id: int,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    query = db.query(PortalImportItem).filter(PortalImportItem.batch_id == batch_id)
    total = query.count()
    rows = query.order_by(PortalImportItem.id).offset((page - 1) * page_size).limit(page_size).all()
    return {
        "total": total,
        "items": [
            {
                "id": row.id, "module": row.module, "external_ref": row.external_ref,
                "business_key": row.business_key, "action": row.action, "reason": row.reason,
            }
            for row in rows
        ],
    }


@router.get("/tasks/{batch_id}/report")
def download_report(
    batch_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = import_svc.get_batch(db, batch_id)
    if not row:
        raise HTTPException(status_code=404, detail="导入批次不存在")
    path = row.report_path
    if not path or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="结果报告尚未生成或已过期")
    return FileResponse(path, media_type=XLSX_MEDIA, filename=f"外网导入结果_{batch_id}.xlsx")


@router.get("/tasks/{batch_id}/receipt")
def download_receipt(
    batch_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = import_svc.get_batch(db, batch_id)
    if not row:
        raise HTTPException(status_code=404, detail="导入批次不存在")
    path = row.receipt_path
    if not path or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="回执包尚未生成")
    return FileResponse(path, media_type="application/zip", filename=f"portal_receipt_{batch_id}.zip")


@router.get("/batches")
def list_batches(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    rows, total = import_svc.list_batches(db, page, page_size)
    return {"total": total, "items": [_batch_dict(row) for row in rows]}


# ══════════════════════════════════════════════════════════════════════════
# 异常待确认
# ══════════════════════════════════════════════════════════════════════════

def _review_dict(row: PortalInspectionReview) -> dict:
    return {
        "id": row.id,
        "batch_id": row.batch_id,
        "signage_code": row.signage_code,
        "result": row.result,
        "notes": row.notes,
        "photo": row.photo,
        "inspector": row.inspector,
        "inspected_at": row.inspected_at.isoformat() if row.inspected_at else None,
        "reason": row.reason,
        "status": row.status,
        "baseline_version": row.baseline_version,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/reviews")
def list_reviews(
    status: str = Query("pending"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    query = db.query(PortalInspectionReview)
    if status:
        query = query.filter(PortalInspectionReview.status == status)
    query = query.order_by(PortalInspectionReview.id.desc())
    total = query.count()
    rows = query.offset((page - 1) * page_size).limit(page_size).all()
    return {"total": total, "items": [_review_dict(row) for row in rows]}


@router.post("/reviews/{review_id}/promote")
def promote_review(
    review_id: int,
    payload: ReviewPromoteIn,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    if not has_permission(current_user, PERM_SIGNAGE_INSPECTION):
        raise HTTPException(status_code=403, detail="缺少标识巡检权限")
    row = db.query(PortalInspectionReview).filter(PortalInspectionReview.id == review_id).first()
    if not row or row.status != "pending":
        raise HTTPException(status_code=404, detail="待确认记录不存在或已处理")
    code = (payload.signage_code or row.signage_code or "").strip()
    result = (payload.result or row.result or "").strip()
    if result not in import_svc.ALLOWED_RESULTS:
        raise HTTPException(status_code=400, detail="巡检结果不合法")
    signage = db.query(Signage).filter(Signage.code == code).first()
    if not signage:
        raise HTTPException(status_code=400, detail="台账中仍不存在该标识编码")
    rec = SignageInspection(
        signage_id=signage.id,
        inspection_date=to_beijing_date(row.inspected_at) if row.inspected_at else beijing_today(),
        inspector=row.inspector,
        result=result,
        notes=row.notes,
        photo=row.photo,
        source="external",
        external_ref=row.external_ref or f"review-{row.id}",
        inspected_at=row.inspected_at,
        baseline_version=row.baseline_version,
        device_id=row.device_id,
    )
    db.add(rec)
    db.flush()
    if signage.status != "repair_in_progress":
        latest = (
            db.query(SignageInspection.inspected_at)
            .filter(
                SignageInspection.signage_id == signage.id,
                SignageInspection.inspected_at.isnot(None),
            )
            .order_by(SignageInspection.inspected_at.desc(), SignageInspection.id.desc())
            .first()
        )
        latest_at = latest[0] if latest else None
        if latest_at is None or (row.inspected_at and row.inspected_at >= latest_at):
            signage.status = result
            signage.updated_by = row.inspector
    row.status = "promoted"
    row.handled_by = current_user.employee_id
    row.handled_at = utc_now()
    db.commit()
    try:
        record_audit(
            db, "portal_review_promote", current_user.employee_id,
            detail=f"review={row.id}, code={code}, result={result}",
            target=str(review_id), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return {"message": "已提升为正式巡检", "inspection_id": rec.id}


@router.post("/reviews/{review_id}/ignore")
def ignore_review(
    review_id: int,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = db.query(PortalInspectionReview).filter(PortalInspectionReview.id == review_id).first()
    if not row or row.status != "pending":
        raise HTTPException(status_code=404, detail="待确认记录不存在或已处理")
    row.status = "ignored"
    row.handled_by = current_user.employee_id
    row.handled_at = utc_now()
    db.commit()
    try:
        record_audit(
            db, "portal_review_ignore", current_user.employee_id,
            detail=f"review={row.id}, code={row.signage_code}", target=str(review_id),
            ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return {"message": "已忽略"}


# ══════════════════════════════════════════════════════════════════════════
# 外网账号映射
# ══════════════════════════════════════════════════════════════════════════

def _user_dict(row: PortalExternalUser) -> dict:
    return {
        "id": row.id,
        "username": row.username,
        "employee_id": row.employee_id,
        "display_name": row.display_name,
        "department": row.department,
        "roles": row.roles,
        "scope_json": row.scope_json,
        "is_active": bool(row.is_active),
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/users")
def list_portal_users(
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    rows = db.query(PortalExternalUser).order_by(PortalExternalUser.id.desc()).all()
    # [新增 2026-11-02] 带出内网角色与建议公网角色，供管理员看清映射来源
    employee_ids = [row.employee_id for row in rows if row.employee_id]
    owners = {}
    if employee_ids:
        owners = {
            owner.employee_id: owner
            for owner in db.query(User).filter(User.employee_id.in_(employee_ids)).all()
        }
    items = []
    for row in rows:
        item = _user_dict(row)
        owner = owners.get(row.employee_id)
        internal_roles = list(owner.role_names) if owner else []
        item["internal_roles"] = internal_roles
        item["suggested_roles"] = resolve_portal_roles(internal_roles, row.roles)
        items.append(item)
    return {"items": items}


@router.post("/users")
def create_portal_user(
    payload: PortalUserIn,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    employee_id = (payload.employee_id or "").strip() or None
    if employee_id:
        # [调整 2026-11-02] 员工账号统一从「用户管理 → 外网账号」开通，避免两个入口
        raise HTTPException(
            status_code=400,
            detail="员工账号请在「用户管理 → 外网账号」开启；账号映射仅用于新增外协 guest_ 账号",
        )
    username = payload.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="外协账号不能为空")
    if not username.lower().startswith("guest_"):
        raise HTTPException(status_code=400, detail="外协账号必须以 guest_ 开头")
    if db.query(PortalExternalUser.id).filter(PortalExternalUser.username == username).first():
        raise HTTPException(status_code=400, detail="外网账号已存在")
    row = PortalExternalUser(
        username=username,
        employee_id=employee_id,
        display_name=(payload.display_name or "").strip() or None,
        department=(payload.department or "").strip() or None,
        roles=(payload.roles or "designer").strip(),
        scope_json=payload.scope_json,
        is_active=payload.is_active,
        created_by=current_user.employee_id,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    try:
        record_audit(
            db, "portal_user_mapping", current_user.employee_id,
            detail=f"新增 {row.username} → {row.employee_id or 'guest'}", target=str(row.id),
            ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return _user_dict(row)


@router.patch("/users/{user_id}")
def update_portal_user(
    user_id: int,
    payload: PortalUserIn,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = db.query(PortalExternalUser).filter(PortalExternalUser.id == user_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="映射不存在")
    if payload.employee_id is not None:
        employee_id = (payload.employee_id or "").strip() or None
        if employee_id:
            if not db.query(User).filter(User.employee_id == employee_id).first():
                raise HTTPException(status_code=400, detail="内网工号不存在")
            duplicated = (
                db.query(PortalExternalUser.id)
                .filter(
                    PortalExternalUser.employee_id == employee_id,
                    PortalExternalUser.id != user_id,
                )
                .first()
            )
            if duplicated:
                raise HTTPException(status_code=400, detail="该工号已存在账号映射")
            row.employee_id = employee_id
            row.username = employee_id
        else:
            row.employee_id = None

    if not row.employee_id:
        # 外协：仅当账号名确实要变更时才要求 guest_ 前缀，避免卡住历史映射的启停
        new_username = (payload.username or "").strip()
        if new_username and new_username != row.username:
            if not new_username.lower().startswith("guest_"):
                raise HTTPException(status_code=400, detail="外协账号必须以 guest_ 开头")
            if db.query(PortalExternalUser.id).filter(
                PortalExternalUser.username == new_username
            ).first():
                raise HTTPException(status_code=400, detail="外网账号已存在")
            row.username = new_username
    row.display_name = payload.display_name or row.display_name
    row.department = payload.department or row.department
    row.roles = payload.roles or row.roles
    row.scope_json = payload.scope_json if payload.scope_json is not None else row.scope_json
    row.is_active = payload.is_active
    row.updated_at = utc_now()
    db.commit()
    db.refresh(row)
    try:
        record_audit(
            db, "portal_user_mapping", current_user.employee_id,
            detail=f"更新 {row.username} → {row.employee_id or 'guest'}", target=str(row.id),
            ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return _user_dict(row)


@router.delete("/users/{user_id}")
def delete_portal_user(
    user_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    row = db.query(PortalExternalUser).filter(PortalExternalUser.id == user_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="映射不存在")
    # [调整 2026-11-02] 内网无法判断外网是否已建号，统一禁止删除：
    # 删除后该人不再出现在基线里，外网账号会残留且无法自动停用。
    raise HTTPException(
        status_code=400,
        detail="账号映射不支持删除，请使用「停用」；停用会在下次基线同步时停用外网账号",
    )
