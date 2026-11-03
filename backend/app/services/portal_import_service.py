# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-30] 外网回传包（uplink）预检与导入

链路：外网 Portal 打包 → U 盘 → 内网管理员上传 → 预检（不落库）→ 提交 → 后台串行导入。

关键设计：
  - 整包 SHA256 幂等；同包失败可重试（复用批次行），已成功记录按 external_ref skip；
  - 单条记录一个 SAVEPOINT：附件/照片失败只回滚该条，不拖垮整批；
  - 导入复用 run_serial 全局锁，避免与采集包导入、备份同时抢 SQLite 写锁；
  - 任务只建单（queued），不调状态机、不逐条发通知；
  - 巡检按 inspected_at 判断是否回写 signages.status，维修中不覆盖。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import uuid
import zipfile
from datetime import datetime, timedelta, timezone

from openpyxl import Workbook
from sqlalchemy.orm import Session

from app.config import DATA_ROOT, settings
from app.database import SessionLocal
from app.dependencies import (
    _get_role_dept_scope, get_user_department_scope,
)
from app.models.department import Department
from app.models.portal_sync import (
    PortalBaseline, PortalImportBatch, PortalImportItem, PortalInspectionReview,
)
from app.models.signage import Signage, SignageInspection
from app.models.task import (
    DesignTask, DesignTaskAttachment, DesignTaskMember, DesignTaskTimeline,
    MEMBER_ROLE_APPLICANT, STATUS_CANCELLED, STATUS_QUEUED, TASK_ATTACHMENT_EXTENSIONS,
    TASK_ATTACHMENT_MAX_COUNT, TASK_TYPES,
)
from app.models.user import User
from app.services import package_guard
from app.services.package_guard import PackageError
from app.services.queue_number_service import allocate_queue_no
from app.services.signage_import_service import build_dictionary
from app.services.task_service import TASK_UPLOAD_ROOT
from app.services.task_queue import run_serial
from app.services.upload_service import (
    UPLOAD_ROOT, detect_image_format, generate_thumbnail,
)
from app.utils import beijing_now, to_beijing_date, utc_now

logger = logging.getLogger(__name__)

IMPORT_ROOT = os.path.join(str(DATA_ROOT), "temp_import", "portal")
# 导入报告需要长期保留，放在独立目录，避免被临时文件清理任务删除
REPORT_DIR = os.path.join(str(DATA_ROOT), "portal_reports")
RECEIPT_DIR = os.path.join(str(DATA_ROOT), "portal_receipts")
PREVIEW_TTL_HOURS = 2
MAX_RECORDS = 500
MAX_PHOTO_BYTES = 2 * 1024 * 1024
ALLOWED_RESULTS = {"normal", "damaged", "severely_damaged", "removed"}


class PortalImportError(ValueError):
    """预检/提交参数不合法（对外 400）。"""


# ══════════════════════════════════════════════════════════════════════════
# 工具
# ══════════════════════════════════════════════════════════════════════════

def _ensure_dirs() -> None:
    os.makedirs(IMPORT_ROOT, exist_ok=True)
    os.makedirs(REPORT_DIR, exist_ok=True)


def _preview_path(token: str) -> str:
    return os.path.join(IMPORT_ROOT, f"{token}.zip")


def _meta_path(token: str) -> str:
    return os.path.join(IMPORT_ROOT, f"{token}.json")


def _parse_dt(value) -> datetime | None:
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise PortalImportError(f"时间格式不正确：{value}")
    if parsed.tzinfo:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _parse_date(value) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()[:10]
    try:
        return datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        raise PortalImportError(f"日期格式不正确：{value}")


def _clean(value, limit: int = 500) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text[:limit] if text else None


def _add_item(db: Session, batch_id: int, module: str, ref: str | None,
              key: str | None, action: str, reason: str | None = None) -> None:
    db.add(PortalImportItem(
        batch_id=batch_id, module=module, external_ref=(ref or "")[:64] or None,
        business_key=(key or "")[:100] or None, action=action, reason=(reason or "")[:500] or None,
    ))


def _save_photo(data: bytes, code: str, subdir: str = "inspection") -> str:
    """包内照片落盘：魔数校验 + 缩略图，不依赖 UploadFile。"""
    if not data:
        raise PortalImportError("照片为空")
    if len(data) > MAX_PHOTO_BYTES:
        raise PortalImportError("照片超过 2MB")
    real_format = detect_image_format(data)
    if real_format not in ("JPEG", "PNG", "WebP"):
        raise PortalImportError("照片仅支持 JPG/PNG/WebP")
    ext = {"JPEG": ".jpg", "PNG": ".png", "WebP": ".jpg"}[real_format]
    safe_code = re.sub(r"[^A-Za-z0-9_\-\u4e00-\u9fa5]", "_", code or "photo")[:40]
    filename = f"{safe_code}_{beijing_now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}{ext}"
    directory = os.path.join(UPLOAD_ROOT, subdir)
    os.makedirs(directory, exist_ok=True)
    absolute = os.path.join(directory, filename)
    with open(absolute, "wb") as handle:
        handle.write(data)
    try:
        generate_thumbnail(absolute)
    except Exception:
        logger.warning("[外网导入] 生成缩略图失败（保留原图）: %s", absolute, exc_info=True)
    return f"{subdir}/{filename}"


