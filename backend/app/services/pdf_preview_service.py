# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-11-05] PDF 首页截图（制度在线预览用）。

业务背景：制度牌以 PDF 为准后，制度详情页不再展示富文本，而是直接显示
PDF 首页截图（点击可打开完整 PDF）。这里提供「PDF 首页 → JPEG 字节」的渲染，
供制度预览接口调用。

设计约束：
  - 只做渲染，不写磁盘：上传目录已有 thumb_ / orig_ 派生文件，
    再引入 preview_ 会让孤儿文件清理口径变复杂；
  - 用进程内 LRU 缓存（键含 mtime），文件换版本后自动失效，避免重复渲染；
  - PyMuPDF 渲染失败（损坏/加密）返回 None，由调用方降级提示，不影响其它功能。
"""

from __future__ import annotations

import functools
import io
import logging
import os

from PIL import Image

logger = logging.getLogger(__name__)

# 150 DPI 对 A4 约 1240×1754，足够详情页铺满 960px 容器
COVER_DPI = 150
# 单页限宽：避免超大图纸 PDF 渲染出 1 亿像素图片
COVER_MAX_WIDTH = 1600
COVER_QUALITY = 85
# 缓存条数：单条约 200~500KB，32 条约 10~16MB
CACHE_SIZE = 32


@functools.lru_cache(maxsize=CACHE_SIZE)
def _render_cached(absolute_path: str, mtime: float, dpi: int) -> bytes | None:
    """按「路径 + 修改时间 + DPI」缓存渲染结果（mtime 变化即换键）。"""
    try:
        import fitz  # PyMuPDF
    except Exception:  # noqa: BLE001 运行环境未装 PyMuPDF 时不影响其它功能
        logger.warning("[PDF预览] 未安装 PyMuPDF，无法生成首页截图: %s", absolute_path)
        return None

    try:
        with fitz.open(absolute_path) as document:
            if document.page_count <= 0:
                logger.warning("[PDF预览] PDF 无页面: %s", absolute_path)
                return None
            page = document.load_page(0)
            # [修复 2026-11-05] 大画幅 PDF（宣传海报等）按像素上限算缩放：
            # 固定 150 DPI 会把 2 米宽的海报渲染成上亿像素，单页耗时 20s+，
            # 前端等不到结果，表现为「制度内容出不来」。
            rect = page.rect
            zoom = min(dpi / 72.0, COVER_MAX_WIDTH / max(rect.width, 1.0))
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            if image.width > COVER_MAX_WIDTH:
                height = max(1, round(image.height * COVER_MAX_WIDTH / image.width))
                image = image.resize((COVER_MAX_WIDTH, height), Image.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, format="JPEG", quality=COVER_QUALITY, optimize=True)
            return buffer.getvalue()
    except Exception as exc:  # noqa: BLE001 损坏/加密 PDF 不应中断请求
        logger.warning(
            "[PDF预览] 首页渲染失败: path=%s: %s", absolute_path, exc, exc_info=True,
        )
        return None


def render_pdf_first_page_jpeg(absolute_path: str, dpi: int = COVER_DPI) -> bytes | None:
    """渲染 PDF 首页为 JPEG 字节；文件缺失或渲染失败返回 None。"""
    if not absolute_path or not os.path.isfile(absolute_path):
        logger.warning("[PDF预览] 文件不存在: %s", absolute_path)
        return None
    try:
        mtime = os.path.getmtime(absolute_path)
    except OSError as exc:
        logger.warning("[PDF预览] 读取文件时间失败: path=%s: %s", absolute_path, exc)
        return None
    return _render_cached(absolute_path, mtime, dpi)
