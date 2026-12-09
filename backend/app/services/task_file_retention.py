# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""被退回设计文件的保留期治理

[新增 2026-11-04] 业务约定（现场确认）：
    - 被退回的设计文件**保留 90 天**：满 90 天后，
        · PDF → 光栅化为首页图片（≤1MB）
        · 图片 → 压缩为 ≤1MB
        · 其他类型（docx/xlsx/zip）无法降质，原样保留
    - 满 **365 天**：删除物理文件与附件记录，**仅保留审核历史**
      （design_file_reviews 中的文件名、轮次、结论、原因、审核人）。

为什么压缩而不是直接删：
    退回件是"设计过程证据"，纠纷时需要能说明当时的稿子长什么样；
    90 天后的关注点只在"画面内容"而非"源文件精度"，故降为 ≤1MB 图片即可。

作业可手动执行（运维页「立即执行」），与定时执行共用同一入口。
"""

import io
import logging
import os
from datetime import timedelta

from PIL import Image
from sqlalchemy.orm import Session

from app.config import DATA_ROOT
from app.utils import utc_now

logger = logging.getLogger(__name__)

# 与 task_service 保持同一口径（此处重复定义避免循环导入）
_PURPOSE_DESIGN_FILE = "design_file"
_REVIEW_REJECTED = "rejected"
COMPRESS_AFTER_DAYS = 90
PURGE_AFTER_DAYS = 365
MAX_BYTES = 1024 * 1024
_PDF_EXT = ".pdf"
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}


def _absolute(attachment_file_path: str) -> str:
    """数据库里的 /uploads/... 访问路径 → 磁盘绝对路径。"""
    rel = (attachment_file_path or "").lstrip("/")
    if rel.startswith("uploads/"):
        rel = rel[len("uploads/"):]
    return os.path.join(str(DATA_ROOT), "uploads", rel.replace("/", os.sep))


def _shrink_image(source: str, target: str) -> bool:
    """把图片压到 ≤1MB（按「降分辨率 + 降质量」组合收敛）。"""
    try:
        image = Image.open(source)
        image = image.convert("RGB")
    except Exception as exc:
        logger.warning("[retention] 图片打开失败 %s: %s", source, exc)
        return False

    width, height = image.size
    for scale in (1.0, 0.85, 0.7, 0.55, 0.4, 0.3, 0.2):
        size = (max(1, int(width * scale)), max(1, int(height * scale)))
        resized = image if scale == 1.0 else image.resize(size, Image.LANCZOS)
        for quality in (85, 75, 65, 55, 45, 35, 25):
            buffer = io.BytesIO()
            resized.save(buffer, format="JPEG", quality=quality, optimize=True)
            if buffer.tell() <= MAX_BYTES:
                with open(target, "wb") as handle:
                    handle.write(buffer.getvalue())
                return True
    return False


def _pdf_to_image(source: str, target: str) -> bool:
    """PDF 首页光栅化为 JPEG，并按 DPI 逐级下调直到 ≤1MB。"""
    try:
        import fitz  # PyMuPDF
    except Exception as exc:  # pragma: no cover - 依赖缺失时降级
        logger.warning("[retention] PyMuPDF 不可用，跳过 PDF 压缩: %s", exc)
        return False

    try:
        document = fitz.open(source)
        if document.page_count == 0:
            document.close()
            return False
        page = document.load_page(0)
        for dpi in (150, 120, 100, 80, 60, 45):
            pixmap = page.get_pixmap(dpi=dpi)
            data = pixmap.tobytes("jpeg")
            if len(data) <= MAX_BYTES:
                with open(target, "wb") as handle:
                    handle.write(data)
                document.close()
                return True
        document.close()
    except Exception as exc:
        logger.warning("[retention] PDF 光栅化失败 %s: %s", source, exc)
        return False
    # 高 DPI 仍超限时，最后用图片压缩兜底
    return _shrink_image(target, target) if os.path.isfile(target) else False


def compress_rejected_design_files(db: Session | None = None) -> dict:
    """满 90 天的退回设计文件：PDF → 图片、图片 → 压缩，均 ≤1MB。"""
    from app.database import SessionLocal
    from app.models.task import DesignTaskAttachment

    owns_session = db is None
    session = db or SessionLocal()
    compressed = skipped = failed = 0
    try:
        deadline = utc_now() - timedelta(days=COMPRESS_AFTER_DAYS)
        rows = (
            session.query(DesignTaskAttachment)
            .filter(
                DesignTaskAttachment.purpose == _PURPOSE_DESIGN_FILE,
                DesignTaskAttachment.review_status == _REVIEW_REJECTED,
                DesignTaskAttachment.rejected_at.isnot(None),
                DesignTaskAttachment.rejected_at <= deadline,
                DesignTaskAttachment.compressed_at.is_(None),
            )
            .all()
        )
        for row in rows:
            source = _absolute(row.file_path)
            if not os.path.isfile(source):
                skipped += 1
                continue
            ext = os.path.splitext(row.file_path or "")[1].lower()
            if ext not in _IMAGE_EXTS and ext != _PDF_EXT:
                # 非图片/PDF：无法降质存储，保留原文件但打标记避免每轮重复扫描
                row.compressed_at = utc_now()
                skipped += 1
                continue

            directory = os.path.dirname(source)
            new_name = f"{os.path.splitext(os.path.basename(source))[0]}_shrunk.jpg"
            target = os.path.join(directory, new_name)
            ok = _pdf_to_image(source, target) if ext == _PDF_EXT else _shrink_image(source, target)
            if not ok:
                failed += 1
                continue

            # 换指针：URL 前缀与磁盘相对路径保持一致
            old_path = row.file_path
            row.file_path = os.path.dirname(old_path).rstrip("/") + "/" + new_name
            row.file_name = os.path.splitext(row.file_name or "file")[0] + ".jpg"
            row.file_size = os.path.getsize(target)
            row.compressed_at = utc_now()
            compressed += 1
            try:
                if os.path.abspath(source) != os.path.abspath(target) and os.path.isfile(source):
                    os.remove(source)
            except OSError as exc:
                logger.warning("[retention] 删除原始退回文件失败（忽略）%s: %s", source, exc)

        session.commit()
        logger.info(
            "[retention] 退回设计文件压缩完成 压缩=%s 跳过=%s 失败=%s", compressed, skipped, failed,
        )
        return {"compressed": compressed, "skipped": skipped, "failed": failed}
    finally:
        if owns_session:
            session.close()


def purge_rejected_design_files(db: Session | None = None) -> dict:
    """满 365 天的退回设计文件：删物理文件与附件记录，保留审核历史。"""
    from app.database import SessionLocal
    from app.models.task import DesignTaskAttachment

    owns_session = db is None
    session = db or SessionLocal()
    purged = failed = 0
    try:
        deadline = utc_now() - timedelta(days=PURGE_AFTER_DAYS)
        rows = (
            session.query(DesignTaskAttachment)
            .filter(
                DesignTaskAttachment.purpose == _PURPOSE_DESIGN_FILE,
                DesignTaskAttachment.review_status == _REVIEW_REJECTED,
                DesignTaskAttachment.rejected_at.isnot(None),
                DesignTaskAttachment.rejected_at <= deadline,
            )
            .all()
        )
        for row in rows:
            path = _absolute(row.file_path)
            try:
                if os.path.isfile(path):
                    os.remove(path)
                # 审核历史（design_file_reviews）保留，仅附件记录消失
                session.delete(row)
                purged += 1
            except Exception as exc:
                failed += 1
                logger.warning("[retention] 清理退回文件失败 id=%s: %s", row.id, exc)

        session.commit()
        logger.info("[retention] 退回设计文件清理完成 删除=%s 失败=%s", purged, failed)
        return {"purged": purged, "failed": failed}
    finally:
        if owns_session:
            session.close()


def run_rejected_design_file_cleanup() -> dict:
    """定时作业入口：先压缩（90 天），再清理（365 天）。"""
    compress_result = compress_rejected_design_files()
    purge_result = purge_rejected_design_files()
    return {**compress_result, **purge_result}