def _save_attachment(db: Session, task: DesignTask, data: bytes, original_name: str,
                     file_uuid: str, content_type: str | None, uploader: str | None) -> DesignTaskAttachment:
    name = os.path.basename(original_name or "")
    if not name:
        raise PortalImportError("附件文件名为空")
    ext = os.path.splitext(name)[1].lower()
    if ext not in TASK_ATTACHMENT_EXTENSIONS:
        raise PortalImportError(f"不支持的附件类型：{ext}")
    if len(data) > settings.upload_max_size_mb * 1024 * 1024:
        raise PortalImportError(f"附件超过 {settings.upload_max_size_mb}MB")
    if len(task.attachments) >= TASK_ATTACHMENT_MAX_COUNT:
        raise PortalImportError(f"单个任务最多 {TASK_ATTACHMENT_MAX_COUNT} 个附件")

    directory = os.path.join(TASK_UPLOAD_ROOT, str(task.id))
    os.makedirs(directory, exist_ok=True)
    stored_name = f"{int(utc_now().timestamp())}_{uuid.uuid4().hex[:8]}{ext}"
    absolute = os.path.join(directory, stored_name)
    with open(absolute, "wb") as handle:
        handle.write(data)

    record = DesignTaskAttachment(
        task_id=task.id,
        file_name=name[:255],
        file_path=f"/uploads/tasks/{task.id}/{stored_name}",
        file_size=len(data),
        content_type=(content_type or "")[:100] or None,
        uploader_id=None,
        purpose="attachment",
        source="external",
        external_ref=file_uuid[:64],
        sha256=package_guard.sha256_bytes(data),
        external_uploader=(uploader or "")[:100] or None,
        external_visible=False,
    )
    db.add(record)
    db.flush()
    return record


def _get_or_create_task(db: Session, batch: PortalImportBatch, item: dict,
                        options: dict, default_owner: str | None) -> DesignTask:
    external_no = _clean(item.get("external_no"), 64)
    client_uuid = _clean(item.get("client_uuid"), 64)
    if not external_no or not client_uuid:
        raise PortalImportError("需求缺少 external_no / client_uuid")
    title = _clean(item.get("title"), 200)
    if not title:
        raise PortalImportError("需求标题为空")
    task_type = _clean(item.get("task_type"), 20)
    if task_type not in TASK_TYPES:
        raise PortalImportError(f"未知任务类型：{task_type}")

    need_production = bool(item.get("need_production"))
    production_spec = _clean(item.get("production_spec"), 2000)
    if need_production and not production_spec:
        raise PortalImportError("需要制作但未填写制作规格")

    submitter = item.get("submitter") or {}
    employee_id = _clean(submitter.get("employee_id"), 20)
    submitter_account = _clean(submitter.get("account"), 64) or "unknown"
    display_name = _clean(submitter.get("display_name"), 50) or submitter_account

    owner_id = default_owner
    if options.get("owner_mode", "submitter") == "submitter" and employee_id:
        owner_id = employee_id

    submitted_at = _parse_dt(item.get("submitted_at")) or utc_now()
    created_at = submitted_at if options.get("time_mode") == "external" else utc_now()

    task = DesignTask(
        oa_no=external_no,
        queue_no=allocate_queue_no(db),
        title=title,
        requirement=_clean(item.get("requirement"), 5000),
        need_production=need_production,
        production_spec=production_spec if need_production else None,
        applicant_user_id=employee_id or None,
        owner_user_id=owner_id,
        creator_user_id=batch.operator,
        task_type=task_type,
        demand_date=_parse_date(item.get("demand_date")),
        status=STATUS_QUEUED,
        queued_at=created_at,
        created_at=created_at,
        remark=f"外网提交：{display_name}({submitter_account}) {submitted_at.isoformat()}",
        source="external",
        external_ref=client_uuid,
        external_no=external_no,
        external_submitter=f"{display_name}({submitter_account})"[:100],
        external_submitted_at=submitted_at,
        external_visible=True,
    )
    db.add(task)
    db.flush()

    if employee_id:
        db.add(DesignTaskMember(task_id=task.id, user_id=employee_id, member_role=MEMBER_ROLE_APPLICANT))
    db.add(DesignTaskTimeline(
        task_id=task.id, from_status=None, to_status=STATUS_QUEUED,
        operator_id=batch.operator, operator_name="外网导入",
        remark=f"外网提交导入（{display_name}/{submitter_account}，提交时间 {submitted_at.isoformat()}）",
    ))
    db.flush()
    return task


