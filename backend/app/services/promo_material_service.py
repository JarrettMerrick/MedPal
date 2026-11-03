# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""宣传物料业务逻辑（上传 / 列表 / 过期标记 / 水印 / 下载控制）。

[新增 2026-10-21] 需求（品牌协作 → 宣传物料）：
- 集中管理医院标准宣传物料（宣传视频 / 折页 / 手册 / Logo / PPT / 医院照片等）；
- 查看与下载：默认所有登录用户可用；
- 新增 / 修改 / 删除 / 标记过期：仅品牌部员工与超级管理员（权限点 promo.manage）；
- [新增 2026-10-21] 隐藏物料：隐藏后除品牌部员工与超级管理员外**均不可见**
  （列表不返回、详情/预览/缩略图/下载按不存在处理）；
- [新增 2026-10-21] 修改历史：新建与每次编辑 / 过期 / 隐藏都会**追加**一条记录
  （modification_history，entity_type=promo_material），编辑不会覆盖原有轨迹；
- 过期物料：
    · 列表展示「过期物料 · 不可使用」标记；
    · 图片在**预览**时使用带「不可使用」水印的副本（wm_ 前缀，惰性生成并落盘），
      原图始终保留在磁盘上且不被覆盖；
    · 下载仅品牌部员工与超级管理员可执行，且下载的是**无水印原图**；
      其余角色请求下载返回 403。

