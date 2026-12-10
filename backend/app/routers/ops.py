# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""自动运维路由（系统设置 → 自动运维）

四组能力：

一、作业概览与手动执行
    GET  /api/ops/auto-jobs              作业清单（执行计划、上次/下次执行、启用状态）
    POST /api/ops/auto-jobs/{id}/run     手动执行单个作业（补跑）
    GET  /api/ops/health                 运行健康快照（数据库/WAL/磁盘/备份/孤儿待办）

二、执行计划自定义（需求 6）
    GET  /api/ops/schedules              各作业当前计划（默认值 + 自定义值）
    PUT  /api/ops/schedules/{job_id}     保存计划（每天/每周/每月/每 N 小时 + 启停）
    POST /api/ops/schedules/{job_id}/reset  恢复默认计划

三、孤儿文件安全清理（需求 1–5；[调整 2026-10-21] 原「孤儿文件」，扫描范围扩展为全部文件类型）
    POST /api/ops/orphan-scan                        扫描（只读，生成待审阅批次）
    GET  /api/ops/orphan-batches                     批次列表
    GET  /api/ops/orphan-batches/{id}                批次详情（含各状态计数与目录汇总）
    GET  /api/ops/orphan-batches/{id}/items          明细分页（状态/类型/目录/关键字）
    GET  /api/ops/orphan-items/{id}/preview          预览文件内容（图片 / PDF / PPT / 视频，只读）
    GET  /api/ops/orphan-items/{id}/download         下载任意类型文件（支持 Range）
    GET  /api/ops/orphan-batches/{id}/export         导出清单 Excel（审阅用）
    POST /api/ops/orphan-batches/{id}/exclude        排除（可选永久忽略）
    POST /api/ops/orphan-batches/{id}/mark           标记待清理（开始 7 天延迟期）
    POST /api/ops/orphan-batches/{id}/unmark         撤销标记（零副作用）
    POST /api/ops/orphan-batches/{id}/execute        立即执行（移入回收站，二次确认）
    POST /api/ops/orphan-batches/{id}/restore        回滚（标记期撤销 / 回收站期恢复）
    GET  /api/ops/orphan-ignores                     永久忽略清单
    DELETE /api/ops/orphan-ignores/{id}              取消永久忽略

四、运维台账（需求 7）
    GET  /api/ops/history                一年内台账查询（来源/作业/结果/关键字/时间范围）

权限：统一 `system.backup`（「角色管理 → 系统设置 → 数据备份与自动运维」，默认仅超管）。
不新增权限点的理由：本页能力全部是备份与数据库维护的延伸，使用者是同一批人；
另起权限点只会让管理员多维护一个开关，却不会带来实质隔离。

安全说明：
- **数据库恢复不在此页**：恢复会覆盖生产库，仍放在「数据管理」，那里有更完整的确认流程。
- 孤儿文件的物理删除**没有任何手动入口** —— 只能由 `orphan_trash_purge` 作业在
  "人工确认 + 回收站到期"后执行，避免有人绕过整套流程一键删库外文件。