def _find_task_by_ref(db: Session, ref: str) -> DesignTask | None:
    return db.query(DesignTask).filter(DesignTask.oa_no == (ref or "").strip()).first()


# ══════════════════════════════════════════════════════════════════════════
# 预检
# ══════════════════════════════════════════════════════════════════════════

def preview_package(db: Session, path: str, filename: str, operator: str) -> dict:
    _ensure_dirs()
    if not zipfile.is_zipfile(path):
        raise PortalImportError("文件不是合法的 zip 包")
    if os.path.getsize(path) > package_guard.MAX_PACKAGE_BYTES:
        raise PortalImportError("包超过 100MB，请拆分后再上传")

    package_hash = package_guard.sha256_file(path)
    with zipfile.ZipFile(path) as zf:
        try:
            package_guard.assert_safe_zip(zf)
            checksums = package_guard.parse_checksums(zf)
            package_guard.verify_checksums(zf, checksums)
            manifest = package_guard.read_manifest(zf, expected_type="uplink")
            collab = package_guard.read_json(zf, "collab/tasks.json")
            inspection = package_guard.read_json(zf, "inspection/inspections.json")
        except package_guard.PackageError as exc:
            # 统一转成业务异常，路由层返回 400 而不是 500
            raise PortalImportError(str(exc))

        new_tasks = collab.get("new_tasks") or []
        task_files = collab.get("task_files") or []
        inspections = inspection.get("inspections") or []
        out_of_scope = inspection.get("out_of_scope") or []
        total = len(new_tasks) + len(task_files) + len(inspections) + len(out_of_scope)
        if total > MAX_RECORDS:
            raise PortalImportError(f"单包记录过多（{total} 条，上限 {MAX_RECORDS}）")
        if total == 0:
            raise PortalImportError("包内没有可导入的记录")

        duplicate_batch = (
            db.query(PortalImportBatch)
            .filter(PortalImportBatch.package_hash == package_hash)
            .first()
        )
        if duplicate_batch and duplicate_batch.status == "success":
            raise PortalImportError("该包已成功导入过，请勿重复搬运")

        baseline_version = _clean(manifest.get("baseline_version"), 64) or ""
        baseline = (
            db.query(PortalBaseline)
            .filter(PortalBaseline.baseline_version == baseline_version)
            .first()
        ) if baseline_version else None
        stale_days = None
        if baseline and baseline.generated_at:
            stale_days = max((datetime.utcnow() - baseline.generated_at).days, 0)

        dict_version = build_dictionary(db).get("dict_version") or ""
        pkg_dict_version = _clean(manifest.get("dict_version"), 64) or ""

        duplicated_records = 0
        for item in new_tasks:
            ref = _clean(item.get("client_uuid"), 64)
            if ref and db.query(DesignTask.id).filter(DesignTask.external_ref == ref).first():
                duplicated_records += 1
        for item in inspections:
            ref = _clean(item.get("client_uuid"), 64)
            if ref and db.query(SignageInspection.id).filter(SignageInspection.external_ref == ref).first():
                duplicated_records += 1

        unmapped: list[dict] = []
        seen_accounts = set()
        for item in new_tasks + inspections:
            submitter = item.get("submitter") or item.get("inspector") or {}
            account = _clean(submitter.get("account"), 64) or ""
            employee_id = _clean(submitter.get("employee_id"), 20)
            if account in seen_accounts:
                continue
            seen_accounts.add(account)
            user = None
            if employee_id:
                user = db.query(User).filter(User.employee_id == employee_id, User.is_active.is_(True)).first()
            if not user:
                unmapped.append({
                    "account": account,
                    "display_name": _clean(submitter.get("display_name"), 50) or account,
                    "scope": "task" if item in new_tasks else "inspection",
                })

        unknown_signage: dict[str, int] = {}
        dept_denied: list[dict] = []
        for item in inspections + out_of_scope:
            code = _clean(item.get("signage_code"), 50) or ""
            s = db.query(Signage).filter(Signage.code == code).first()
            if not s:
                unknown_signage[code] = unknown_signage.get(code, 0) + 1
                continue
            inspector = item.get("inspector") or {}
            employee_id = _clean(inspector.get("employee_id"), 20)
            user = db.query(User).filter(User.employee_id == employee_id, User.is_active.is_(True)).first() if employee_id else None
            if user and _get_role_dept_scope(user) != "all" and s.department_id:
                allowed = get_user_department_scope(user, db)
                if s.department_id not in allowed:
                    dept_name = db.query(Department.name).filter(Department.id == s.department_id).first()
                    dept_denied.append({
                        "code": code, "employee_id": employee_id,
                        "department": dept_name[0] if dept_name else "",
                    })

        duplicate_package = bool(duplicate_batch and duplicate_batch.status in ("failed", "partial"))
        warnings: list[str] = []
        if stale_days is not None and stale_days > 60:
            warnings.append(f"基线已生成 {stale_days} 天，超过 60 天建议重新下发")
        if pkg_dict_version and dict_version and pkg_dict_version != dict_version:
            warnings.append(f"字典版本不一致（包 {pkg_dict_version} / 内网 {dict_version}）")
        if duplicated_records:
            warnings.append(f"{duplicated_records} 条记录已导入过，提交时将跳过")
        if unmapped:
            warnings.append(f"{len(unmapped)} 个外网账号未映射工号，需求可导入但巡检会失败")
        if unknown_signage:
            warnings.append(f"{len(unknown_signage)} 个标识编码在内网不存在，将进入异常待确认")

        summary = {
            "preview_token": "",
            "package_name": filename,
            "package_type": "uplink",
            "package_hash": package_hash,
            "schema_version": manifest.get("schema_version") or "1.0",
            "baseline_version": baseline_version,
            "base_known": bool(baseline),
            "dict_version": pkg_dict_version,
            "expected_dict_version": dict_version,
            "dict_version_match": (not pkg_dict_version) or pkg_dict_version == dict_version,
            "counts": {
                "new_tasks": len(new_tasks),
                "task_files": sum(len(group.get("files") or []) for group in task_files),
                "inspections": len(inspections),
                "photos": sum(1 for item in inspections + out_of_scope if item.get("photo")),
                "out_of_scope": len(out_of_scope),
            },
            "duplicated_package": duplicate_package,
            "duplicated_records": duplicated_records,
            "unmapped_accounts": unmapped,
            "unknown_signage": [{"code": code, "count": count} for code, count in unknown_signage.items()],
            "dept_denied": dept_denied,
            "stale_baseline_days": stale_days,
            "warnings": warnings,
            "samples": {
                "tasks": [
                    {"external_no": _clean(t.get("external_no"), 64), "title": _clean(t.get("title"), 200)}
                    for t in new_tasks[:5]
                ],
                "inspections": [
                    {"code": _clean(i.get("signage_code"), 50), "result": i.get("result")}
                    for i in inspections[:5]
                ],
            },
        }

    token = uuid.uuid4().hex
    final_path = _preview_path(token)
    shutil.move(path, final_path)
    summary["preview_token"] = token
    meta = {
        "summary": summary,
        "filename": filename,
        "operator": operator,
        "created_at": utc_now().isoformat(),
    }
    with open(_meta_path(token), "w", encoding="utf-8") as handle:
        json.dump(meta, handle, ensure_ascii=False)
    return summary


