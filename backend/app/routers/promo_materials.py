# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""宣传物料接口（品牌协作 → 宣传物料）。

[新增 2026-10-21]
- 查看 / 下载：默认所有登录用户（权限点 promo.view）；
- 新增 / 修改 / 删除 / 标记过期：仅品牌部员工与超级管理员（权限点 promo.manage）；
- [新增 2026-10-21] 隐藏物料：隐藏后除品牌部员工与超级管理员外**均不可见**
  （列表不返回；详情 / 缩略图 / 预览 / 下载对非管理角色按不存在处理，返回 404）；
- 过期物料：
    · 预览图片返回带「不可使用」水印的副本；
    · 下载仅 promo.manage 持有者可执行，返回**无水印原图**，其余角色 403；
- 单位级启停由「系统设置 → 功能开关 → 宣传物料」控制（main.py 挂载 feature 依赖）。
"""

import asyncio
import os
import time as _time

from fastapi import (
    APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile,
)
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.dependencies import (
    PERM_PROMO_MANAGE, PERM_PROMO_VIEW,
    get_current_user, has_permission, require_any_permission,
)
from app.models.user import User
from app.schemas.promo_material import (
    PromoMaterialExpireRequest, PromoMaterialFromLibraryRequest,
    PromoMaterialHideRequest, PromoMaterialUpdateRequest,
)
from app.services import promo_material_service as svc
from app.services.audit_service import record_audit
from app.utils import get_client_ip

router = APIRouter(prefix="/api/promo-materials", tags=["宣传物料"])


def _is_manager(user: User) -> bool:
    """是否可维护物料（品牌部员工 / 超级管理员）。

    用权限点而非部门名判定，与协作需求的「品牌部」口径一致：
    超管角色持有全部权限，因此天然满足。
    """
    return has_permission(user, PERM_PROMO_MANAGE)


def _load_visible(db, material_id: int, user: User):
    """详情 / 缩略图 / 预览 / 下载统一取数入口。

    [新增 2026-10-21] 已隐藏的物料对**非管理角色**按「不存在」处理（404），
    避免绕过列表直接猜 ID 访问；品牌部员工与超管不受影响。
    """
    return svc.get_material(db, material_id, include_hidden=_is_manager(user))


def _serialize_for(material, user: User) -> dict:
    manager = _is_manager(user)
    return svc.serialize(
        material,
        can_manage=manager,
        can_download=(manager or not material.is_expired),
    )


# ==================== 查询 ====================

@router.get("")
def list_materials(
    category: str | None = Query(None, description="按分类筛选（留空 = 全部）"),
    keyword: str | None = Query(None, description="按名称/说明模糊搜索"),
    include_expired: bool = Query(True, description="是否包含过期物料"),
    page: int = Query(1, ge=1),
    page_size: int = Query(100, ge=1, le=200),
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """物料列表（含分类字典，前端筛选选项与后端同一份口径）。"""
    return svc.list_materials(
        db,
        category=category, keyword=keyword, include_expired=include_expired,
        page=page, page_size=page_size,
        can_manage=_is_manager(current_user),
    )


@router.get("/{material_id}")
def get_material(
    material_id: int,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """物料详情。"""
    try:
        return _serialize_for(_load_visible(db, material_id, current_user), current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/{material_id}/history")
def get_history(
    material_id: int,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """物料修改历史（含「新建」记录，按时间倒序）。

    [新增 2026-10-21] 编辑是**追加**历史而不是覆盖：每次保存都会留下
    字段级变更摘要（名称 / 分类 / 说明），过期与隐藏操作同样留痕。
    """
    try:
        _load_visible(db, material_id, current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"items": svc.list_history(db, material_id)}


# ==================== 新增 / 修改 / 删除 ====================

@router.post("", status_code=201)
async def create_material(
    file: UploadFile = File(..., description="物料文件"),
    title: str = Form(..., description="物料名称"),
    category: str = Form("other", description="物料分类"),
    description: str | None = Form(None, description="物料说明"),
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """上传宣传物料（仅品牌部员工 / 超级管理员）。"""
    try:
        material = svc.create_material(
            db, current_user, file=file, title=title,
            category=category, description=description,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    record_audit(
        db, "promo_material_create", current_user.employee_id,
        f"新增宣传物料：{material.title}", target=str(material.id),
        ip_address=get_client_ip(request) if request else None,
    )
    return _serialize_for(material, current_user)


@router.post("/from-library", status_code=201)
def create_from_library(
    payload: PromoMaterialFromLibraryRequest,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """[新增 2026-10-21] 从「文件管理」引用已有文件创建宣传物料。

    物理文件会**复制**一份到宣传物料目录（两侧互相独立，删除任一侧不影响另一侧），
    并记录来源文件 ID 便于追溯。
    """
    try:
        material = svc.create_from_library(
            db, current_user,
            file_id=payload.file_id, title=payload.title,
            category=payload.category, description=payload.description,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    record_audit(
        db, "promo_material_create", current_user.employee_id,
        f"引用文件管理创建宣传物料：{material.title}", target=str(material.id),
        ip_address=get_client_ip(request) if request else None,
    )
    return _serialize_for(material, current_user)


@router.post("/{material_id}/cover")
async def upload_cover(
    material_id: int,
    file: UploadFile = File(..., description="封面图片（视频首帧截图）"),
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """上传 / 替换物料封面。

    [新增 2026-10-21] PDF / PPTX / 视频的封面由后端在创建时自动生成
    （PyMuPDF 渲染首页、ffmpeg 抽取视频首帧）。本接口作为**兜底**：
    运行环境缺 ffmpeg 或浏览器端截帧更可靠时，前端用 `<video>` + `<canvas>`
    截取首帧后调用这里提交。
    """
    try:
        material = svc.get_material(db, material_id, include_hidden=True)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    content = await file.read()
    svc.save_uploaded_cover(db, material, content, current_user.employee_id)
    return _serialize_for(material, current_user)


@router.put("/{material_id}")
def update_material(
    material_id: int,
    payload: PromoMaterialUpdateRequest,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """修改物料名称 / 分类 / 说明（不替换文件）。"""
    try:
        material = svc.update_material(
            db, current_user, material_id,
            title=payload.title, category=payload.category, description=payload.description,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    record_audit(
        db, "promo_material_update", current_user.employee_id,
        f"修改宣传物料：{material.title}", target=str(material.id),
        ip_address=get_client_ip(request) if request else None,
    )
    return _serialize_for(material, current_user)


@router.post("/{material_id}/expire")
def set_expired(
    material_id: int,
    payload: PromoMaterialExpireRequest,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """标记 / 取消「过期物料」。

    标记过期时：图片立即生成带「不可使用」水印的预览副本，
    此后非品牌部 / 超管角色将无法下载该物料。
    """
    try:
        material = svc.set_expired(db, current_user, material_id, payload.expired)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    action = "标记为过期物料" if payload.expired else "取消过期标记"
    record_audit(
        db, "promo_material_expire", current_user.employee_id,
        f"{action}：{material.title}", target=str(material.id),
        ip_address=get_client_ip(request) if request else None,
    )
    return _serialize_for(material, current_user)


@router.post("/{material_id}/hide")
def set_hidden(
    material_id: int,
    payload: PromoMaterialHideRequest,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """隐藏 / 取消隐藏物料（仅品牌部员工与超级管理员）。

    隐藏后该物料对其余角色完全不可见（列表不返回，按 ID 直接访问也返回 404）；
    文件与过期水印副本均保留，取消隐藏即恢复。
    """
    try:
        material = svc.set_hidden(db, current_user, material_id, payload.hidden)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    action = "隐藏物料" if payload.hidden else "取消隐藏物料"
    record_audit(
        db, "promo_material_hide", current_user.employee_id,
        f"{action}：{material.title}", target=str(material.id),
        ip_address=get_client_ip(request) if request else None,
    )
    return _serialize_for(material, current_user)


@router.delete("/{material_id}")
def delete_material(
    material_id: int,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_MANAGE)),
    db: Session = Depends(get_db),
):
    """删除物料（含磁盘文件与水印副本）。"""
    try:
        # 维护类操作：隐藏物料同样可被删除
        material = svc.get_material(db, material_id, include_hidden=True)
        title = material.title
        svc.delete_material(db, material_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    record_audit(
        db, "promo_material_delete", current_user.employee_id,
        f"删除宣传物料：{title}", target=str(material_id),
        ip_address=get_client_ip(request) if request else None,
    )
    return {"message": "物料已删除"}


# ==================== 预览 / 下载 ====================

def _inline_file_response(
    request: Request | None,
    absolute: str,
    media_type: str,
    *,
    max_age: int = 3600,
):
    """内联文件响应 + 缓存协商。

    [新增 2026-10-21] 预览慢的一大原因：每次打开都完整重下一次，且响应无缓存头。
    这里补上 `ETag`（mtime + size）与 `Cache-Control: private, max-age`，
    二次打开同一条物料时浏览器直接命中缓存（或 304），不再产生文件下载。
    注意用 private：过期/隐藏物料的预览只允许有权限的账号缓存，不能被中间代理复用。
    """
    try:
        stat = os.stat(absolute)
    except OSError:
        raise HTTPException(status_code=404, detail="文件已丢失，请联系品牌部或管理员")

    etag = f'W/"{int(stat.st_mtime)}-{stat.st_size}"'
    headers = {
        "ETag": etag,
        "Cache-Control": f"private, max-age={max_age}",
        "Content-Disposition": "inline",
    }
    if request is not None and request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": f"private, max-age={max_age}"})
    return FileResponse(absolute, media_type=media_type, headers=headers)


@router.get("/{material_id}/thumbnail")
def thumbnail_material(
    material_id: int,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """列表缩略图（仅图片）：过期物料返回带水印的版本。"""
    try:
        material = _load_visible(db, material_id, current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    relative = svc.thumbnail_relative(material)
    if not relative:
        raise HTTPException(status_code=404, detail="该物料没有缩略图")
    return _inline_file_response(request, svc.absolute_of(relative), "image/jpeg")


@router.get("/{material_id}/preview")
def preview_material(
    material_id: int,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """在线预览：图片 / 视频 / PDF 内联返回，其余类型请走下载。

    - 图片：未过期用 1600px 派生图（prev_），过期用带水印副本（wm_）——
      两者都只有几百 KB，避免为了预览下载数 MB 原图；
    - 视频 / PDF：原文件，浏览器原生播放/阅读（Starlette 的 FileResponse
      支持 Range，可边下边播、拖动进度）。
    """
    try:
        material = _load_visible(db, material_id, current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    kind = svc.preview_type(material.file_ext)
    if kind == "none":
        raise HTTPException(status_code=400, detail="该文件类型不支持在线预览，请下载后查看")

    relative = material.stored_path
    media = svc.media_type(material.file_ext)
    if kind == "image":
        preview = svc.ensure_preview(material)
        if preview:
            relative = preview
            media = "image/jpeg"

    return _inline_file_response(request, svc.absolute_of(relative), media)


def _download_rate_bytes() -> int:
    """下载限速（字节/秒）；<=0 表示不限速。"""
    try:
        mb_per_sec = float(settings.promo_download_max_mb_s)
    except (TypeError, ValueError):
        return 0
    return max(0, int(mb_per_sec * 1024 * 1024))


class _ThrottledFileResponse(FileResponse):
    """按字节速率限速的文件响应，**保留 Range / 206 能力**。

    [新增 2026-10-21] 需求：宣传物料下载最高 5MB/s。
    实现：包装 ASGI 的 send，对每个 body 分片按「已发送字节 / 目标速率」计算
    应到达的时刻，未到就 await sleep。Starlette 的 FileResponse 以 64KB 分片
    连续发送，因此节流是平滑的（不是"整段发完再停"），也不会破坏断点续传所需的
    Content-Range / Accept-Ranges 语义。
    """

    def __init__(self, *args, rate_bytes_per_sec: int = 0, **kwargs):
        super().__init__(*args, **kwargs)
        self._rate = rate_bytes_per_sec

    async def __call__(self, scope, receive, send):
        if self._rate <= 0:
            await super().__call__(scope, receive, send)
            return

        started = _time.monotonic()
        sent = 0

        async def paced_send(message):
            nonlocal sent
            if message.get("type") == "http.response.body":
                body = message.get("body", b"") or b""
                if body:
                    sent += len(body)
                    # 目标时刻 = 已发送字节 / 速率；若网络本身更慢（落后于当前时间）则无需等待
                    delay = sent / self._rate - (_time.monotonic() - started)
                    if delay > 0:
                        await asyncio.sleep(delay)
            await send(message)

        await super().__call__(scope, receive, paced_send)


def _ensure_download_allowed(material, user: User) -> None:
    """下载权限校验（下载与下载元信息共用，避免两处口径不一致）。"""
    if material.is_expired and not _is_manager(user):
        raise HTTPException(
            status_code=403,
            detail="该物料已标记为过期物料（不可使用），仅品牌部员工与超级管理员可下载",
        )


def _download_filename(material) -> str:
    filename = material.title or f"material-{material.id}"
    if material.file_ext and not filename.lower().endswith(material.file_ext):
        filename = f"{filename}{material.file_ext}"
    return filename


def _strong_etag(absolute: str) -> str:
    """强 ETag（mtime + size）。

    [新增 2026-10-21] 断点续传需要它作为「文件未被替换」的凭据：
    客户端把已下载的字节数与 ETag 一起落到 IndexedDB，下次续传时先比对，
    文件一旦变化（重新上传/替换）就从头下载，避免拼出一个损坏的文件。
    """
    stat = os.stat(absolute)
    return f'"{int(stat.st_mtime)}-{stat.st_size}"'


@router.get("/{material_id}/download-meta")
def download_meta(
    material_id: int,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """下载元信息（文件名 / 大小 / ETag），供前端断点续传前做校验。"""
    try:
        material = _load_visible(db, material_id, current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    _ensure_download_allowed(material, current_user)

    absolute = svc.absolute_of(material.stored_path)
    if not os.path.isfile(absolute):
        raise HTTPException(status_code=404, detail="物料文件已丢失，请联系品牌部或管理员")

    return {
        "id": material.id,
        "filename": _download_filename(material),
        "size": os.path.getsize(absolute),
        "etag": _strong_etag(absolute),
        "accept_ranges": True,
    }


@router.get("/{material_id}/download")
def download_material(
    material_id: int,
    request: Request = None,
    current_user: User = Depends(require_any_permission(PERM_PROMO_VIEW)),
    db: Session = Depends(get_db),
):
    """下载物料原文件（支持 HTTP Range：前端据此实现分块下载与断点续传）。

    过期物料仅品牌部员工 / 超级管理员可下载（返回无水印原图），
    其他角色一律 403 —— 前端隐藏按钮只是体验层，最终以此处判定为准。
    """
    try:
        material = _load_visible(db, material_id, current_user)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    _ensure_download_allowed(material, current_user)

    absolute = svc.absolute_of(material.stored_path)
    if not os.path.isfile(absolute):
        raise HTTPException(status_code=404, detail="物料文件已丢失，请联系品牌部或管理员")

    # 分块下载会产生很多个 206 请求：只在「整包下载」或「第一块」时计数，
    # 否则一个 500MB 视频会把下载次数虚增上百次。
    range_header = (request.headers.get("range") if request is not None else "") or ""
    if not range_header or range_header.startswith("bytes=0-"):
        svc.increase_download(db, material)

    # ETag + Accept-Ranges（FileResponse 自动支持 206）：
    # 客户端按 Range 分块下载，断线后重发剩余区间；ETag 用于确认文件未被替换。
    return _ThrottledFileResponse(
        absolute,
        media_type="application/octet-stream",
        filename=_download_filename(material),
        headers={
            "ETag": _strong_etag(absolute),
            "Cache-Control": "private, max-age=0, must-revalidate",
        },
        # 限速至 promo_download_max_mb_s（默认 5MB/s）；每个 Range 分块独立计算，
        # 断点续传与分块下载同样受限，不会因为拆块而绕过限制。
        rate_bytes_per_sec=_download_rate_bytes(),
    )