- 每个写操作都写审计日志（谁、何时、做了什么）与运维台账（保留一年）。
"""

import logging
import mimetypes
import os
from datetime import datetime, timedelta
from io import BytesIO

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from urllib.parse import quote

from app.database import get_db
from app.dependencies import (
    PERM_SYSTEM_BACKUP,
    get_current_user_optional,
    has_permission,
    require_permission,
)
from app.models.user import User
from app.services import ops_history_service, ops_registry, ops_schedule_service
from app.services import orphan_cleanup_service as orphan
from app.services.audit_service import record_audit
from app.services.task_queue import run_serial
from app.utils import get_client_ip

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ops", tags=["自动运维"])

# Excel MIME
_XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _audit(db: Session, request: Request | None, action: str, user: User, detail: str,
           target: str | None = None) -> None:
    """写审计日志；失败只回滚不阻断（业务已完成，审计写不进去不该让请求变 500）"""
    try:
        record_audit(
            db, action, user.employee_id, detail=detail, target=target,
            ip_address=get_client_ip(request) if request else None,
        )
        db.commit()
    except Exception as e:
        logger.warning("审计留痕写入失败（已回滚）: %s: %s", type(e).__name__, e, exc_info=True)
        db.rollback()


# ══════════════════════════════════════════════════════════════════
# 一、作业概览与手动执行
# ══════════════════════════════════════════════════════════════════

@router.get("/auto-jobs")
def list_auto_jobs(
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """自动运维作业清单（含执行计划、上次执行结果、启用状态）"""
    return ops_registry.build_overview(db)


@router.get("/health")
def get_health(
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
):
    """运行健康快照：只读取指标，不触发任何作业、不发通知"""
    return ops_registry.health_snapshot()


@router.post("/auto-jobs/{job_id}/run")
def run_auto_job(
    job_id: str,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """手动执行一个运维作业（与定时执行走同一入口）"""
    if ops_registry.get_job(job_id) is None:
        raise HTTPException(status_code=404, detail=f"未知的运维作业：{job_id}")

    result = ops_registry.run_job(job_id, operator=current_user.employee_id)

    _audit(
        db, request, "ops_manual_run", current_user,
        detail=(
            f"手动执行运维作业「{result['name']}」："
            f"{'成功' if result['success'] else '失败'}，"
            f"耗时 {result['duration_ms']}ms，结果：{result['message']}"
        ),
        target=job_id,
    )

    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    return result


# ══════════════════════════════════════════════════════════════════
# 二、执行计划自定义
# ══════════════════════════════════════════════════════════════════

class SchedulePayload(BaseModel):
    """执行计划载荷（时间按北京时间填写）"""
    mode: str = Field(..., description="daily / weekly / monthly / interval")
    enabled: bool = True
    time: str | None = Field(None, description="HH:mm，daily/weekly/monthly 必填")
    weekday: int | None = Field(None, ge=1, le=7, description="1=周一 … 7=周日")
    day: int | None = Field(None, ge=1, le=28, description="每月第几天")
    hours: int | None = Field(None, ge=1, le=168, description="间隔小时数")


@router.get("/schedules")
def list_schedules(
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """各作业的执行计划（默认值 + 自定义值 + 是否被改过）"""
    overrides = ops_schedule_service.load_overrides(db)
    # [新增 2026-11-05] 升级时固化的默认计划不算「管理员自定义」
    snapshot_ids = ops_schedule_service.snapshot_job_ids(db)
    items = []
    for job in ops_registry.iter_jobs():
        effective = ops_schedule_service.get_effective(db, job, overrides)
        default = dict(job.get("default_schedule") or {})
        default.setdefault("enabled", True)
        items.append({
            "id": job["id"],
            "name": job["name"],
            "category": job["category"],
            "category_label": ops_registry.CATEGORY_LABELS.get(job["category"], job["category"]),
            "description": job["description"],
            "allow_disable": bool(job.get("allow_disable", True)),
            "schedule": effective,
            "schedule_text": ops_schedule_service.describe(effective),
            "default_schedule": default,
            "default_schedule_text": ops_schedule_service.describe(default),
            "is_customized": job["id"] in overrides and job["id"] not in snapshot_ids,
        })
    return {
        "jobs": items,
        "timezone_note": "所有时间均为北京时间；调度器时区固定 +08:00，无需换算",
    }


@router.put("/schedules/{job_id}")
def save_schedule(
    job_id: str,
    payload: SchedulePayload,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """保存执行计划并**即时生效**（无需重启服务）"""
    job = ops_registry.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"未知的运维作业：{job_id}")

    try:
        saved = ops_schedule_service.save(db, job, payload.model_dump(), current_user.employee_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    applied = ops_schedule_service.apply_to_scheduler(job, saved)
    _audit(
        db, request, "ops_schedule_update", current_user,
        detail=f"修改运维作业「{job['name']}」执行计划为：{ops_schedule_service.describe(saved)}"
               f"（{applied['reason']}）",
        target=job_id,
    )
    return {
        "job_id": job_id,
        "schedule": saved,
        "schedule_text": ops_schedule_service.describe(saved),
        "applied": applied["applied"],
        "apply_message": applied["reason"],
    }


@router.post("/schedules/{job_id}/reset")
def reset_schedule(
    job_id: str,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """恢复默认执行计划（删除自定义配置）"""
    job = ops_registry.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"未知的运维作业：{job_id}")

    default = ops_schedule_service.reset(db, job, current_user.employee_id)
    applied = ops_schedule_service.apply_to_scheduler(job, default)
    _audit(
        db, request, "ops_schedule_reset", current_user,
        detail=f"恢复运维作业「{job['name']}」默认执行计划：{ops_schedule_service.describe(default)}",
        target=job_id,
    )
    return {
        "job_id": job_id,
        "schedule": default,
        "schedule_text": ops_schedule_service.describe(default),
        "applied": applied["applied"],
        "apply_message": applied["reason"],
    }


# ══════════════════════════════════════════════════════════════════
# 三、孤儿文件安全清理
# ══════════════════════════════════════════════════════════════════

class IdsPayload(BaseModel):
    item_ids: list[int] | None = Field(None, description="留空表示全部")


class ExcludePayload(IdsPayload):
    permanent: bool = Field(False, description="是否加入永久忽略清单（后续扫描不再列出）")
    reason: str | None = None


class MarkPayload(IdsPayload):
    include_suspicious: bool = Field(
        False, description="是否包含被标记为可疑的目录（默认不含，需人工确认）",
    )


def _get_batch_or_404(db: Session, batch_id: int):
    batch = orphan.get_batch(db, batch_id)
    if batch is None:
        raise HTTPException(status_code=404, detail="批次不存在")
    return batch


@router.post("/orphan-scan")
def orphan_scan(
    request: Request,
    include_ignored: bool = Query(False, description="是否包含永久忽略清单中的路径"),
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """扫描孤儿文件（只读：不删除、不移动任何文件），生成待审阅批次"""
    batch = run_serial(lambda: orphan.scan(
        db, current_user.employee_id, source="manual", include_ignored=include_ignored,
    ))
    _audit(
        db, request, "orphan_scan", current_user,
        detail=f"扫描孤儿文件：批次 {batch.batch_no}，命中 {batch.total_count} 个候选",
        target=batch.batch_no,
    )
    return orphan.batch_to_dict(db, batch)


@router.get("/orphan-batches")
def orphan_batches(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    status: str | None = Query(None),
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """清理批次列表"""
    rows, total = orphan.list_batches(db, page=page, page_size=page_size, status=status)
    return {"items": [orphan.batch_to_dict(db, r) for r in rows], "total": total}


@router.get("/orphan-batches/{batch_id}")
def orphan_batch_detail(
    batch_id: int,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """批次详情：基础信息 + 各状态计数 + 目录汇总"""
    batch = _get_batch_or_404(db, batch_id)
    data = orphan.batch_to_dict(db, batch)
    data["groups"] = orphan.group_summary(db, batch.id)
    return data


@router.get("/orphan-batches/{batch_id}/items")
def orphan_batch_items(
    batch_id: int,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    status: str | None = Query(None),
    kind: str | None = Query(None),
    group_dir: str | None = Query(None),
    keyword: str | None = Query(None),
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """批次明细（分页 + 筛选）"""
    batch = _get_batch_or_404(db, batch_id)
    rows, total = orphan.list_items(
        db, batch.id, page=page, page_size=page_size, status=status,
        kind=kind, group_dir=group_dir, keyword=keyword,
    )
    return {"items": [orphan.item_to_dict(r) for r in rows], "total": total}


def _require_ops_viewer(db: Session, current_user: User | None, ftoken: str | None) -> User:
    """预览 / 下载的鉴权入口。

    支持两种凭据：Header 登录态，或 `?ftoken=` 短期文件令牌
    （`<img>` / `<video>` / `<iframe>` / 新窗口无法附加 Authorization 头）。
    """
    if not current_user:
        if ftoken:
            # [安全 2026-12-09] 统一走 resolve_user_from_file_token：除 is_active 外
            # 还校验 must_change_password 与「改密前签发的令牌立即失效」
            from app.services.auth_service import resolve_user_from_file_token
            candidate, _deny_reason = resolve_user_from_file_token(db, ftoken)
            if candidate is not None:
                current_user = candidate
        if not current_user:
            raise HTTPException(status_code=401, detail="未登录")

    if not has_permission(current_user, PERM_SYSTEM_BACKUP):
        raise HTTPException(status_code=403, detail="没有查看孤儿文件的权限")
    return current_user


@router.get("/orphan-items/{item_id}/preview")
def orphan_item_preview(
    item_id: int,
    ftoken: str | None = None,
    current_user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    """预览孤儿文件内容（审阅辅助：人工确认"是不是正常业务文件"）。

    [调整 2026-10-21] 由「只预览图片」扩展为按类型预览：
      - 图片 / PDF / 视频：浏览器原生内联渲染（FileResponse 支持 Range，
        视频可边下边播、拖动进度）；
      - PPT / PPTX：服务端渲染首页为 JPEG（浏览器无法直接预览演示文稿）；
      - 其他类型（压缩包 / 设计源文件等）：返回 415，提示改用下载。

    其余约束不变：
      - **只读**：仅读取并返回文件流，不改变状态、不移动文件；
      - **按状态定位文件**：待审阅/已排除/已标记的在 uploads 原位置，
        回收站中的从 data/trash/orphan/<批次号> 读取，已彻底删除的 404；
      - 权限与整个孤儿文件页一致（system.backup）。
    """
    _require_ops_viewer(db, current_user, ftoken)

    item = orphan.get_item(db, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="文件记录不存在")

    path, reason = orphan.resolve_item_file(db, item)
    if path is None:
        raise HTTPException(status_code=404, detail=reason)

    file_type = orphan.file_type_of(item.rel_path)
    if file_type == "other":
        raise HTTPException(status_code=415, detail="该文件类型不支持在线预览，请下载后查看")

    if file_type == "ppt":
        # 复用宣传物料的 PPT 首页渲染链路（LibreOffice → python-pptx → 内嵌图）
        from app.services.promo_material_service import render_office_preview

        image = render_office_preview(str(path))
        if image is None:
            raise HTTPException(
                status_code=415,
                detail="该 PPT 无法生成预览（旧版 .ppt 或文件损坏），请下载后查看",
            )
        buffer = BytesIO()
        image.convert("RGB").save(buffer, format="JPEG", quality=85)
        return Response(
            content=buffer.getvalue(), media_type="image/jpeg",
            headers={"Cache-Control": "private, max-age=60"},
        )

    if file_type == "pdf":
        return FileResponse(
            path, media_type="application/pdf",
            headers={"Content-Disposition": "inline"},
        )

    media_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return FileResponse(
        path, media_type=media_type, headers={"Content-Disposition": "inline"},
    )


@router.get("/orphan-items/{item_id}/download")
def orphan_item_download(
    item_id: int,
    ftoken: str | None = None,
    current_user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    """下载孤儿文件（**任何类型**均提供下载，用于人工核查或取回误判文件）。

    FileResponse 原生支持 Range，大文件（视频 / 压缩包）可断点续传；
    回收站中的文件同样可下载，已彻底删除的返回 404。
    """
    _require_ops_viewer(db, current_user, ftoken)

    item = orphan.get_item(db, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="文件记录不存在")

    path, reason = orphan.resolve_item_file(db, item)
    if path is None:
        raise HTTPException(status_code=404, detail=reason)

    filename = os.path.basename(item.rel_path or f"orphan-{item.id}")
    return FileResponse(path, media_type="application/octet-stream", filename=filename)


@router.get("/orphan-batches/{batch_id}/export")
def orphan_batch_export(
    batch_id: int,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """导出批次清单（Excel，审阅留档用；不分页，导出全部明细）"""
    from io import BytesIO

    from openpyxl import Workbook
    from openpyxl.styles import Font

    batch = _get_batch_or_404(db, batch_id)
    rows, _ = orphan.list_items(db, batch.id, page=1, page_size=100000)

    wb = Workbook()
    ws = wb.active
    ws.title = "孤儿文件清单"
    ws.append([f"批次 {batch.batch_no}　状态：{orphan.BATCH_STATUS_LABELS.get(batch.status, batch.status)}"
               f"　扫描时间：{batch.scanned_at.strftime('%Y-%m-%d %H:%M') if batch.scanned_at else ''}"
               f"　共 {len(rows)} 个文件"])
    ws.append([])
    headers = ["序号", "相对路径", "所属目录", "类型", "大小(KB)", "文件时间", "是否可疑", "状态", "说明"]
    ws.append(headers)
    for cell in ws[3]:
        cell.font = Font(bold=True)

    for idx, item in enumerate(rows, start=1):
        ws.append([
            idx,
            item.rel_path,
            item.group_dir or "",
            orphan.ITEM_KIND_LABELS.get(item.kind, item.kind),
            round((item.size_bytes or 0) / 1024, 1),
            item.file_mtime.strftime("%Y-%m-%d %H:%M") if item.file_mtime else "",
            "是" if item.suspicious else "",
            orphan.ITEM_STATUS_LABELS.get(item.status, item.status),
            item.remark or "",
        ])
    widths = [6, 60, 14, 10, 10, 18, 8, 12, 40]
    for col, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=3, column=col).column_letter].width = width

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    filename = f"孤儿文件清单_{batch.batch_no}.xlsx"
    return StreamingResponse(
        buf, media_type=_XLSX_MEDIA,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.post("/orphan-batches/{batch_id}/exclude")
def orphan_exclude(
    batch_id: int,
    payload: ExcludePayload,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """排除候选（人工判定不是孤儿）；可选加入永久忽略清单"""
    batch = _get_batch_or_404(db, batch_id)
    result = orphan.exclude_items(
        db, batch, payload.item_ids or [], permanent=payload.permanent,
        operator=current_user.employee_id, reason=payload.reason or "",
    )
    _audit(
        db, request, "orphan_exclude", current_user,
        detail=f"排除孤儿候选 {result['excluded']} 个（永久忽略 {result['ignored']} 个），"
               f"批次 {batch.batch_no}",
        target=batch.batch_no,
    )
    return result


@router.post("/orphan-batches/{batch_id}/mark")
def orphan_mark(
    batch_id: int,
    payload: MarkPayload,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """标记待清理（**不移动文件**）：开始延迟期倒计时，期满后自动移入回收站"""
    batch = _get_batch_or_404(db, batch_id)
    result = orphan.mark_items(
        db, batch, payload.item_ids, include_suspicious=payload.include_suspicious,
        operator=current_user.employee_id,
    )
    if result["marked"] == 0:
        detail = "没有可标记的待审阅项"
        if result.get("skipped_suspicious"):
            detail += "（剩余项属于可疑目录，需在页面上单独勾选确认）"
        raise HTTPException(status_code=400, detail=detail)

    _audit(
        db, request, "orphan_mark", current_user,
        detail=f"标记孤儿文件待清理 {result['marked']} 个（批次 {batch.batch_no}），"
               f"延迟 {batch.grace_days} 天后移入回收站",
        target=batch.batch_no,
    )
    return result


@router.post("/orphan-batches/{batch_id}/unmark")
def orphan_unmark(
    batch_id: int,
    payload: IdsPayload,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """撤销待清理标记（文件始终在原位置，无副作用）"""
    batch = _get_batch_or_404(db, batch_id)
    result = orphan.unmark_items(db, batch, payload.item_ids, operator=current_user.employee_id)
    if result["unmarked"]:
        _audit(
            db, request, "orphan_unmark", current_user,
            detail=f"撤销孤儿文件待清理标记 {result['unmarked']} 个（批次 {batch.batch_no}）",
            target=batch.batch_no,
        )
    return result


@router.post("/orphan-batches/{batch_id}/execute")
def orphan_execute(
    batch_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """立即执行：把已标记的文件移入回收站（不是物理删除，回收站内可回滚）。

    正常流程由 `orphan_purge_due` 在延迟期满后自动执行；此接口用于人工提前处理，
    前端会弹二次确认并明确告知"仍可回滚"。
    """
    batch = _get_batch_or_404(db, batch_id)
    result = run_serial(lambda: orphan.execute_batch(
        db, batch, operator=current_user.employee_id, source="manual",
    ))
    if result["moved"] == 0 and result["blocked"] == 0 and result["failed"] == 0:
        raise HTTPException(status_code=400, detail="没有处于「已标记待清理」状态的文件")

    _audit(
        db, request, "orphan_execute", current_user,
        detail=(
            f"执行孤儿文件清理（移入回收站）：{result['moved']} 个"
            + (f"，复核拦截 {result['blocked']} 个" if result["blocked"] else "")
            + (f"，失败 {result['failed']} 个" if result["failed"] else "")
            + f"（批次 {batch.batch_no}）"
        ),
        target=batch.batch_no,
    )
    return result


@router.post("/orphan-batches/{batch_id}/restore")
def orphan_restore(
    batch_id: int,
    payload: IdsPayload,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """回滚：延迟期内撤销标记 / 回收站期内恢复到原始位置"""
    batch = _get_batch_or_404(db, batch_id)
    result = run_serial(lambda: orphan.restore_items(
        db, batch, payload.item_ids, operator=current_user.employee_id,
    ))
    if not any(result.values()):
        raise HTTPException(status_code=400, detail="没有可回滚的文件")
    _audit(
        db, request, "orphan_restore", current_user,
        detail=(
            f"回滚孤儿文件清理（批次 {batch.batch_no}）：撤销标记 {result['unmarked']} 个、"
            f"恢复 {result['restored']} 个"
            + (f"，无法恢复 {result['unrecoverable']} 个" if result["unrecoverable"] else "")
            + (f"，冲突未覆盖 {result['conflicts']} 个" if result["conflicts"] else "")
        ),
        target=batch.batch_no,
    )
    return result


@router.get("/orphan-ignores")
def list_orphan_ignores(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    keyword: str | None = Query(None),
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """永久忽略清单（扫描时默认不再列出这些路径）"""
    from app.models.ops import OrphanIgnorePath

    q = db.query(OrphanIgnorePath)
    if keyword:
        q = q.filter(OrphanIgnorePath.rel_path.like(f"%{keyword.strip()}%"))
    total = q.count()
    rows = (
        q.order_by(OrphanIgnorePath.id.desc())
        .offset((page - 1) * page_size).limit(page_size).all()
    )
    return {
        "items": [
            {
                "id": r.id, "rel_path": r.rel_path, "reason": r.reason,
                "created_by": r.created_by,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ],
        "total": total,
    }


@router.delete("/orphan-ignores/{ignore_id}")
def delete_orphan_ignore(
    ignore_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """取消永久忽略（该路径后续扫描会重新出现）"""
    from app.models.ops import OrphanIgnorePath

    row = db.query(OrphanIgnorePath).filter(OrphanIgnorePath.id == ignore_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="记录不存在")
    rel_path = row.rel_path
    db.delete(row)
    db.commit()
    _audit(
        db, request, "orphan_ignore_delete", current_user,
        detail=f"取消永久忽略：{rel_path}", target=rel_path,
    )
    return {"deleted": 1, "rel_path": rel_path}


# ══════════════════════════════════════════════════════════════════
# 四、运维台账（保留一年）
# ══════════════════════════════════════════════════════════════════

@router.get("/history")
def list_history(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    source: str | None = Query(None, description="auto / manual / scan"),
    action: str | None = Query(None),
    success: bool | None = Query(None),
    keyword: str | None = Query(None),
    days: int | None = Query(None, ge=1, le=365, description="只看最近 N 天"),
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
    db: Session = Depends(get_db),
):
    """运维台账查询（台账保留一年，超期由 clean_ops_history 作业清理）"""
    start = None
    if days:
        start = datetime.utcnow() - timedelta(days=days)
    rows, total = ops_history_service.query(
        db, page=page, page_size=page_size, source=source, action=action,
        success=success, keyword=keyword, start=start,
    )
    return {
        "items": [ops_history_service.to_dict(r) for r in rows],
        "total": total,
        "retention_days": ops_history_service.OPS_HISTORY_RETENTION_DAYS,
    }


@router.get("/history/sources")
def history_sources(
    current_user: User = Depends(require_permission(PERM_SYSTEM_BACKUP)),
):
    """台账筛选项：来源与作业清单（供前端下拉）"""
    return {
        "sources": [
            {"value": key, "label": label}
            for key, label in ops_history_service.SOURCE_LABELS.items()
        ],
        "jobs": [
            {"value": j["id"], "label": j["name"]} for j in ops_registry.iter_jobs()
        ],
    }