def _load_preview(token: str) -> dict:
    if not re.match(r"^[a-f0-9]{32}$", token or ""):
        raise PortalImportError("预览标识不正确")
    meta_path = _meta_path(token)
    if not os.path.isfile(meta_path) or not os.path.isfile(_preview_path(token)):
        raise PortalImportError("预览已过期，请重新上传数据包")
    with open(meta_path, encoding="utf-8") as handle:
        meta = json.load(handle)
    created = datetime.fromisoformat(meta.get("created_at"))
    if datetime.utcnow() - created > timedelta(hours=PREVIEW_TTL_HOURS):
        raise PortalImportError("预览已过期，请重新上传数据包")
    return meta


def commit_package(db: Session, token: str, operator: str, options: dict) -> dict:
    meta = _load_preview(token)
    summary = meta.get("summary") or {}
    package_hash = summary.get("package_hash")
    if not package_hash:
        raise PortalImportError("预览信息不完整，请重新上传")

    if not summary.get("dict_version_match") and not options.get("force_dict"):
        raise PortalImportError("字典版本与内网不一致，请先下发最新字典；确认无误可勾选强制导入")

    if summary.get("stale_baseline_days") is not None and summary["stale_baseline_days"] > 180 and not options.get("force_baseline"):
        raise PortalImportError("基线已超过 180 天，请重新生成基线；确认无误可勾选强制导入")

    unmapped_task_accounts = [
        item for item in (summary.get("unmapped_accounts") or [])
        if item.get("scope") == "task"
    ]
    if unmapped_task_accounts and not options.get("default_owner"):
        raise PortalImportError("存在未映射工号的需求提交人，请指定默认负责人")
    if options.get("default_owner"):
        owner = db.query(User).filter(
            User.employee_id == options["default_owner"], User.is_active.is_(True)
        ).first()
        if not owner:
            raise PortalImportError("默认负责人不存在或已停用")
    if options.get("owner_mode") not in ("submitter", "fixed"):
        raise PortalImportError("owner_mode 仅支持 submitter / fixed")
    if options.get("owner_mode") == "fixed" and not options.get("default_owner"):
        raise PortalImportError("统一指派负责人时必须填写默认负责人工号")
    if options.get("time_mode") not in ("import", "external"):
        raise PortalImportError("time_mode 仅支持 import / external")

    batch = (
        db.query(PortalImportBatch)
        .filter(PortalImportBatch.package_hash == package_hash)
        .first()
    )
    if batch:
        if batch.status == "success":
            raise PortalImportError("该包已成功导入过")
        if batch.status == "running":
            raise PortalImportError("该包正在导入中，请稍后")
        if batch.status not in ("failed", "partial", "pending"):
            raise PortalImportError("该包状态不允许重试")
        # 重试前清空上一轮的逐条结果，报告只反映本次执行
        db.query(PortalImportItem).filter(PortalImportItem.batch_id == batch.id).delete(
            synchronize_session=False
        )
        batch.attempt = (batch.attempt or 1) + 1
        batch.status = "pending"
        batch.progress = 0
        batch.error_detail = None
        batch.report_path = None
        batch.receipt_path = None
        batch.total_tasks = summary.get("counts", {}).get("new_tasks", 0)
        batch.created_tasks = 0
        batch.skipped_tasks = 0
        batch.failed_tasks = 0
        batch.total_files = summary.get("counts", {}).get("task_files", 0)
        batch.created_files = 0
        batch.failed_files = 0
        batch.total_inspections = summary.get("counts", {}).get("inspections", 0)
        batch.created_inspections = 0
        batch.skipped_inspections = 0
        batch.failed_inspections = 0
        batch.review_inspections = 0
        batch.finished_at = None
    else:
        batch = PortalImportBatch(
            package_name=meta.get("filename") or "portal_uplink.zip",
            package_type="uplink",
            package_hash=package_hash,
            package_bytes=os.path.getsize(_preview_path(token)),
            schema_version=summary.get("schema_version"),
            baseline_version=summary.get("baseline_version"),
            dict_version=summary.get("dict_version"),
            total_tasks=summary.get("counts", {}).get("new_tasks", 0),
            total_files=summary.get("counts", {}).get("task_files", 0),
            total_inspections=summary.get("counts", {}).get("inspections", 0),
            status="pending",
            operator=operator,
            time_mode=options.get("time_mode", "import"),
            owner_mode=options.get("owner_mode", "submitter"),
            default_owner=options.get("default_owner"),
        )
        db.add(batch)
    db.commit()
    db.refresh(batch)
    return {"batch_id": batch.id, "total": batch.total_tasks + batch.total_inspections}