权限判定放在路由层（`has_permission(user, PERM_PROMO_MANAGE)`），本模块只接收
`can_manage` / `can_download` 布尔值，避免 service 反向依赖 dependencies 造成循环导入。
"""

import io
import logging
import os
import re
import shutil
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageDraw, ImageFont
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models.promo_material import PromoMaterial
from app.models.user import User
from app.services.upload_service import (
    PREVIEW_PREFIX, UPLOAD_ROOT, delete_file, detect_image_format, generate_thumbnail,
    get_thumbnail_path,
)
from app.utils import to_iso_utc, utc_now

logger = logging.getLogger("promo_material")

# 落盘子目录：uploads/promo/
PROMO_SUBDIR = "promo"

# 修改历史的实体类型（复用 modification_history 表，与人员/科室的历史同一套存储）
HISTORY_ENTITY_TYPE = "promo_material"

# 单文件上限：宣传视频 / PPT 远大于照片，使用独立配置（默认 500MB）
PROMO_MAX_FILE_SIZE = settings.promo_upload_max_size_mb * 1024 * 1024

# ── 分类 ──────────────────────────────────────────────────────────
# 固定分类（前端筛选、后端校验共用同一份口径）
CATEGORIES: dict[str, str] = {
    "video": "宣传视频",
    "fold": "宣传折页",
    "handbook": "宣传手册",
    "logo": "医院 Logo",
    "ppt": "PPT 模板",
    "photo": "医院照片",
    "other": "其他物料",
}

# ── 允许的文件类型 ────────────────────────────────────────────────
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm"}
DOC_EXTENSIONS = {".pdf", ".ppt", ".pptx", ".doc", ".docx", ".xls", ".xlsx"}
DESIGN_EXTENSIONS = {".ai", ".psd", ".cdr", ".eps", ".zip"}
PROMO_EXTENSIONS = IMAGE_EXTENSIONS | VIDEO_EXTENSIONS | DOC_EXTENSIONS | DESIGN_EXTENSIONS

# ── 物料格式（自动识别 → 前端「格式标签」）─────────────────────────
# [新增 2026-10-21] 需求：除「分类」外再自动识别文件格式并打标签。
# 上传时已按文件头校验过内容与扩展名一致（_validate_magic），因此这里以扩展名判定即可。
FORMAT_LABELS = {
    "image": "图片",
    "video": "视频",
    "pdf": "PDF",
    "ppt": "PPT",
    "word": "Word 文档",
    "excel": "Excel 表格",
    "ai": "AI 源文件",
    "psd": "PSD 源文件",
    "cdr": "CDR 源文件",
    "eps": "EPS 矢量图",
    "zip": "压缩包",
    "other": "其他格式",
}
_EXT_FORMAT = {
    ".jpg": "image", ".jpeg": "image", ".png": "image", ".webp": "image",
    ".mp4": "video", ".mov": "video", ".webm": "video",
    ".pdf": "pdf",
    ".ppt": "ppt", ".pptx": "ppt",
    ".doc": "word", ".docx": "word",
    ".xls": "excel", ".xlsx": "excel",
    ".ai": "ai", ".psd": "psd", ".cdr": "cdr", ".eps": "eps", ".zip": "zip",
}


def detect_format(file_ext: str | None) -> str:
    """按扩展名识别物料格式（返回 image/video/pdf/... 供存储与筛选）。"""
    return _EXT_FORMAT.get((file_ext or "").lower(), "other")


def format_label(file_format: str | None) -> str:
    """格式的中文名（用于接口返回与标签提示）。"""
    return FORMAT_LABELS.get(file_format or "other", "其他格式")


def ext_label(file_ext: str | None) -> str:
    """扩展名展示标签（如 .mp4 → MP4）。"""
    return (file_ext or "").lstrip(".").upper() or "文件"

# 按扩展名推断 MIME（下载/预览响应头用）
_MIME_MAP = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
    ".pdf": "application/pdf", ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

# 水印副本前缀（与 upload_service 的 thumb_ / orig_ 保持一致的前缀风格）
WATERMARK_PREFIX = "wm_"
# [新增 2026-10-21] 预览派生图：原图动辄 3~15MB（手机照片），浏览器直出前要先下完；
# 统一生成最长边 1600px 的 JPEG（约 200~400KB），预览与列表都能秒开。
PREVIEW_MAX_SIZE = 1600
PREVIEW_QUALITY = 85
_WATERMARK_TEXT = "不可使用"
_WATERMARK_FALLBACK_TEXT = "EXPIRED"
# 常见中文字体候选（Windows / Linux / macOS）；找不到时退回 Pillow 内置字体，
# 此时中文无法渲染，改用英文水印，避免出现一排方框。
_CJK_FONT_CANDIDATES = (
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/System/Library/Fonts/PingFang.ttc",
)


# ==================== 路径与校验 ====================

def _absolute(relative_path: str) -> str:
    return os.path.join(UPLOAD_ROOT, relative_path or "")


def absolute_of(relative_path: str) -> str:
    """相对 uploads 的路径 → 绝对路径（供路由层拼装 FileResponse 使用）。"""
    return _absolute(relative_path)


def _load_cjk_font(size: int) -> tuple[ImageFont.FreeTypeFont | ImageFont.ImageFont, bool]:
    """加载水印字体，返回 (字体对象, 是否支持中文)。"""
    for path in _CJK_FONT_CANDIDATES:
        try:
            if os.path.exists(path):
                return ImageFont.truetype(path, size), True
        except Exception:  # 字体文件损坏/无权限时继续尝试下一个
            continue
    return ImageFont.load_default(), False


def _validate_magic(ext: str, content: bytes) -> None:
    """按文件头校验内容与扩展名是否匹配（图片走魔数识别，其余做轻量校验）。"""
    if ext in IMAGE_EXTENSIONS:
        if detect_image_format(content[:16]) not in ("JPEG", "PNG", "WebP"):
            raise HTTPException(status_code=400, detail="图片格式校验失败（仅支持 JPG/PNG/WebP）")
        return
    head = content[:16]
    if ext == ".pdf" and not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 PDF")
    if ext == ".ai" and not (content.startswith(b"%PDF-") or content.startswith(b"%!PS")):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 AI 文件")
    if ext == ".psd" and not content.startswith(b"8BPS"):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 PSD 文件")
    if ext in {".pptx", ".docx", ".xlsx", ".zip"} and not content.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail=f"文件内容不是有效的 {ext.lstrip('.').upper()} 文件")
    if ext in {".ppt", ".doc", ".xls"} and not head.startswith(b"\xd0\xcf\x11\xe0"):
        raise HTTPException(status_code=400, detail=f"文件内容不是有效的 {ext.lstrip('.').upper()} 文件")
    if ext in {".mp4", ".mov"} and b"ftyp" not in content[:32]:
        raise HTTPException(status_code=400, detail="文件内容不是有效的视频文件")
    if ext == ".webm" and not content.startswith(b"\x1a\x45\xdf\xa3"):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 WebM 视频")


def validate_promo_file(file: UploadFile, content: bytes) -> str:
    """校验上传文件，返回小写扩展名；不合规抛 HTTP 400。"""
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in PROMO_EXTENSIONS:
        allowed = "/".join(sorted(e.lstrip(".").upper() for e in PROMO_EXTENSIONS))
        raise HTTPException(status_code=400, detail=f"不支持的文件类型，仅支持 {allowed}")
    if not content:
        raise HTTPException(status_code=400, detail="文件内容为空")
    if len(content) > PROMO_MAX_FILE_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"文件大小超过限制，最大允许 {settings.promo_upload_max_size_mb}MB",
        )
    _validate_magic(ext, content)
    return ext


def save_promo_file(file: UploadFile) -> dict:
    """校验并落盘宣传物料文件，返回落盘信息。"""
    content = file.file.read()
    ext = validate_promo_file(file, content)
    # 图片以**魔数识别的真实格式**落盘（避免「上传 PNG、下载变 JPG」这类表象问题）
    if ext in IMAGE_EXTENSIONS:
        real_format = detect_image_format(content[:16])
        ext = {"JPEG": ".jpg", "PNG": ".png", "WebP": ".webp"}.get(real_format or "", ext)

    timestamp = utc_now().strftime("%Y%m%d_%H%M%S")
    unique_id = uuid.uuid4().hex[:8]
    filename = f"{timestamp}_{unique_id}{ext}"
    save_dir = os.path.join(UPLOAD_ROOT, PROMO_SUBDIR)
    os.makedirs(save_dir, exist_ok=True)

    # 二次防御：最终写入路径必须仍在上传根目录内
    save_path = os.path.join(save_dir, filename)
    real_root = os.path.realpath(UPLOAD_ROOT)
    real_save = os.path.realpath(save_path)
    if real_save != real_root and not real_save.startswith(real_root + os.sep):
        raise HTTPException(status_code=400, detail="非法的文件保存路径")

    with open(save_path, "wb") as fh:
        fh.write(content)

    # 图片额外生成 thumb_ 缩略图（列表页用）与 prev_ 预览图（预览弹窗用）：
    # 上传时一次性生成，避免用户每次打开预览都下载数 MB 原图。
    if ext in IMAGE_EXTENSIONS:
        try:
            generate_thumbnail(save_path)
        except Exception as exc:  # noqa: BLE001
            logger.warning("宣传物料缩略图生成失败（将回退原图）: %s: %s", save_path, exc)
        try:
            preview_name = f"{PREVIEW_PREFIX}{os.path.splitext(filename)[0]}.jpg"
            _write_preview_copy(save_path, os.path.join(save_dir, preview_name))
        except Exception as exc:  # noqa: BLE001
            logger.warning("宣传物料预览图生成失败（将回退原图）: %s: %s", save_path, exc)

    return {
        "stored_path": f"{PROMO_SUBDIR}/{filename}",
        "file_ext": ext,
        "file_size": len(content),
        "mime_type": _MIME_MAP.get(ext) or file.content_type or "application/octet-stream",
    }


# ==================== 预览派生图 ====================

def preview_path_for(stored_path: str) -> str:
    """预览图路径：与原图同目录，文件名加 prev_ 前缀、统一 .jpg。"""
    directory = os.path.dirname(stored_path)
    stem = os.path.splitext(os.path.basename(stored_path))[0]
    name = f"{PREVIEW_PREFIX}{stem}.jpg"
    return f"{directory}/{name}" if directory else name


def _write_preview_copy(source_path: str, dest_path: str) -> None:
    """把原图等比缩放到最长边 1600px 并另存为 JPEG（不修改原图）。"""
    with Image.open(source_path) as img:
        base = img.convert("RGB")
    base.thumbnail((PREVIEW_MAX_SIZE, PREVIEW_MAX_SIZE))
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    base.save(dest_path, format="JPEG", quality=PREVIEW_QUALITY, optimize=True)


def ensure_preview(material: PromoMaterial) -> str | None:
    """确保物料有可秒开的预览文件，返回相对路径（非图片返回 None）。

    - 未过期：原图的 1600px 派生图（prev_），缺失时惰性生成；
    - 已过期：使用带「不可使用」水印的副本（wm_）。
    """
    if not material or material.file_ext not in IMAGE_EXTENSIONS:
        return None
    if material.is_expired:
        return ensure_watermark(material)

    relative = preview_path_for(material.stored_path)
    absolute = _absolute(relative)
    if os.path.exists(absolute):
        return relative
    source = _absolute(material.stored_path)
    if not os.path.exists(source):
        return None
    try:
        _write_preview_copy(source, absolute)
        return relative
    except Exception as exc:  # noqa: BLE001 派生图失败时回退原图，不影响预览
        logger.warning(
            "宣传物料预览图生成失败（将回退原图）: id=%s path=%s: %s",
            material.id, material.stored_path, exc, exc_info=True,
        )
        return None


# ==================== 封面图（PDF / PPTX / 视频首帧）====================

# [调整 2026-10-21] 引入原生依赖提升封面质量（requirements：pymupdf / imageio-ffmpeg）：
#   PDF   → PyMuPDF 光栅化首页（矢量/文字 PDF 也能出图，150 DPI）；
#           若运行环境缺 PyMuPDF，则回退为「提取首页内嵌 JPEG」的旧策略；
#   视频  → ffmpeg 抽取首帧（优先 imageio-ffmpeg 自带二进制，其次 FFMPEG_PATH / PATH）；
#           若运行环境没有 ffmpeg，前端仍会用 <video>+<canvas> 截帧兜底；
#   PPT/PPTX → 三级策略：LibreOffice 真渲染（装了就最准）→ python-pptx 近似渲染
#             （背景 + 图片 + 标题文字）→ 抠第 1 页内嵌图（模板首页常只有小 logo，
#             这是"PPT 首页不显示"的根因，故仅作最后兜底）；
#   PPT/DOC/Excel/ZIP → 无封面，保持格式图标。
COVER_PREFIX = "cover_"
COVER_MAX_SIZE = 1280
COVER_QUALITY = 85
COVER_MAX_UPLOAD_BYTES = 5 * 1024 * 1024

# 匹配 PDF 中的图片对象：/Subtype /Image … stream
_PDF_IMAGE_STREAM_RE = re.compile(rb"/Subtype\s*/Image(.{0,600}?)stream\r?\n", re.S)


def cover_path_for(stored_path: str) -> str:
    """封面图路径：与原文件同目录，cover_ 前缀、统一 .jpg。"""
    directory = os.path.dirname(stored_path)
    stem = os.path.splitext(os.path.basename(stored_path))[0]
    name = f"{COVER_PREFIX}{stem}.jpg"
    return f"{directory}/{name}" if directory else name


def _save_cover_image(image: Image.Image, dest_abs: str) -> None:
    base = image.convert("RGB")
    base.thumbnail((COVER_MAX_SIZE, COVER_MAX_SIZE))
    os.makedirs(os.path.dirname(dest_abs), exist_ok=True)
    base.save(dest_abs, format="JPEG", quality=COVER_QUALITY, optimize=True)


def _pdf_first_page_image(source_abs: str) -> Image.Image | None:
    """用 PyMuPDF 把 PDF 首页渲染成图片（矢量/文字内容同样可用）。

    150 DPI 足以支撑 1280px 的列表封面，同时控制内存与耗时；
    未安装 PyMuPDF 或渲染失败时回退到「提取首页内嵌 JPEG」的兜底实现。
    """
    try:
        import fitz  # PyMuPDF
    except Exception:  # noqa: BLE001 运行环境未装 PyMuPDF 时不影响其它功能
        logger.debug("未安装 PyMuPDF，PDF 封面回退为内嵌图片提取")
        return _pdf_embedded_image(source_abs)

    try:
        with fitz.open(source_abs) as doc:
            if doc.page_count <= 0:
                return None
            page = doc.load_page(0)
            pix = page.get_pixmap(dpi=150, alpha=False)
            return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    except Exception as exc:  # noqa: BLE001 损坏/加密 PDF：退回内嵌图策略
        logger.warning("PDF 首页渲染失败（回退内嵌图片提取）: %s: %s", source_abs, exc)
        return _pdf_embedded_image(source_abs)


def _pdf_embedded_image(source_abs: str) -> Image.Image | None:
    """兜底：取 PDF 首页最大的内嵌 JPEG（DCTDecode）作为封面。

    设计稿/扫描件导出的 PDF 页面主体通常就是一张大图，即使没有 PyMuPDF
    也能拿到可用封面；纯文字 PDF 在缺依赖时会没有封面（前端回退格式图标）。
    """
    try:
        with open(source_abs, "rb") as fh:
            content = fh.read()
    except OSError:
        return None

    best: Image.Image | None = None
    best_area = 0
    for match in _PDF_IMAGE_STREAM_RE.finditer(content):
        header = match.group(1)
        if b"DCTDecode" not in header:
            continue
        start = match.end()
        end = content.find(b"endstream", start)
        if end <= start:
            continue
        try:
            with Image.open(io.BytesIO(content[start:end])) as img:
                area = img.width * img.height
                if area > best_area:
                    best = img.convert("RGB").copy()
                    best_area = area
        except Exception:  # 非图片流 / 损坏数据：继续找下一张
            continue
    return best


def _pptx_first_image(source_abs: str) -> Image.Image | None:
    """从 PPTX（OOXML zip）中取第 1 页引用的大图作为封面。"""
    try:
        with zipfile.ZipFile(source_abs) as archive:
            names = set(archive.namelist())
            candidates: list[str] = []

            rels_name = "ppt/slides/_rels/slide1.xml.rels"
            if rels_name in names:
                try:
                    root = ET.fromstring(archive.read(rels_name))
                    for rel in root:
                        target = rel.get("Target", "") or ""
                        if "media/" not in target:
                            continue
                        candidate = "ppt/media/" + target.split("media/", 1)[1]
                        if candidate in names:
                            candidates.append(candidate)
                except ET.ParseError:
                    pass
            if not candidates:
                # 兜底：media 目录中体积最大的位图（EMF/WMF 等 Pillow 不支持，会在下面被跳过）
                candidates = [
                    name for name in names
                    if name.startswith("ppt/media/")
                    and name.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))
                ]
            candidates.sort(key=lambda name: archive.getinfo(name).file_size, reverse=True)
            for name in candidates:
                try:
                    with Image.open(io.BytesIO(archive.read(name))) as img:
                        return img.convert("RGB").copy()
                except Exception:
                    continue
    except (zipfile.BadZipFile, OSError, KeyError):
        return None
    return None


# ---- PPT / PPTX 首页渲染：LibreOffice 真渲染 → python-pptx 近似 → 抠内嵌图 ----

def _office_executable() -> str | None:
    """定位 LibreOffice：LIBREOFFICE_PATH > 常见安装路径 > 系统 PATH。"""
    configured = (getattr(settings, "libreoffice_path", "") or "").strip()
    candidates = [
        configured,
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "/usr/bin/soffice",
        "/usr/bin/libreoffice",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return shutil.which("soffice") or shutil.which("libreoffice")


def _office_first_page(source_abs: str) -> Image.Image | None:
    """用 LibreOffice 把演示文稿转成 PDF，再渲染首页（效果最接近放映）。"""
    exe = _office_executable()
    if not exe:
        return None
    with tempfile.TemporaryDirectory(prefix="promo-office-") as tmp_dir:
        try:
            subprocess.run(
                [exe, "--headless", "--norestore", "--convert-to", "pdf",
                 "--outdir", tmp_dir, source_abs],
                capture_output=True, timeout=180, check=False,
            )
        except Exception as exc:  # noqa: BLE001 超时/权限
            logger.warning("LibreOffice 转换异常: %s: %s", source_abs, exc)
            return None
        pdfs = [name for name in os.listdir(tmp_dir) if name.lower().endswith(".pdf")]
        if not pdfs:
            return None
        return _pdf_first_page_image(os.path.join(tmp_dir, pdfs[0]))


def _pptx_background(slide, size: tuple[int, int]) -> Image.Image:
    """还原首页背景：渐变（gsLst 首尾色纵向插值）→ 纯色 → 白色。"""
    canvas = Image.new("RGB", size, (255, 255, 255))
    try:
        xml = slide._element.xml  # noqa: SLF001 python-pptx 未公开背景渐变的 API
        bg_match = re.search(r"<p:bg>.*?</p:bg>", xml, re.S)
        if bg_match:
            colors = re.findall(r'<a:srgbClr val="([0-9A-Fa-f]{6})"', bg_match.group(0))
            if len(colors) >= 2:
                top = tuple(int(colors[0][i:i + 2], 16) for i in (0, 2, 4))
                bottom = tuple(int(colors[-1][i:i + 2], 16) for i in (0, 2, 4))
                draw = ImageDraw.Draw(canvas)
                for row in range(size[1]):
                    ratio = row / max(1, size[1] - 1)
                    color = tuple(
                        int(top[i] + (bottom[i] - top[i]) * ratio) for i in range(3)
                    )
                    draw.line([(0, row), (size[0], row)], fill=color)
                return canvas
            if len(colors) == 1:
                return Image.new("RGB", size, tuple(int(colors[0][i:i + 2], 16) for i in (0, 2, 4)))
    except Exception:  # noqa: BLE001 背景解析失败按白底处理
        pass

    try:
        fill = slide.background.fill
        rgb = fill.fore_color.rgb
        if rgb is not None:
            return Image.new("RGB", size, (rgb[0], rgb[1], rgb[2]))
    except Exception:  # noqa: BLE001 纯色不可读（主题色/图片填充）时保持白底
        pass
    return canvas


def _wrap_text_by_width(text: str, font, max_width: int) -> list[str]:
    """按像素宽度逐字折行（中英文都能断，适合标题类短文本）。"""
    lines: list[str] = []
    current = ""
    for char in text:
        if char == "\n":
            lines.append(current)
            current = ""
            continue
        trial = current + char
        try:
            width = font.getlength(trial)
        except Exception:  # noqa: BLE001 极老的 Pillow 没有 getlength
            width = len(trial) * 10
        if width > max_width and current:
            lines.append(current)
            current = char
        else:
            current = trial
    if current:
        lines.append(current)
    return lines


def _run_color(run, default: tuple[int, int, int]) -> tuple[int, int, int]:
    try:
        rgb = run.font.color.rgb if run is not None else None
        if rgb is not None:
            text = str(rgb)
            return (int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16))
    except Exception:  # noqa: BLE001 主题色/无颜色设置
        pass
    return default


def _draw_pptx_text(canvas, text_frame, x: int, y: int, width: int, height: int, scale: float) -> None:
    """按文本框位置绘制段落（字号/颜色/对齐尽量还原；无中文字体时跳过文字）。"""
    draw = ImageDraw.Draw(canvas)
    cursor = y + 4
    for paragraph in text_frame.paragraphs:
        text = (paragraph.text or "").strip()
        if not text:
            cursor += 6
            continue
        run = paragraph.runs[0] if paragraph.runs else None
        size_pt = 18.0
        try:
            if run is not None and run.font.size is not None:
                size_pt = run.font.size.pt
            elif paragraph.font.size is not None:
                size_pt = paragraph.font.size.pt
        except Exception:  # noqa: BLE001
            pass
        font_px = max(10, int(size_pt * 12700 * scale))
        font, supports_cjk = _load_cjk_font(font_px)
        if not supports_cjk:
            return
        color = _run_color(run, (60, 60, 60))
        for line in _wrap_text_by_width(text, font, max(20, width - 8)):
            try:
                line_width = font.getlength(line)
            except Exception:  # noqa: BLE001
                line_width = len(line) * font_px * 0.6
            left = x + 4
            alignment = getattr(paragraph, "alignment", None)
            if alignment is not None and int(alignment) == 2:  # PP_ALIGN.CENTER
                left = x + max(2, (width - line_width) / 2)
            elif alignment is not None and int(alignment) == 3:  # PP_ALIGN.RIGHT
                left = x + max(2, width - line_width - 4)
            draw.text((left, cursor), line, font=font, fill=color)
            cursor += int(font_px * 1.3)
        if cursor > y + height:
            break


def _render_pptx_first_slide(source_abs: str) -> Image.Image | None:
    """用 python-pptx 近似渲染首页：背景 + 图片 + 文字（无需 LibreOffice）。

    为什么需要它：模板类 PPT 的首页往往是「渐变背景 + 大字标题 + 装饰图」，
    只抠内嵌图片会得到一个小 logo（用户看到的就是"首页不显示"）。
    """
    try:
        from pptx import Presentation
        from pptx.enum.shapes import MSO_SHAPE_TYPE
    except Exception:  # noqa: BLE001 未安装 python-pptx
        return None

    try:
        presentation = Presentation(source_abs)
        if len(presentation.slides) == 0:
            return None
        slide = presentation.slides[0]
        width_emu = int(presentation.slide_width or 12192000)
        height_emu = int(presentation.slide_height or 6858000)
        scale = COVER_MAX_SIZE / width_emu
        size = (COVER_MAX_SIZE, max(1, int(height_emu * scale)))

        canvas = _pptx_background(slide, size)
        for shape in slide.shapes:
            try:
                left = int(shape.left or 0)
                top = int(shape.top or 0)
                shape_w = int(shape.width or 0)
                shape_h = int(shape.height or 0)
                x, y = int(left * scale), int(top * scale)
                w, h = max(1, int(shape_w * scale)), max(1, int(shape_h * scale))

                if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                    with Image.open(io.BytesIO(shape.image.blob)) as img:
                        pic = img.convert("RGBA").resize((w, h))
                        canvas.paste(pic, (x, y), pic)
                elif getattr(shape, "has_text_frame", False):
                    _draw_pptx_text(canvas, shape.text_frame, x, y, w, h, scale)
            except Exception:  # noqa: BLE001 单个形状失败不影响整体
                continue
        return canvas
    except Exception as exc:  # noqa: BLE001 文件损坏/加密
        logger.warning("PPTX 首页渲染失败（回退内嵌图片）: %s: %s", source_abs, exc)
        return None


def render_office_preview(source_abs: str) -> Image.Image | None:
    """渲染 PPT / PPTX 首页图片（公开封装）。

    [新增 2026-10-21] 供「自动运维 → 孤儿文件」审阅预览复用：
    浏览器无法直接预览 PPT，这里沿用宣传物料封面的同一套渲染链路
    （LibreOffice 真渲染 → python-pptx 近似渲染 → 抠首页内嵌图）。
    """
    suffix = os.path.splitext(source_abs)[1].lower()
    if suffix not in {".ppt", ".pptx"}:
        return None
    image = _office_first_page(source_abs)
    if image is None and suffix == ".pptx":
        image = _render_pptx_first_slide(source_abs)
    if image is None and suffix == ".pptx":
        image = _pptx_first_image(source_abs)
    return image


def _ffmpeg_executable() -> str | None:
    """定位 ffmpeg 可执行文件：FFMPEG_PATH > imageio-ffmpeg 自带 > 系统 PATH。"""
    configured = (getattr(settings, "ffmpeg_path", "") or "").strip()
    if configured and os.path.isfile(configured):
        return configured
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.isfile(exe):
            return exe
    except Exception:  # noqa: BLE001 未安装 imageio-ffmpeg：继续找系统 ffmpeg
        pass
    return shutil.which("ffmpeg")


def _run_ffmpeg_frame(exe: str, source_abs: str, seek: str, dest: str) -> bool:
    """调用 ffmpeg 抽一帧；成功返回 True（不抛异常，失败由调用方降级）。"""
    cmd = [
        exe, "-y", "-loglevel", "error",
        # -ss 放在 -i 之前是「快速定位」，大文件也只需读少量数据
        "-ss", seek, "-i", source_abs,
        "-frames:v", "1",
        "-q:v", "3",
        dest,
    ]
    try:
        subprocess.run(cmd, capture_output=True, timeout=60, check=False)
    except Exception as exc:  # noqa: BLE001 超时/权限/进程被杀
        logger.warning("ffmpeg 抽帧异常: %s: %s", source_abs, exc)
        return False
    return os.path.isfile(dest) and os.path.getsize(dest) > 0


def _video_first_frame(source_abs: str) -> Image.Image | None:
    """用 ffmpeg 抽取视频首帧作为封面。

    优先取 0.5s 处（片头常见黑场/白场），失败再退回第 0 帧；
    尺寸统一交给 `_save_cover_image` 缩放，避免 ffmpeg 滤镜表达式在不同平台上的差异。
    """
    exe = _ffmpeg_executable()
    if not exe:
        logger.info("未找到 ffmpeg，视频封面回退为浏览器截帧")
        return None

    with tempfile.TemporaryDirectory(prefix="promo-cover-") as tmp_dir:
        dest = os.path.join(tmp_dir, "frame.jpg")
        if not _run_ffmpeg_frame(exe, source_abs, "0.5", dest) \
                and not _run_ffmpeg_frame(exe, source_abs, "0", dest):
            logger.warning("ffmpeg 未能从视频中抽到帧: %s", source_abs)
            return None
        try:
            with Image.open(dest) as img:
                return img.convert("RGB").copy()
        except Exception as exc:  # noqa: BLE001
            logger.warning("视频首帧解析失败: %s: %s", source_abs, exc)
            return None


def generate_cover(material: PromoMaterial) -> str | None:
    """为可解析的非图片物料生成封面（图片直接用自身缩略图，无需封面）。"""
    if material.file_ext in IMAGE_EXTENSIONS:
        return None
    source = _absolute(material.stored_path)
    if not os.path.isfile(source):
        return None

    image = None
    if material.file_ext == ".pdf":
        image = _pdf_first_page_image(source)
    elif material.file_ext in {".ppt", ".pptx"}:
        # 分级：LibreOffice 真渲染 → python-pptx 近似 → 抠首页内嵌图
        image = _office_first_page(source)
        if image is None and material.file_ext == ".pptx":
            image = _render_pptx_first_slide(source)
        if image is None and material.file_ext == ".pptx":
            image = _pptx_first_image(source)
    elif material.file_ext in VIDEO_EXTENSIONS:
        image = _video_first_frame(source)
    if image is None:
        return None

    relative = cover_path_for(material.stored_path)
    try:
        _save_cover_image(image, _absolute(relative))
        return relative
    except Exception as exc:  # noqa: BLE001 封面失败不影响上传本身
        logger.warning(
            "宣传物料封面生成失败: id=%s path=%s: %s",
            material.id, material.stored_path, exc, exc_info=True,
        )
        return None


def backfill_covers(db: Session) -> int:
    """为历史 PDF / PPTX / 视频物料补生成封面（幂等，启动时调用一次）。

    图片本就用自身缩略图，无需封面；无 ffmpeg 时视频会被跳过，前端仍可截帧兜底。
    """
    from app.models.promo_material import PromoMaterial

    rows = (
        db.query(PromoMaterial)
        .filter(
            PromoMaterial.cover_path.is_(None),
            PromoMaterial.file_ext.in_([".pdf", ".ppt", ".pptx", ".mp4", ".mov", ".webm"]),
        )
        .all()
    )
    generated = 0
    for material in rows:
        relative = generate_cover(material)
        if relative:
            material.cover_path = relative
            generated += 1
    if generated:
        db.commit()
        logger.info("宣传物料封面回填：已为 %d 个 PDF/PPTX 物料生成封面", generated)
    return generated


def save_uploaded_cover(
    db: Session, material: PromoMaterial, content: bytes, operator: str,
) -> str:
    """保存前端上传的封面（视频首帧截图）。"""
    if not content:
        raise HTTPException(status_code=400, detail="封面内容为空")
    if len(content) > COVER_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="封面文件过大（最大 5MB）")
    if detect_image_format(content[:16]) not in ("JPEG", "PNG", "WebP"):
        raise HTTPException(status_code=400, detail="封面仅支持 JPG/PNG/WebP 图片")

    relative = cover_path_for(material.stored_path)
    try:
        with Image.open(io.BytesIO(content)) as img:
            _save_cover_image(img, _absolute(relative))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"封面解析失败：{exc}")

    material.cover_path = relative
    material.updated_by = operator
    material.updated_at = utc_now()
    db.commit()
    db.refresh(material)
    return relative


def has_cover(material: PromoMaterial) -> bool:
    return bool(material.cover_path) and os.path.exists(_absolute(material.cover_path))


# ==================== 水印 ====================

def watermark_path_for(stored_path: str) -> str:
    """水印副本路径：与原图同目录，文件名加 wm_ 前缀、统一 .jpg。"""
    directory = os.path.dirname(stored_path)
    stem = os.path.splitext(os.path.basename(stored_path))[0]
    name = f"{WATERMARK_PREFIX}{stem}.jpg"
    return f"{directory}/{name}" if directory else name


def _draw_watermark(base: Image.Image) -> Image.Image:
    """在图片上平铺斜向的「不可使用」水印，返回新图（不修改入参）。"""
    font_size = max(20, min(base.size) // 14)
    font, supports_cjk = _load_cjk_font(font_size)
    text = _WATERMARK_TEXT if supports_cjk else _WATERMARK_FALLBACK_TEXT

    # 先在 tile 上画一次并旋转，再整幅平铺：斜向重复且间距均匀
    try:
        left, top, right, bottom = font.getbbox(text)
        text_w, text_h = max(1, right - left), max(1, bottom - top)
    except Exception:
        text_w, text_h = font_size * len(text), font_size
    tile = Image.new("RGBA", (text_w * 2 + 40, text_h * 4 + 40), (0, 0, 0, 0))
    ImageDraw.Draw(tile).text(
        ((tile.width - text_w) // 2, (tile.height - text_h) // 2),
        text, font=font, fill=(220, 38, 38, 120),
    )
    tile = tile.rotate(30, expand=True)

    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    for y in range(-tile.height, base.height + tile.height, tile.height):
        for x in range(-tile.width, base.width + tile.width, tile.width):
            layer.paste(tile, (x, y), tile)
    return Image.alpha_composite(base.convert("RGBA"), layer).convert("RGB")


def thumbnail_relative(material: PromoMaterial) -> str | None:
    """列表缩略图路径。

    过期图片返回**带水印**的预览副本（「不可使用」必须在缩略图上可见）；
    其余图片优先用上传时生成的 thumb_ 派生图，缺失时回退原图；
    非图片（PDF / PPTX / 视频）优先用封面图 cover_，没有封面才返回 None
    （前端回退为文件类型图标）。
    """
    if material.is_expired:
        if material.file_ext in IMAGE_EXTENSIONS:
            return ensure_watermark(material) or material.stored_path
        return material.cover_path if has_cover(material) else None
    if material.file_ext in IMAGE_EXTENSIONS:
        thumb = get_thumbnail_path(material.stored_path)
        return thumb if os.path.exists(_absolute(thumb)) else material.stored_path
    return material.cover_path if has_cover(material) else None


def ensure_watermark(material: PromoMaterial) -> str | None:
    """确保过期图片有带水印的预览副本，返回其相对路径（非图片/失败返回 None）。

    惰性生成：标记过期时生成一次；若磁盘被清理过，下次预览会再次补生成。
    """
    if not material or not material.is_expired or material.file_ext not in IMAGE_EXTENSIONS:
        return None
    relative = material.watermark_path or watermark_path_for(material.stored_path)
    absolute = _absolute(relative)
    if os.path.exists(absolute):
        return relative

    source = _absolute(material.stored_path)
    if not os.path.exists(source):
        return None
    try:
        with Image.open(source) as img:
            base = img.convert("RGB")
        # 控制内存与 CPU：过大的原图先等比缩到预览尺寸（与 prev_ 同一口径）
        base.thumbnail((PREVIEW_MAX_SIZE, PREVIEW_MAX_SIZE))
        marked = _draw_watermark(base)
        os.makedirs(os.path.dirname(absolute), exist_ok=True)
        marked.save(absolute, format="JPEG", quality=85, optimize=True)
        return relative
    except Exception as exc:  # noqa: BLE001 水印失败不应阻断预览/下载主流程
        logger.warning(
            "宣传物料水印生成失败（将回退原图预览）: id=%s path=%s: %s",
            material.id, material.stored_path, exc, exc_info=True,
        )
        return None


def _remove_path(relative: str | None) -> None:
    if not relative:
        return
    absolute = _absolute(relative)
    try:
        if os.path.isfile(absolute):
            os.remove(absolute)
    except OSError as exc:  # 磁盘异常不应阻断数据库操作
        logger.warning("删除宣传物料文件失败 %s: %s", relative, exc)


def _remove_material_files(material: PromoMaterial) -> None:
    """删除物料物理文件（含 thumb_ 缩略图、prev_ 预览图与过期水印副本）。"""
    if material.stored_path:
        # delete_file 会连带清理 thumb_ 缩略图与 orig_ 原始副本，避免孤儿文件
        delete_file(material.stored_path)
        _remove_path(preview_path_for(material.stored_path))
        _remove_path(cover_path_for(material.stored_path))
    _remove_path(material.cover_path)
    _remove_path(material.watermark_path)


# ==================== 查询与序列化 ====================

def preview_type(file_ext: str | None) -> str:
    """预览能力：image / video / pdf / none（其余类型仅下载）。"""
    if not file_ext:
        return "none"
    if file_ext in IMAGE_EXTENSIONS:
        return "image"
    if file_ext in VIDEO_EXTENSIONS:
        return "video"
    if file_ext == ".pdf":
        return "pdf"
    return "none"


def media_type(file_ext: str | None) -> str:
    return _MIME_MAP.get(file_ext or "", "application/octet-stream")


def serialize(material: PromoMaterial, *, can_manage: bool, can_download: bool) -> dict:
    return {
        "id": material.id,
        "title": material.title,
        "category": material.category,
        "category_label": CATEGORIES.get(material.category or "other", "其他物料"),
        "description": material.description,
        "file_ext": material.file_ext,
        "file_size": material.file_size,
        "mime_type": material.mime_type,
        # [新增 2026-10-21] 格式标签：历史数据未写入 file_format 时按扩展名兜底推断
        "file_format": material.file_format or detect_format(material.file_ext),
        "file_format_label": format_label(
            material.file_format or detect_format(material.file_ext)
        ),
        "file_ext_label": ext_label(material.file_ext),
        "preview_type": preview_type(material.file_ext),
        # [调整 2026-10-21] 图片有缩略图；PDF/PPTX/视频有封面（cover_）时同样有缩略图
        "has_thumbnail": material.file_ext in IMAGE_EXTENSIONS or has_cover(material),
        "has_cover": has_cover(material),
        "is_expired": bool(material.is_expired),
        "expired_at": material.expired_at.isoformat() if material.expired_at else None,
        "expired_by": material.expired_by,
        # [新增 2026-10-21] 隐藏物料：仅品牌部员工与超管可见（非管理者列表不返回）
        "is_hidden": bool(material.is_hidden),
        "hidden_at": material.hidden_at.isoformat() if material.hidden_at else None,
        "download_count": material.download_count or 0,
        "uploader_id": material.uploader_id,
        "uploader_name": material.uploader_name,
        # 来源：从「文件管理」引用创建时记录源文件 ID（0/None 表示本地上传）
        "source_file_id": material.source_file_id,
        "created_at": material.created_at.isoformat() if material.created_at else None,
        "updated_at": material.updated_at.isoformat() if material.updated_at else None,
        # 前端据此决定按钮显隐 / 置灰（后端仍会独立校验，前端隐藏只是体验层）
        "can_manage": can_manage,
        "can_download": can_download,
        # [新增 2026-10-21] 可直连的静态路径（相对 uploads，前端拼 ?ftoken= 后交给
        # <img>/<video>/<iframe> 原生加载：支持 Range、渐进显示与浏览器缓存）。
        # 仅「未过期且未隐藏」的物料返回；过期/隐藏仍必须走带鉴权的接口，
        # 否则拿到直链即可绕过水印与可见性限制。
        "static_thumb_path": _static_thumb_path(material),
        "static_preview_path": _static_preview_path(material),
        "static_cover_path": _static_cover_path(material),
    }


def _normalize_rel(path: str | None) -> str | None:
    return path.replace("\\", "/") if path else None


def _static_thumb_path(material: PromoMaterial) -> str | None:
    """列表缩略图直连路径（仅未过期、未隐藏的图片）。"""
    if material.is_hidden or material.is_expired:
        return None
    if material.file_ext not in IMAGE_EXTENSIONS:
        # 非图片：有封面就直连封面，否则前端用格式图标
        return _static_cover_path(material)
    thumb = get_thumbnail_path(material.stored_path)
    if os.path.exists(_absolute(thumb)):
        return _normalize_rel(thumb)
    return _normalize_rel(material.stored_path)


def _static_preview_path(material: PromoMaterial) -> str | None:
    """预览直连路径。

    - 图片：prev_ 派生图（缺失时回退原图）；
    - 视频 / PDF：原文件（浏览器原生流式播放，支持拖动进度）。
    """
    if material.is_hidden or material.is_expired:
        return None
    if material.file_ext in IMAGE_EXTENSIONS:
        preview = preview_path_for(material.stored_path)
        if os.path.exists(_absolute(preview)):
            return _normalize_rel(preview)
        return _normalize_rel(material.stored_path)
    if preview_type(material.file_ext) in ("video", "pdf"):
        return _normalize_rel(material.stored_path)
    return None


def _static_cover_path(material: PromoMaterial) -> str | None:
    """封面直连路径（仅未过期、未隐藏且封面存在时）。"""
    if material.is_hidden or material.is_expired or not has_cover(material):
        return None
    return _normalize_rel(material.cover_path)


def get_material(db: Session, material_id: int, *, include_hidden: bool = False) -> PromoMaterial:
    """按 ID 取物料。

    [新增 2026-10-21] `include_hidden=False`（默认）时，已隐藏的物料一律视为不存在：
    非品牌部 / 超管即使拿到 ID 也无法通过详情、预览、缩略图、下载接口访问。
    """
    query = db.query(PromoMaterial).filter(PromoMaterial.id == material_id)
    if not include_hidden:
        query = query.filter(PromoMaterial.is_hidden == False)  # noqa: E712
    material = query.first()
    if material is None:
        raise LookupError("宣传物料不存在或已被删除")
    return material


def list_materials(
    db: Session,
    *,
    category: str | None = None,
    keyword: str | None = None,
    include_expired: bool = True,
    page: int = 1,
    page_size: int = 100,
    can_manage: bool,
) -> dict:
    """物料列表（按上传时间倒序；过期物料默认一并返回并由前端标注）。"""
    query = db.query(PromoMaterial)
    if category and category in CATEGORIES:
        query = query.filter(PromoMaterial.category == category)
    if keyword:
        pattern = f"%{keyword.strip()}%"
        query = query.filter(or_(
            PromoMaterial.title.like(pattern),
            PromoMaterial.description.like(pattern),
        ))
    if not include_expired:
        query = query.filter(PromoMaterial.is_expired == False)  # noqa: E712
    # [新增 2026-10-21] 隐藏物料仅品牌部员工 / 超管可见（非管理者连列表都看不到）
    if not can_manage:
        query = query.filter(PromoMaterial.is_hidden == False)  # noqa: E712

    total = query.count()
    rows = (
        query.order_by(
            PromoMaterial.is_hidden.asc(), PromoMaterial.is_expired.asc(),
            PromoMaterial.created_at.desc(), PromoMaterial.id.desc(),
        )
        .offset(max(0, (page - 1) * page_size))
        .limit(page_size)
        .all()
    )
    items = [
        serialize(
            row,
            can_manage=can_manage,
            # 未过期：所有人可下载；过期：仅管理角色（品牌部 / 超管）可下载
            can_download=(can_manage or not row.is_expired),
        )
        for row in rows
    ]
    return {"items": items, "total": total, "categories": [
        {"value": key, "label": label} for key, label in CATEGORIES.items()
    ]}


# ==================== 修改历史 ====================

def _record_history(
    db: Session, material_id: int, operator: str, summary: str, ip_address: str | None = None,
) -> None:
    """追加一条修改历史（append-only：只增不改，保留「新建」与每次编辑的完整轨迹）。

    写入失败只告警：历史属旁路留痕，不能因为它导致一次成功的编辑回滚。
    """
    try:
        from app.services.audit_service import record_modification
        record_modification(
            db,
            entity_type=HISTORY_ENTITY_TYPE,
            entity_id=str(material_id),
            modified_by=operator,
            change_summary=summary,
            ip_address=ip_address,
        )
    except Exception:  # noqa: BLE001
        logger.warning("宣传物料修改历史写入失败（已忽略）: id=%s", material_id, exc_info=True)


def _describe_changes(
    material: PromoMaterial, *, title: str, category: str, description: str | None,
) -> list[str]:
    """生成字段级变更描述（用于编辑历史的可读摘要）。"""
    parts: list[str] = []
    if title != material.title:
        parts.append(f"名称「{material.title}」→「{title}」")
    if category != material.category:
        old_label = CATEGORIES.get(material.category or "other", "其他物料")
        new_label = CATEGORIES.get(category, "其他物料")
        parts.append(f"分类「{old_label}」→「{new_label}」")
    old_desc = (material.description or "").strip()
    new_desc = (description or "").strip()
    if old_desc != new_desc:
        if new_desc and old_desc:
            parts.append("说明已更新")
        elif new_desc:
            parts.append("补充了说明")
        else:
            parts.append("清空了说明")
    return parts


def list_history(db: Session, material_id: int) -> list[dict]:
    """物料的修改历史（按时间倒序，含新建记录）。"""
    from app.models.audit_log import ModificationHistory

    rows = (
        db.query(ModificationHistory)
        .filter(
            ModificationHistory.entity_type == HISTORY_ENTITY_TYPE,
            ModificationHistory.entity_id == str(material_id),
        )
        .order_by(ModificationHistory.modified_at.desc(), ModificationHistory.id.desc())
        .all()
    )
    if not rows:
        return []

    operator_ids = {row.modified_by for row in rows if row.modified_by}
    name_map = {
        user.employee_id: user.name
        for user in db.query(User).filter(User.employee_id.in_(operator_ids)).all()
    } if operator_ids else {}

    return [
        {
            "id": row.id,
            "summary": row.change_summary or "",
            "operator": row.modified_by,
            "operator_name": name_map.get(row.modified_by) or row.modified_by,
            "at": to_iso_utc(row.modified_at),
        }
        for row in rows
    ]


# ==================== 增删改 ====================

def create_material(
    db: Session,
    user: User,
    *,
    file: UploadFile,
    title: str,
    category: str,
    description: str | None,
) -> PromoMaterial:
    title = (title or "").strip()
    if not title:
        raise ValueError("请填写物料名称")
    if category not in CATEGORIES:
        raise ValueError("物料分类不合法")

    saved = save_promo_file(file)
    material = PromoMaterial(
        title=title[:200],
        category=category,
        description=(description or "").strip() or None,
        stored_path=saved["stored_path"],
        file_ext=saved["file_ext"],
        file_size=saved["file_size"],
        mime_type=saved["mime_type"],
        # 格式标签：上传时即确定（校验阶段已确认真实格式与扩展名一致）
        file_format=detect_format(saved["file_ext"]),
        is_expired=False,
        download_count=0,
        uploader_id=user.employee_id,
        uploader_name=getattr(user, "name", None),
        updated_by=user.employee_id,
        created_at=utc_now(),
        updated_at=utc_now(),
    )
    # [新增 2026-10-21] PDF / PPTX 自动生成封面（视频由前端截帧后单独上传）
    material.cover_path = generate_cover(material)
    db.add(material)
    db.flush()  # 先取到自增 ID，再写「新建」历史
    _record_history(
        db, material.id, user.employee_id,
        f"新建物料：名称「{material.title}」；"
        f"分类「{CATEGORIES.get(material.category, material.category)}」；"
        f"说明{'已填写' if material.description else '未填写'}；"
        f"文件类型 {material.file_ext or '未知'}",
    )
    db.commit()
    db.refresh(material)
    return material


def _build_image_derivatives(absolute_path: str) -> None:
    """为图片补齐 thumb_ 缩略图与 prev_ 预览图（失败仅告警，不阻断主流程）。"""
    try:
        generate_thumbnail(absolute_path)
    except Exception as exc:  # noqa: BLE001
        logger.warning("宣传物料缩略图生成失败（将回退原图）: %s: %s", absolute_path, exc)
    try:
        preview_name = f"{PREVIEW_PREFIX}{os.path.splitext(os.path.basename(absolute_path))[0]}.jpg"
        _write_preview_copy(absolute_path, os.path.join(os.path.dirname(absolute_path), preview_name))
    except Exception as exc:  # noqa: BLE001
        logger.warning("宣传物料预览图生成失败（将回退原图）: %s: %s", absolute_path, exc)


def create_from_library(
    db: Session,
    user: User,
    *,
    file_id: int,
    title: str | None,
    category: str,
    description: str | None,
) -> PromoMaterial:
    """[新增 2026-10-21] 从「文件管理」（设计文件库）引用已有文件创建宣传物料。

    设计取舍：物理文件**复制**一份到 uploads/promo，而不是共享同一路径。
    - 文件库有回收站、版本回滚与引用保护，若共享物理文件，任一侧的删除/回滚
      都会悄悄改变另一侧的内容（宣传物料可能突然变成"已删除"或换了版本）；
    - 复制后两侧完全独立：删除文件库源文件不影响已发布的宣传物料，反之亦然。
    源文件 ID 记入 `source_file_id` 便于追溯。
    """
    from app.models.design_file import DesignFile

    source = (
        db.query(DesignFile)
        .filter(DesignFile.id == file_id, DesignFile.is_deleted == False)  # noqa: E712
        .first()
    )
    if source is None:
        raise ValueError("文件管理中的该文件不存在或已被删除")

    ext = (source.file_ext or os.path.splitext(source.stored_path or "")[1]).lower()
    if ext not in PROMO_EXTENSIONS:
        raise ValueError(f"该文件类型（{ext.lstrip('.') or '未知'}）不能作为宣传物料")
    if category not in CATEGORIES:
        raise ValueError("物料分类不合法")

    title = (title or source.name or "").strip()
    if not title:
        raise ValueError("请填写物料名称")

    source_abs = _absolute(source.stored_path)
    if not os.path.isfile(source_abs):
        raise ValueError("源文件在服务器上已丢失，请先在文件管理中重新上传")
    size = os.path.getsize(source_abs)
    if size > PROMO_MAX_FILE_SIZE:
        raise ValueError(f"文件大小超过宣传物料上限（{settings.promo_upload_max_size_mb}MB）")

    timestamp = utc_now().strftime("%Y%m%d_%H%M%S")
    unique_id = uuid.uuid4().hex[:8]
    filename = f"{timestamp}_{unique_id}{ext}"
    save_dir = os.path.join(UPLOAD_ROOT, PROMO_SUBDIR)
    os.makedirs(save_dir, exist_ok=True)
    dest_abs = os.path.join(save_dir, filename)
    shutil.copyfile(source_abs, dest_abs)

    if ext in IMAGE_EXTENSIONS:
        _build_image_derivatives(dest_abs)

    material = PromoMaterial(
        title=title[:200],
        category=category,
        description=(description or "").strip() or None,
        stored_path=f"{PROMO_SUBDIR}/{filename}",
        file_ext=ext,
        file_size=size,
        mime_type=_MIME_MAP.get(ext) or source.mime_type or "application/octet-stream",
        file_format=detect_format(ext),
        is_expired=False,
        is_hidden=False,
        source_file_id=source.id,
        download_count=0,
        uploader_id=user.employee_id,
        uploader_name=getattr(user, "name", None),
        updated_by=user.employee_id,
        created_at=utc_now(),
        updated_at=utc_now(),
    )
    material.cover_path = generate_cover(material)
    db.add(material)
    db.flush()
    _record_history(
        db, material.id, user.employee_id,
        f"新建物料（引用自文件管理 #{source.id}）：名称「{material.title}」；"
        f"分类「{CATEGORIES.get(material.category, material.category)}」；"
        f"文件类型 {material.file_ext or '未知'}",
    )
    db.commit()
    db.refresh(material)
    return material


def update_material(
    db: Session,
    user: User,
    material_id: int,
    *,
    title: str,
    category: str,
    description: str | None,
) -> PromoMaterial:
    # 维护类入口（仅 promo.manage 可调用）：隐藏物料也可编辑
    material = get_material(db, material_id, include_hidden=True)
    title = (title or "").strip()
    if not title:
        raise ValueError("请填写物料名称")
    if category not in CATEGORIES:
        raise ValueError("物料分类不合法")
    new_title = title[:200]
    # [新增 2026-10-21] 先按字段生成差异描述，再落库：编辑是「在原有基础上追加历史」，
    # 而不是把旧记录覆盖掉。
    changes = _describe_changes(material, title=new_title, category=category, description=description)
    material.title = new_title
    material.category = category
    material.description = (description or "").strip() or None
    material.updated_by = user.employee_id
    material.updated_at = utc_now()
    if changes:
        _record_history(db, material.id, user.employee_id, "编辑物料：" + "；".join(changes))
    db.commit()
    db.refresh(material)
    return material


def set_expired(db: Session, user: User, material_id: int, expired: bool) -> PromoMaterial:
    """标记 / 取消「过期物料」。标记时图片立即生成带水印的预览副本。"""
    # 维护类入口（仅 promo.manage 可调用）：隐藏物料也可标记/取消过期
    material = get_material(db, material_id, include_hidden=True)
    changed = bool(material.is_expired) != bool(expired)
    material.is_expired = bool(expired)
    material.updated_by = user.employee_id
    material.updated_at = utc_now()
    if expired:
        material.expired_at = utc_now()
        material.expired_by = user.employee_id
        watermark = ensure_watermark(material)
        if watermark:
            material.watermark_path = watermark
    else:
        material.expired_at = None
        material.expired_by = None
        # 取消过期后水印副本无意义，删除以免占用磁盘（重新标记会再次生成）
        _remove_path(material.watermark_path)
        material.watermark_path = None
    if changed:
        _record_history(
            db, material.id, user.employee_id,
            "标记为过期物料（不可使用，仅品牌部与超管可下载）" if expired else "取消过期标记（恢复全员可下载）",
        )
    db.commit()
    db.refresh(material)
    return material


def set_hidden(db: Session, user: User, material_id: int, hidden: bool) -> PromoMaterial:
    """隐藏 / 取消隐藏物料。

    隐藏后：仅品牌部员工与超级管理员可见（列表不返回、详情/预览/下载按不存在处理），
    但文件与过期水印副本**均保留**，取消隐藏即恢复原状。
    """
    material = get_material(db, material_id, include_hidden=True)
    changed = bool(material.is_hidden) != bool(hidden)
    material.is_hidden = bool(hidden)
    material.hidden_at = utc_now() if hidden else None
    material.hidden_by = user.employee_id if hidden else None
    material.updated_by = user.employee_id
    material.updated_at = utc_now()
    if changed:
        _record_history(
            db, material.id, user.employee_id,
            "隐藏物料（仅品牌部与超管可见）" if hidden else "取消隐藏（恢复全员可见）",
        )
    db.commit()
    db.refresh(material)
    return material


def delete_material(db: Session, material_id: int) -> None:
    # 维护类入口（仅 promo.manage 可调用）：隐藏物料也可删除
    material = get_material(db, material_id, include_hidden=True)
    _remove_material_files(material)
    # 物料删除后其修改历史已无归属，一并清理避免残留孤儿记录
    from app.models.audit_log import ModificationHistory
    db.query(ModificationHistory).filter(
        ModificationHistory.entity_type == HISTORY_ENTITY_TYPE,
        ModificationHistory.entity_id == str(material_id),
    ).delete(synchronize_session=False)
    db.delete(material)
    db.commit()


def increase_download(db: Session, material: PromoMaterial) -> None:
    material.download_count = (material.download_count or 0) + 1
    db.commit()
