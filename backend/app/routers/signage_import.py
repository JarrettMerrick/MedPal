# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-23] 标识采集包导入路由

接口清单：
  GET  /api/signage-import/dict                导出采集字典（摆渡给外网 H5）
  POST /api/signage-import/preview             上传 zip → 预检摘要（不落库）
  POST /api/signage-import/commit              凭预览 token 提交 → 后台任务
  GET  /api/signage-import/tasks/{id}          查询进度与结果
  GET  /api/signage-import/tasks/{id}/report   下载逐条结果报告
  GET  /api/signage-import/batches             导入批次列表

权限：统一使用「数据导入」权限点 data.import（采集员无内网账号，仅管理员操作）。
"""

import json
import logging

from fastapi import (
    APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Request, UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import PERM_DATA_IMPORT, require_any_permission
from app.models.user import User
from app.services import signage_import_service as svc
from app.services.audit_service import record_audit
from app.utils import get_client_ip

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/signage-import", tags=["标识采集导入"])

XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class CommitRequest(BaseModel):
    preview_token: str
    # skip（默认，重复记录跳过） / update（预留）
    on_conflict: str = "skip"
    # [P3] 字典版本不一致时，管理员需显式勾选强制导入
    force_dict: bool = False


@router.get("/dict")
def download_dict(
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    """导出采集字典（院区/楼栋/楼层/区域 + 标识分类），带版本号。

    外网 H5 无法访问内网，字典需由管理员下载后经 U 盘或二维码带到采集端。
    """
    payload = svc.build_dictionary(db)
    content = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    filename = f"capture_dict_{payload['dict_version']}.json"
    return Response(
        content=content,
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/preview")
async def preview_package(
    file: UploadFile = File(...),
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    """上传采集包并返回预检摘要（不写业务表，zip 暂存 2 小时供 commit 复用）。"""
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="仅支持 .zip 格式的采集包")
    contents = await file.read()
    try:
        return svc.preview_package(db, contents, file.filename, current_user.employee_id)
    except svc.PackageError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        logger.error("[标识导入] 预检异常", exc_info=True)
        raise HTTPException(status_code=500, detail="采集包解析失败，请查看系统日志")


@router.post("/commit", status_code=202)
def commit_package(
    payload: CommitRequest,
    background_tasks: BackgroundTasks,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    """凭预览 token 创建导入批次，入库由后台线程执行，前端轮询进度。"""
    if payload.on_conflict not in ("skip", "update"):
        raise HTTPException(status_code=400, detail="冲突策略仅支持 skip / update")
    try:
        result = svc.commit_package(
            db, payload.preview_token, current_user.employee_id, payload.on_conflict,
            force_dict=payload.force_dict,
        )
    except svc.PackageError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # 交给线程池执行：导入含图片解码与落盘（CPU + IO），不能在事件循环里跑
    background_tasks.add_task(
        run_in_threadpool,
        svc.run_import_task,
        result["batch_id"], payload.preview_token, payload.on_conflict,
    )

    try:
        record_audit(
            db, "signage_import_package", current_user.employee_id,
            detail=f"batch={result['batch_id']}, total={result.get('total')}, conflict={payload.on_conflict}",
            target=str(result["batch_id"]), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略，不影响主流程）", exc_info=True)

    return result


@router.get("/progress")
def collection_progress(
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    """[P3] 采集进度：按楼栋 + 楼层返回已录入数量与最近录入时间。"""
    items = svc.progress_by_floor(db)
    return {"total": sum(item["count"] for item in items), "items": items}


@router.get("/tasks/{batch_id}")
def task_status(
    batch_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    batch = svc.get_batch(db, batch_id)
    if not batch:
        raise HTTPException(status_code=404, detail="导入批次不存在")
    return {
        "id": batch.id,
        "package_name": batch.package_name,
        "status": batch.status,
        "progress": batch.progress or 0,
        "total": batch.total or 0,
        "created": batch.created or 0,
        "updated": batch.updated or 0,
        "skipped": batch.skipped or 0,
        "failed": batch.failed or 0,
        "error_detail": batch.error_detail,
        "created_at": batch.created_at.isoformat() if batch.created_at else None,
        "finished_at": batch.finished_at.isoformat() if batch.finished_at else None,
        "has_report": bool(svc.report_path_of(batch)),
    }


@router.get("/tasks/{batch_id}/report")
def download_report(
    batch_id: int,
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    batch = svc.get_batch(db, batch_id)
    if not batch:
        raise HTTPException(status_code=404, detail="导入批次不存在")
    path = svc.report_path_of(batch)
    if not path:
        raise HTTPException(status_code=404, detail="结果报告尚未生成或已过期")
    return FileResponse(
        path,
        filename=f"标识导入结果_{batch.id}.xlsx",
        media_type=XLSX_MEDIA,
    )


@router.get("/batches")
def list_batches(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(require_any_permission(PERM_DATA_IMPORT)),
    db: Session = Depends(get_db),
):
    items, total = svc.list_batches(db, page, page_size)
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [
            {
                "id": b.id,
                "package_name": b.package_name,
                "status": b.status,
                "progress": b.progress or 0,
                "total": b.total or 0,
                "created": b.created or 0,
                "updated": b.updated or 0,
                "skipped": b.skipped or 0,
                "failed": b.failed or 0,
                "operator": b.operator,
                "created_at": b.created_at.isoformat() if b.created_at else None,
                "finished_at": b.finished_at.isoformat() if b.finished_at else None,
            }
            for b in items
        ],
    }