# ══════════════════════════════════════════════════════════════════════════
# 后台导入
# ══════════════════════════════════════════════════════════════════════════

def run_import_task(batch_id: int, token: str, options: dict) -> None:
    try:
        run_serial(_run_import, batch_id, token, options)
    except Exception as exc:
        # run_serial 已记录完整堆栈，此处只补充批次状态处理，避免同一失败重复告警
        logger.warning("[外网导入] 批次调度失败，标记 failed batch_id=%s: %s", batch_id, exc)
        # 串行锁超时/线程启动失败时，批次必须落 failed，否则会永久停在 pending
        db = SessionLocal()
        try:
            batch = db.query(PortalImportBatch).filter(PortalImportBatch.id == batch_id).first()
            if batch and batch.status in ("pending", "running"):
                batch.status = "failed"
                batch.error_detail = str(exc)[:1000]
                batch.progress = 100
                batch.finished_at = utc_now()
                db.commit()
        except Exception:
            db.rollback()
        finally:
            db.close()


def _run_import(batch_id: int, token: str, options: dict) -> None:
    db = SessionLocal()
    try:
        batch = db.query(PortalImportBatch).filter(PortalImportBatch.id == batch_id).first()
        if not batch:
            return
        batch.status = "running"
        batch.progress = 0
        db.commit()

        with zipfile.ZipFile(_preview_path(token)) as zf:
            collab = package_guard.read_json(zf, "collab/tasks.json")
            inspection = package_guard.read_json(zf, "inspection/inspections.json")
            new_tasks = collab.get("new_tasks") or []
            task_files = collab.get("task_files") or []
            inspections = inspection.get("inspections") or []
            out_of_scope = inspection.get("out_of_scope") or []

            task_map: dict[str, DesignTask] = {}
            for index, item in enumerate(new_tasks):
                ref = _clean(item.get("client_uuid"), 64)
                external_no = _clean(item.get("external_no"), 64)
                if ref and db.query(DesignTask.id).filter(DesignTask.external_ref == ref).first():
                    batch.skipped_tasks += 1
                    _add_item(db, batch.id, "task", ref, external_no, "skipped", "记录已存在")
                    continue
                if external_no and db.query(DesignTask.id).filter(DesignTask.oa_no == external_no).first():
                    batch.failed_tasks += 1
                    _add_item(db, batch.id, "task", ref, external_no, "failed", "需求编号已存在")
                    continue
                try:
                    with db.begin_nested():
                        task = _get_or_create_task(db, batch, item, options, options.get("default_owner"))
                        for attach in item.get("attachments") or []:
                            file_uuid = _clean(attach.get("file_uuid"), 64) or uuid.uuid4().hex
                            arcname = _clean(attach.get("file"), 300)
                            data = zf.read(arcname) if arcname else b""
                            expected = (attach.get("sha256") or "").lower()
                            if expected and package_guard.sha256_bytes(data) != expected:
                                raise PortalImportError(f"附件校验失败：{attach.get('original_name')}")
                            _save_attachment(
                                db, task, data, attach.get("original_name") or "attachment",
                                file_uuid, attach.get("content_type"), task.external_submitter,
                            )
                    task_map[external_no or ""] = task
                    batch.created_tasks += 1
                    _add_item(db, batch.id, "task", ref, external_no, "created")
                except Exception as exc:
                    batch.failed_tasks += 1
                    _add_item(db, batch.id, "task", ref, external_no, "failed", str(exc)[:500])
                    logger.warning("[外网导入] 需求失败 %s: %s", external_no, exc)

                if (index + 1) % 10 == 0:
                    batch.progress = min(90, int((index + 1) / max(len(new_tasks), 1) * 60))
                    db.commit()

            # 交付物回传（针对已有任务）
            for group in task_files:
                ref = _clean(group.get("client_uuid"), 64)
                task_ref = _clean(group.get("task_ref"), 100)
                task = task_map.get(task_ref) or _find_task_by_ref(db, task_ref)
                files = group.get("files") or []
                if not task:
                    batch.failed_files += len(files)
                    _add_item(db, batch.id, "task_file", ref, task_ref, "failed", "目标任务不存在")
                    continue
                if task.status == STATUS_CANCELLED:
                    batch.failed_files += len(files)
                    _add_item(db, batch.id, "task_file", ref, task_ref, "failed", "目标任务已作废")
                    continue
                try:
                    with db.begin_nested():
                        added = 0
                        for attach in files:
                            file_uuid = _clean(attach.get("file_uuid"), 64) or uuid.uuid4().hex
                            if db.query(DesignTaskAttachment.id).filter(
                                DesignTaskAttachment.external_ref == file_uuid
                            ).first():
                                # 附件级幂等：不计入任务跳过数，避免批次统计口径漂移
                                continue
                            arcname = _clean(attach.get("file"), 300)
                            data = zf.read(arcname) if arcname else b""
                            expected = (attach.get("sha256") or "").lower()
                            if expected and package_guard.sha256_bytes(data) != expected:
                                raise PortalImportError(f"附件校验失败：{attach.get('original_name')}")
                            _save_attachment(
                                db, task, data, attach.get("original_name") or "attachment",
                                file_uuid, attach.get("content_type"),
                                _clean((group.get("submitter") or {}).get("display_name"), 50),
                            )
                            added += 1
                        if added:
                            db.add(DesignTaskTimeline(
                                task_id=task.id, from_status=task.status, to_status=task.status,
                                operator_id=batch.operator, operator_name="外网导入",
                                remark=f"外网回传交付物 {added} 个：{_clean(group.get('note'), 200) or ''}",
                            ))
                    batch.created_files += len(files)
                    _add_item(db, batch.id, "task_file", ref, task_ref, "created")
                except Exception as exc:
                    batch.failed_files += len(files)
                    _add_item(db, batch.id, "task_file", ref, task_ref, "failed", str(exc)[:500])

            # 巡检
            for index, item in enumerate(inspections):
                ref = _clean(item.get("client_uuid"), 64)
                code = _clean(item.get("signage_code"), 50) or ""
                if ref and db.query(SignageInspection.id).filter(SignageInspection.external_ref == ref).first():
                    batch.skipped_inspections += 1
                    _add_item(db, batch.id, "inspection", ref, code, "skipped", "记录已存在")
                    continue
                try:
                    with db.begin_nested():
                        review_reason = _import_inspection(db, batch, item, zf)
                    if review_reason:
                        batch.review_inspections += 1
                        _add_item(db, batch.id, "inspection", ref, code, "review", review_reason)
                    else:
                        batch.created_inspections += 1
                        _add_item(db, batch.id, "inspection", ref, code, "created")
                except Exception as exc:
                    batch.failed_inspections += 1
                    _add_item(db, batch.id, "inspection", ref, code, "failed", str(exc)[:500])
                    logger.warning("[外网导入] 巡检失败 %s: %s", code, exc)

                if (index + 1) % 10 == 0:
                    batch.progress = min(95, 60 + int((index + 1) / max(len(inspections), 1) * 35))
                    db.commit()

            # 异常上报（台账不存在 / 清单外）
            for item in out_of_scope:
                ref = _clean(item.get("client_uuid"), 64)
                code = _clean(item.get("signage_code"), 50) or ""
                if ref and db.query(PortalInspectionReview.id).filter(
                    PortalInspectionReview.external_ref == ref
                ).first():
                    _add_item(db, batch.id, "out_of_scope", ref, code, "skipped", "异常记录已存在")
                    continue
                try:
                    with db.begin_nested():
                        _save_review(db, batch, item, zf, reason="异常上报（未纳入清单）")
                    batch.review_inspections += 1
                    _add_item(db, batch.id, "out_of_scope", ref, code, "review", "异常上报")
                except Exception as exc:
                    batch.failed_inspections += 1
                    _add_item(db, batch.id, "out_of_scope", ref, code, "failed", str(exc)[:500])

        total = (
            batch.created_tasks + batch.skipped_tasks + batch.failed_tasks
            + batch.created_inspections + batch.skipped_inspections + batch.failed_inspections
            + batch.review_inspections + (batch.total_files or 0)
        )
        failed = batch.failed_tasks + batch.failed_inspections + batch.failed_files
        if failed == 0 and batch.review_inspections == 0:
            batch.status = "success"
        elif total > 0 and failed >= total:
            batch.status = "failed"
        else:
            batch.status = "partial"
        batch.progress = 100
        batch.finished_at = utc_now()
        batch.report_path = _build_report(db, batch.id)
        batch.receipt_path = _build_receipt(db, batch)
        db.commit()
        logger.info(
            "[外网导入] 完成 batch=%s 需求 %s/%s/%s 巡检 %s/%s/%s review=%s",
            batch.id, batch.created_tasks, batch.skipped_tasks, batch.failed_tasks,
            batch.created_inspections, batch.skipped_inspections, batch.failed_inspections,
            batch.review_inspections,
        )
    except Exception as exc:
        logger.error("[外网导入] 批次失败 batch_id=%s: %s", batch_id, exc, exc_info=True)
        try:
            batch = db.query(PortalImportBatch).filter(PortalImportBatch.id == batch_id).first()
            if batch:
                batch.status = "failed"
                batch.error_detail = str(exc)[:1000]
                batch.progress = 100
                batch.finished_at = utc_now()
                db.commit()
        except Exception:
            db.rollback()
    finally:
        db.close()


def _import_inspection(db: Session, batch: PortalImportBatch, item: dict,
                       zf: zipfile.ZipFile) -> str | None:
    """返回 None 表示成功；返回字符串表示进入异常待确认。"""
    code = _clean(item.get("signage_code"), 50) or ""
    result = _clean(item.get("result"), 20) or ""
    if result not in ALLOWED_RESULTS:
        raise PortalImportError(f"巡检结果非法：{result}")

    s = db.query(Signage).filter(Signage.code == code).first()
    if not s:
        _save_review(db, batch, item, zf, reason="台账不存在")
        return "台账不存在"
    if s.status == "removed":
        raise PortalImportError("标识已拆除，不接受巡检")

    inspector = item.get("inspector") or {}
    employee_id = _clean(inspector.get("employee_id"), 20)
    user = db.query(User).filter(User.employee_id == employee_id, User.is_active.is_(True)).first() if employee_id else None
    if not user:
        raise PortalImportError("巡检人未映射/未启用内网工号")

    if _get_role_dept_scope(user) != "all" and s.department_id:
        allowed = get_user_department_scope(user, db)
        if s.department_id not in allowed:
            _save_review(db, batch, item, zf, reason="科室越权")
            return "科室越权"

    inspected_at = _parse_dt(item.get("inspected_at")) or utc_now()
    photo_path = None
    photo_arc = _clean(item.get("photo"), 300)
    if photo_arc:
        photo_path = _save_photo(zf.read(photo_arc), code)

    rec = SignageInspection(
        signage_id=s.id,
        inspection_date=to_beijing_date(inspected_at),
        inspector=employee_id,
        result=result,
        notes=_clean(item.get("notes"), 2000),
        photo=photo_path,
        source="external",
        external_ref=_clean(item.get("client_uuid"), 64),
        inspected_at=inspected_at,
        baseline_version=_clean(item.get("baseline_version"), 64),
        device_id=_clean(item.get("device_id"), 64),
        external_account=_clean(inspector.get("account"), 64),
    )
    db.add(rec)
    db.flush()

    # 状态回写：维修中不覆盖；迟到记录只入历史
    if s.status != "repair_in_progress":
        latest = (
            db.query(SignageInspection.inspected_at)
            .filter(
                SignageInspection.signage_id == s.id,
                SignageInspection.inspected_at.isnot(None),
            )
            .order_by(SignageInspection.inspected_at.desc(), SignageInspection.id.desc())
            .first()
        )
        latest_at = latest[0] if latest else None
        if latest_at is None or inspected_at >= latest_at:
            s.status = result
            s.updated_by = employee_id
    return None


def _save_review(db: Session, batch: PortalImportBatch, item: dict,
                 zf: zipfile.ZipFile, reason: str) -> None:
    photo_path = None
    photo_arc = _clean(item.get("photo"), 300)
    if photo_arc:
        try:
            photo_path = _save_photo(zf.read(photo_arc), "review", subdir="inspection/review")
        except Exception:
            logger.warning("[外网导入] 异常巡检照片保存失败，已忽略: %s", photo_arc)
    inspector = item.get("inspector") or {}
    db.add(PortalInspectionReview(
        batch_id=batch.id,
        external_ref=_clean(item.get("client_uuid"), 64),
        signage_code=_clean(item.get("signage_code"), 50),
        baseline_version=_clean(item.get("baseline_version"), 64),
        result=_clean(item.get("result"), 20),
        notes=_clean(item.get("notes"), 2000),
        photo=photo_path,
        inspector=_clean(inspector.get("employee_id"), 20),
        inspected_at=_parse_dt(item.get("inspected_at")),
        device_id=_clean(item.get("device_id"), 64),
        reason=reason,
        status="pending",
    ))


def _build_report(db: Session, batch_id: int) -> str:
    os.makedirs(REPORT_DIR, exist_ok=True)
    path = os.path.join(REPORT_DIR, f"portal_import_{batch_id}.xlsx")
    wb = Workbook()
    ws = wb.active
    ws.title = "导入结果"
    ws.append(["模块", "外网引用", "业务键", "动作", "原因"])
    items = (
        db.query(PortalImportItem)
        .filter(PortalImportItem.batch_id == batch_id)
        .order_by(PortalImportItem.id)
        .all()
    )
    for item in items:
        ws.append([item.module, item.external_ref or "", item.business_key or "", item.action, item.reason or ""])
    wb.save(path)
    return path


# ══════════════════════════════════════════════════════════════════════════
# 批次查询 / 重试恢复
# ══════════════════════════════════════════════════════════════════════════

def _build_receipt(db: Session, batch: PortalImportBatch) -> str | None:
    """生成回执包：逐条成功/失败原因，供外网回写 imported/rejected。"""
    os.makedirs(RECEIPT_DIR, exist_ok=True)
    path = os.path.join(RECEIPT_DIR, f"portal_receipt_{batch.id}.zip")
    items = (
        db.query(PortalImportItem)
        .filter(PortalImportItem.batch_id == batch.id)
        .order_by(PortalImportItem.id)
        .all()
    )
    results = [{
        "module": item.module,
        "external_ref": item.external_ref or "",
        "business_key": item.business_key or "",
        "status": "created" if item.action == "created" else (
            "failed" if item.action in ("failed", "review") else item.action
        ),
        "message": item.reason or "",
    } for item in items]
    manifest = {
        "package_version": 1,
        "schema_version": "1.0",
        "package_type": "receipt",
        "package_id": uuid.uuid4().hex,
        "direction": "internal_to_external",
        "created_at": beijing_now().isoformat(timespec="seconds"),
        "batch_id": batch.id,
        "package_name": batch.package_name,
        "baseline_version": batch.baseline_version or "",
        "counts": {"results": len(results)},
    }
    checksums: dict[str, str] = {}

    # 每次重建，避免追加旧内容
    if os.path.isfile(path):
        os.remove(path)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        def write_in(name: str, payload: dict) -> None:
            raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            zf.writestr(name, raw)
            checksums[name] = hashlib.sha256(raw).hexdigest()

        write_in("manifest.json", manifest)
        write_in("results.json", {"batch_id": batch.id, "results": results})
        zf.writestr(
            "checksums.sha256",
            "\n".join(f"{value}  {name}" for name, value in sorted(checksums.items())).encode("utf-8"),
        )
    return path


def get_batch(db: Session, batch_id: int) -> PortalImportBatch | None:
    return db.query(PortalImportBatch).filter(PortalImportBatch.id == batch_id).first()


def list_batches(db: Session, page: int, page_size: int):
    query = db.query(PortalImportBatch).order_by(PortalImportBatch.id.desc())
    total = query.count()
    items = query.offset((page - 1) * page_size).limit(page_size).all()
    return items, total


def recover_interrupted(db: Session) -> int:
    """启动时把 running 超过 30 分钟的批次置 failed，允许重导。"""
    cutoff = datetime.utcnow() - timedelta(minutes=30)
    rows = (
        db.query(PortalImportBatch)
        .filter(
            PortalImportBatch.status.in_(("pending", "running")),
            PortalImportBatch.created_at < cutoff,
        )
        .all()
    )
    for row in rows:
        row.status = "failed"
        row.error_detail = "服务重启中断，请重新上传同一个包重试（已成功记录会自动跳过）"
        row.progress = 100
        row.finished_at = utc_now()
    if rows:
        db.commit()
    return len(rows)
