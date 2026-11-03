# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-23] 标识采集包导入服务

业务链路：外网 H5 采集 → 按「一人一天一包」导出 zip（manifest.json + images/）
→ U 盘摆渡进内网 → 本服务解析、预检、异步入库、挂照片、出结果报告。

设计要点：
  - **预览不落库**：`preview_package` 只做校验与摘要，zip 暂存 2 小时供 commit 复用，
    避免 60MB 的包被上传两次；
  - **幂等**：记录级用 `signages.external_ref`（= client_uuid），整包级用 `file_hash`；
  - **单条失败不影响整批**：每条记录包在 SAVEPOINT 内，失败只回滚该条；
  - **失败可追溯**：逐条结果写入 xlsx 报告，便于回传给采集员补采。
"""

import hashlib
import io
import json
import logging
import os
import re
import uuid
import zipfile
from datetime import date, datetime, timedelta, timezone

from openpyxl import Workbook
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import DATA_ROOT
from app.models.campus import Area, Building, Campus, Floor
from app.models.signage import Signage
from app.models.signage_import import SignageImportBatch
from app.models.signage_settings import SignageCategory, Supplier
from app.services.task_queue import run_serial
from app.utils import utc_now

logger = logging.getLogger(__name__)


def utcnow_naive() -> datetime:
    """当前 UTC 时间（naive），与库内时间字段口径保持一致。"""
    return utc_now()

# ── 采集包约束 ────────────────────────────────────────────────────────────
IMPORT_ROOT = os.path.join(str(DATA_ROOT), "temp_import")
REPORT_DIR = os.path.join(IMPORT_ROOT, "reports")
MAX_PACKAGE_BYTES = 100 * 1024 * 1024        # 单包 100MB（日常约 60MB）
MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024   # 解压后总量上限（防 zip 炸弹）
MAX_ENTRIES = 2000                            # 包内条目数上限
MAX_RECORDS = 500                             # 单包记录数上限
MAX_IMAGE_BYTES = 20 * 1024 * 1024            # 单张图片上限
PREVIEW_TTL_HOURS = 2                         # 预览包保留时长
BATCH_COMMIT_SIZE = 50                        # 每 N 条提交一次，避免大事务锁库

_TOKEN_RE = re.compile(r"^[a-f0-9]{32}$")
_PACKAGE_VERSION = 1

# on_conflict=update 时允许覆盖的字段：只覆盖"现场看得见"的内容字段。
# 刻意排除：
#   - code：编码一经生成永不修改；
#   - status：可能已被内业登记为维修/拆除，不能被一次重复导入覆盖；
#   - validity_*：有效期属于业务决策，不由现场采集决定。
_UPDATE_FIELDS = (
    "name", "category", "category_type", "zone_type", "campus", "building", "floor",
    "area", "location_desc", "display_text_cn", "display_text_en",
    "material", "size_spec", "craft", "manufacturer", "vendor_contact",
    "install_date", "warranty_expire", "oa_number",
)

# 允许从 manifest 写入 signages 的字段（白名单，杜绝未知键导致 Signage(**data) 报错）
_RECORD_FIELDS = (
    "name", "category", "category_type", "zone_type", "campus", "building", "floor",
    "area", "location_desc", "display_text_cn", "display_text_en", "status",
    "material", "size_spec", "craft", "oa_number", "manufacturer", "vendor_contact",
    "install_date", "warranty_expire", "validity_type", "validity_until",
)

# 状态中文 ↔ 英文（与标识导出/导入口径保持一致）
_STATUS_LABELS = {
    "normal": "正常",
    "damaged": "轻微破损",
    "severely_damaged": "严重损坏",
    "repair_in_progress": "维修处理中",
    "removed": "已拆除",
}
_LABEL_TO_STATUS = {v: k for k, v in _STATUS_LABELS.items()}


class PackageError(ValueError):
    """采集包内容不合法（对外返回 400，文案可直接给管理员看）。"""


# ══════════════════════════════════════════════════════════════════════════
# 一、字典
# ══════════════════════════════════════════════════════════════════════════

def _active(rows):
    return [r for r in rows if getattr(r, "is_active", True) is not False]


def _dictionary_payload(db: Session) -> dict:
    """构建采集字典正文（不含时间戳，保证版本号稳定）。"""
    campuses = _active(db.query(Campus).order_by(Campus.name).all())
    buildings = _active(db.query(Building).order_by(Building.building_number).all())
    floors = _active(db.query(Floor).order_by(Floor.floor_number).all())
    areas = _active(db.query(Area).order_by(Area.name).all())
    categories = _active(db.query(SignageCategory).order_by(SignageCategory.name).all())
    # [新增 2026-10-23] 供应商字典：采集端「供应商」下拉以这里为准，
    # 与内网标识表单的供应商选项保持一致（仅制作厂商）。
    suppliers = [
        s for s in _active(db.query(Supplier).order_by(Supplier.name).all())
        if (s.type or "manufacturer") == "manufacturer"
    ]

    building_campus = {b.id: b.campus.name if b.campus else "" for b in buildings}
    floor_building = {f.id: f.building.name if f.building else "" for f in floors}
    floor_number = {f.id: f.floor_number for f in floors}

    return {
        "campuses": [{"name": c.name, "code": c.code or ""} for c in campuses],
        "buildings": [
            {
                "name": b.name,
                "number": b.building_number,
                "campus": building_campus.get(b.id, ""),
            }
            for b in buildings
        ],
        "floors": [
            {
                "building": floor_building.get(f.id, ""),
                "number": f.floor_number,
                "name": f.floor_name or "",
            }
            for f in floors
        ],
        "areas": [
            {
                "building": floor_building.get(a.floor_id, ""),
                "floor": floor_number.get(a.floor_id, ""),
                "name": a.name,
            }
            for a in areas
        ],
        "categories": [
            {
                "name": c.name,
                "code": c.code,
                "color": c.color or "",
                "shape": c.shape or "circle",
            }
            for c in categories
        ],
        # [新增 2026-10-23] 供应商（制作厂商）字典，供采集端下拉选择
        "suppliers": [
            {
                "name": s.name,
                "contact": s.contact_person or "",
                "phone": s.phone or "",
            }
            for s in suppliers
        ],
    }


def _hash_of(payload: dict) -> str:
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]


def build_dictionary(db: Session) -> dict:
    """采集字典（供导出 dict.json 给外网 H5 使用）。"""
    payload = _dictionary_payload(db)
    payload["dict_version"] = _hash_of(payload)
    payload["generated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    return payload


def current_dict_version(db: Session) -> str:
    return _hash_of(_dictionary_payload(db))


def dictionary_sets(db: Session):
    """返回内网当前字典的比对快照。

    返回 5 元组：
      category_names    分类名集合
      floor_pairs       (楼栋名, 楼层号) 组合集合
      category_code_map 分类 code → 当前名称
      building_no_map   楼栋编号 → 当前楼栋名
      floor_no_map      (楼栋编号, 楼层编号) → (当前楼栋名, 当前楼层号)

    [新增 2026-10-23] 后两项用于「改名自动对齐」：采集包里的院区/楼栋/楼层/分类
    都是采集当时的名称快照，内网改名后旧包会因名称对不上而整条失败。
    分类有 code、楼栋有 building_number、楼层有规范化编号，它们比名称稳定，
    因此统一以编号作为跨字典版本的锚点。
    """
    from app.services.signage_code_rules import building_code, floor_code

    category_names = {row[0] for row in db.query(SignageCategory.name).all()}
    category_code_map = {
        (row[0] or "").strip().upper(): row[1]
        for row in db.query(SignageCategory.code, SignageCategory.name).all()
        if row[0]
    }

    floor_pairs: set[tuple[str, str]] = set()
    building_no_map: dict[str, str] = {}
    floor_no_map: dict[tuple[str, str], tuple[str, str]] = {}
    rows = (
        db.query(Building.name, Building.building_number, Floor.floor_number, Floor.floor_name)
        .join(Floor, Floor.building_id == Building.id)
        .all()
    )
    for building_name, building_number, floor_number, _floor_name in rows:
        floor_pairs.add((building_name, floor_number))
        b_code = building_code(building_number)
        f_code = floor_code(floor_number)
        if b_code and b_code != "00":
            building_no_map[b_code] = building_name
        if b_code and f_code and f_code != "00":
            floor_no_map[(b_code, f_code)] = (building_name, floor_number)

    return category_names, floor_pairs, category_code_map, building_no_map, floor_no_map


def resolve_location(
    record: dict,
    floor_pairs: set[tuple[str, str]],
    building_no_map: dict[str, str],
    floor_no_map: dict[tuple[str, str], tuple[str, str]],
) -> tuple[str | None, str | None]:
    """把记录里的楼栋/楼层对齐到内网当前字典，返回 (楼栋名, 楼层号)。

    名称命中直接返回；否则按「楼栋编号 + 楼层编号」反查当前名称，
    以支持楼栋改名、楼层号改写法（F5 → F05）等场景。
    两者都不行时返回 (None, None)，由调用方记为「楼栋/楼层不存在」。
    """
    from app.services.signage_code_rules import building_code, floor_code

    building = (record.get("building") or "").strip()
    floor = (record.get("floor") or "").strip()
    if (building, floor) in floor_pairs:
        return building, floor

    b_code = building_code(record.get("building_no") or building)
    f_code = floor_code(record.get("floor_no") or floor)

    mapped = floor_no_map.get((b_code, f_code))
    if mapped:
        return mapped
    # 只改了楼栋名、楼层号未变
    mapped_building = building_no_map.get(b_code)
    if mapped_building and (mapped_building, floor) in floor_pairs:
        return mapped_building, floor
    return None, None


def resolve_category_name(
    record: dict, category_names: set[str], category_code_map: dict[str, str],
) -> str | None:
    """把记录里的分类名对齐到内网当前字典。

    优先按名称精确匹配；匹配不上时退回 category_code（改名场景）；
    两者都不行返回 None，由调用方记为「分类不存在」。
    """
    name = (record.get("category") or "").strip()
    if name in category_names:
        return name
    code = (record.get("category_code") or "").strip().upper()
    if code and code in category_code_map:
        return category_code_map[code]
    return None


# ══════════════════════════════════════════════════════════════════════════
# 二、解析与校验
# ══════════════════════════════════════════════════════════════════════════

def _parse_dt(value):
    """解析 ISO8601 采集时间；带时区的统一转成 naive UTC（与库内时间口径一致）。"""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _parse_date(value):
    if not value:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%Y%m%d"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _clean(value, max_len: int = 500):
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    return text[:max_len]


def _assert_safe_zip(zf: zipfile.ZipFile) -> None:
    infos = zf.infolist()
    if len(infos) > MAX_ENTRIES:
        raise PackageError(f"包内条目过多（{len(infos)}），已拒绝解析")
    total = sum(i.file_size for i in infos)
    if total > MAX_UNCOMPRESSED_BYTES:
        raise PackageError(
            f"解压后总大小超过限制（{total / 1024 / 1024:.0f}MB > 500MB），已拒绝解析"
        )
    for info in infos:
        normalized = info.filename.replace("\\", "/")
        if normalized.startswith("/") or ".." in normalized.split("/"):
            raise PackageError(f"包内存在非法路径：{info.filename}")


def _read_manifest(zf: zipfile.ZipFile) -> dict:
    try:
        raw = zf.read("manifest.json")
    except KeyError:
        raise PackageError("包内缺少 manifest.json，请使用采集端「导出」功能重新生成")
    try:
        manifest = json.loads(raw.decode("utf-8-sig"))
    except Exception:
        raise PackageError("manifest.json 不是合法的 JSON，包可能已损坏")
    if manifest.get("package_version") != _PACKAGE_VERSION:
        raise PackageError(
            f"不支持的采集包版本：{manifest.get('package_version')}（当前支持 {_PACKAGE_VERSION}）"
        )
    records = manifest.get("records")
    if not isinstance(records, list) or not records:
        raise PackageError("manifest.json 中没有记录")
    if len(records) > MAX_RECORDS:
        raise PackageError(f"单包记录数超过上限（{len(records)} > {MAX_RECORDS}），请拆分后再导入")
    return manifest


def _normalize_record(raw: dict, index: int) -> dict:
    """校验并归一化单条记录（不写库）。"""
    if not isinstance(raw, dict):
        raise PackageError("记录格式不正确")
    client_uuid = _clean(raw.get("client_uuid"), 64)
    if not client_uuid:
        raise PackageError("缺少 client_uuid")
    name = _clean(raw.get("name"), 200)
    if not name:
        raise PackageError("名称为必填项")
    category = _clean(raw.get("category"), 50)
    if not category:
        raise PackageError("分类为必填项")

    photos = raw.get("photos") or []
    if not isinstance(photos, list) or not photos:
        raise PackageError("缺少现场照片")
    photo_files = []
    for item in photos:
        file_name = item.get("file") if isinstance(item, dict) else item
        file_name = _clean(file_name, 300)
        if not file_name:
            raise PackageError("照片路径为空")
        if not file_name.replace("\\", "/").startswith("images/"):
            raise PackageError(f"照片路径必须位于 images/ 下：{file_name}")
        photo_files.append(file_name.replace("\\", "/"))

    record = {
        "client_uuid": client_uuid,
        # [新增 2026-10-23] 下面三个编码不写入 signages，仅用于字典改名后的自动对齐
        "category_code": _clean(raw.get("category_code"), 20),
        "building_no": _clean(raw.get("building_no"), 20),
        "floor_no": _clean(raw.get("floor_no"), 20),
        "collected_at": _parse_dt(raw.get("collected_at")),
        "photos": photo_files,
    }
    for field in _RECORD_FIELDS:
        if field in ("install_date", "warranty_expire"):
            record[field] = _parse_date(raw.get(field))
        elif field == "validity_until":
            record[field] = _parse_date(raw.get(field))
        else:
            max_len = 500 if field in ("location_desc", "display_text_cn", "display_text_en", "area") else 200
            record[field] = _clean(raw.get(field), max_len)

    record.setdefault("category_type", None)
    record["category_type"] = record["category_type"] or "标识标牌"
    record["zone_type"] = record["zone_type"] or "楼层导视/宣传"

    status_raw = record.get("status") or "normal"
    if status_raw in _LABEL_TO_STATUS:
        record["status"] = _LABEL_TO_STATUS[status_raw]
    elif status_raw in _STATUS_LABELS:
        record["status"] = status_raw
    else:
        record["status"] = "normal"

    if record["validity_type"] in ("长期", None):
        record["validity_type"] = "long_term"
    elif record["validity_type"] == "临时":
        record["validity_type"] = "temporary"
    elif record["validity_type"] not in ("long_term", "temporary"):
        record["validity_type"] = "long_term"

    return record


def _group_key(record: dict):
    return record.get("building") or "", record.get("floor") or ""


def _floor_stats(db: Session, records: list[dict], campus: str) -> list[dict]:
    """按楼层分组，给出记录数与「预计编码区间」（advisory，最终以入库时为准）。"""
    from app.services.signage_service import generate_signage_code

    groups: dict[tuple, list[dict]] = {}
    for rec in records:
        groups.setdefault(_group_key(rec), []).append(rec)

    stats = []
    for (building, floor), items in groups.items():
        code = generate_signage_code(db, campus, building, floor)
        items[0]["_predicted_code"] = code
        prefix, _, tail = code.rpartition("-")
        start = int(tail) if tail.isdigit() else 1
        stats.append(
            {
                "building": building,
                "floor": floor,
                "count": len(items),
                "existing": db.query(Signage).filter(
                    Signage.campus == campus,
                    Signage.building == building,
                    Signage.floor == floor,
                ).count(),
                "code_range": [code, f"{prefix}-{start + len(items) - 1:03d}"],
            }
        )
    return stats


def _cleanup_expired_previews() -> None:
    """清理超过保留期的预览包（顺带清理报告目录以外的残留）。"""
    if not os.path.isdir(IMPORT_ROOT):
        return
    deadline = utcnow_naive() - timedelta(hours=PREVIEW_TTL_HOURS)
    for name in os.listdir(IMPORT_ROOT):
        path = os.path.join(IMPORT_ROOT, name)
        if not os.path.isfile(path):
            continue
        try:
            mtime = datetime.fromtimestamp(os.path.getmtime(path))
            if mtime < deadline:
                os.remove(path)
        except OSError:
            logger.warning("[标识导入] 清理过期预览包失败: %s", path, exc_info=True)


def preview_package(db: Session, contents: bytes, filename: str, operator: str) -> dict:
    """解析采集包并返回预检摘要；zip 暂存供 commit 复用（不写业务表）。"""
    if len(contents) > MAX_PACKAGE_BYTES:
        raise PackageError(
            f"包体积超过限制（{len(contents) / 1024 / 1024:.1f}MB > 100MB），请按楼层拆分导出"
        )
    if not contents.startswith(b"PK\x03\x04"):
        raise PackageError("文件不是有效的 zip 采集包")

    _cleanup_expired_previews()

    import io

    try:
        zf = zipfile.ZipFile(io.BytesIO(contents))
    except zipfile.BadZipFile:
        raise PackageError("采集包已损坏，无法解析")

    with zf:
        _assert_safe_zip(zf)
        manifest = _read_manifest(zf)

        package_dict_version = _clean(manifest.get("dict_version"), 64) or ""
        expected_version = current_dict_version(db)
        # 未携带版本号（如样例包/手工构造包）不视为不一致，只对"带了且不同"的情况告警，
        # 避免把测试数据误报成字典漂移，反而让管理员忽略真正的版本冲突。
        dict_match = (not package_dict_version) or (package_dict_version == expected_version)

        names = set(n.replace("\\", "/") for n in zf.namelist())
        records: list[dict] = []
        errors: list[str] = []
        missing_images = 0
        image_count = 0
        unknown_categories: set[str] = set()
        unknown_floors: set[str] = set()

        for index, raw in enumerate(manifest["records"]):
            try:
                record = _normalize_record(raw, index)
            except PackageError as exc:
                errors.append(f"第{index + 1}条：{exc}")
                continue
            for photo in record["photos"]:
                image_count += 1
                if photo not in names:
                    missing_images += 1
                else:
                    info = zf.getinfo(photo)
                    if info.file_size > MAX_IMAGE_BYTES:
                        errors.append(f"第{index + 1}条：照片 {photo} 超过 20MB")
            records.append(record)

        if not records:
            raise PackageError("包内没有可用记录：" + "；".join(errors[:3]))

        # 字典一致性：分类必须存在；楼栋 + 楼层组合必须存在（院区级标识允许为空）
        (
            category_names, floor_pairs, category_code_map, building_no_map, floor_no_map,
        ) = dictionary_sets(db)

        # [新增 2026-10-23] 分类 / 楼栋 / 楼层改名自动对齐：
        # 名称对不上时按编码换成当前名称，避免「改个显示名」就让历史采集包整条失败。
        remapped_categories: dict[tuple[str, str], int] = {}
        remapped_locations: dict[tuple[str, str], int] = {}
        for record in records:
            resolved = resolve_category_name(record, category_names, category_code_map)
            if resolved is None:
                unknown_categories.add(record["category"])
            elif resolved != record["category"]:
                key = (record["category"], resolved)
                remapped_categories[key] = remapped_categories.get(key, 0) + 1
                record["category"] = resolved

            building = record.get("building") or ""
            floor = record.get("floor") or ""
            if building and floor and (building, floor) not in floor_pairs:
                new_building, new_floor = resolve_location(
                    record, floor_pairs, building_no_map, floor_no_map,
                )
                if new_building is None:
                    unknown_floors.add(f"{building}/{floor}")
                else:
                    key = (f"{building}/{floor}", f"{new_building}/{new_floor}")
                    remapped_locations[key] = remapped_locations.get(key, 0) + 1
                    record["building"] = new_building
                    record["floor"] = new_floor

        # 记录级幂等预检
        uuids = [r["client_uuid"] for r in records]
        duplicated = 0
        for start in range(0, len(uuids), 500):
            chunk = uuids[start:start + 500]
            duplicated += (
                db.query(Signage.external_ref)
                .filter(Signage.external_ref.in_(chunk))
                .count()
            )

        campus = (records[0].get("campus") or "")
        if not campus:
            first = db.query(Campus).order_by(Campus.id).first()
            campus = first.name if first else ""

        distribution = _floor_stats(db, records, campus)

        # 跨人重复预检：按「楼栋 + 楼层 + 名称」比对台账，以及包内同名重复。
        # 注意：**只提示、不自动跳过** —— 同一楼层本来就可能有多个同名标识
        # （如多个「安全出口」），自动跳过会造成漏录。
        within_package_dupes = 0
        seen_keys: set[tuple[str, str, str]] = set()
        for record in records:
            key = (
                record.get("building") or "",
                record.get("floor") or "",
                (record.get("name") or "").strip(),
            )
            if key in seen_keys:
                within_package_dupes += 1
            else:
                seen_keys.add(key)

        suspected: list[dict] = []
        buildings = {key[0] for key in seen_keys if key[0]}
        if buildings:
            existing_rows = (
                db.query(Signage.name, Signage.building, Signage.floor, Signage.code)
                .filter(Signage.building.in_(buildings))
                .all()
            )
            existing_keys = {
                (row[1] or "", row[2] or "", (row[0] or "").strip()): row[3]
                for row in existing_rows
            }
            for key in seen_keys:
                code = existing_keys.get(key)
                if code:
                    suspected.append(
                        {"name": key[2], "building": key[0], "floor": key[1], "code": code}
                    )

        summary = {
            "package_name": filename,
            "file_hash": hashlib.sha256(contents).hexdigest(),
            "total": len(records),
            "image_count": image_count,
            "missing_images": missing_images,
            "unknown_categories": sorted(unknown_categories),
            "unknown_floors": sorted(unknown_floors),
            # [新增 2026-10-23] 改名自动对齐明细：{from, to, count}
            "remapped_categories": [
                {"from": old, "to": new, "count": count}
                for (old, new), count in remapped_categories.items()
            ],
            "remapped_locations": [
                {"from": old, "to": new, "count": count}
                for (old, new), count in remapped_locations.items()
            ],
            "dict_version": package_dict_version,
            "expected_dict_version": expected_version,
            "dict_version_match": dict_match,
            "duplicated": duplicated,
            "floor_distribution": distribution,
            "samples": [
                {
                    "name": r["name"],
                    "category": r["category"],
                    "material": r.get("material") or "",
                    "size_spec": r.get("size_spec") or "",
                    "building": r.get("building") or "",
                    "floor": r.get("floor") or "",
                    "photo": r["photos"][0],
                }
                for r in records[:5]
            ],
            "record_errors": errors[:20],
            "suspected_duplicates": suspected[:20],
            "suspected_duplicate_count": len(suspected),
            "within_package_duplicates": within_package_dupes,
            "warnings": [],
        }
        if package_dict_version and not dict_match:
            summary["warnings"].append(
                "采集包字典版本与内网不一致，可能导致分类/楼层对不上，请先更新采集端字典"
            )
        if remapped_categories:
            detail = "、".join(f"{old}→{new}（{count} 条）" for (old, new), count in remapped_categories.items())
            summary["warnings"].append(f"已按分类编码自动对齐改名：{detail}")
        if remapped_locations:
            detail = "、".join(f"{old}→{new}（{count} 条）" for (old, new), count in remapped_locations.items())
            summary["warnings"].append(f"已按楼栋/楼层编号自动对齐改名：{detail}")
        if missing_images:
            summary["warnings"].append(f"有 {missing_images} 张照片在包内缺失，相关记录将导入失败")
        if duplicated:
            summary["warnings"].append(f"有 {duplicated} 条记录已存在（将按冲突策略跳过）")
        if suspected:
            summary["warnings"].append(
                f"有 {len(suspected)} 条与本层已录入标识同名，请人工确认是否重复拍摄（系统不会自动跳过）"
            )
        if within_package_dupes:
            summary["warnings"].append(
                f"包内有 {within_package_dupes} 条同名重复记录，请确认是否同一块牌被拍了两次"
            )

        # 暂存 zip，供 commit 复用，避免重复上传
        token = uuid.uuid4().hex
        os.makedirs(IMPORT_ROOT, exist_ok=True)
        with open(os.path.join(IMPORT_ROOT, f"{token}.zip"), "wb") as fp:
            fp.write(contents)
        meta = {
            "token": token,
            "operator": operator,
            "summary": summary,
            "created_at": utcnow_naive().isoformat(),
        }
        with open(os.path.join(IMPORT_ROOT, f"{token}.json"), "w", encoding="utf-8") as fp:
            json.dump(meta, fp, ensure_ascii=False)

        summary["preview_token"] = token
        return summary


# ══════════════════════════════════════════════════════════════════════════
# 三、入库
# ══════════════════════════════════════════════════════════════════════════

def _load_preview(token: str) -> dict:
    if not _TOKEN_RE.match(token or ""):
        raise PackageError("预览标识不合法，请重新上传采集包")
    meta_path = os.path.join(IMPORT_ROOT, f"{token}.json")
    zip_path = os.path.join(IMPORT_ROOT, f"{token}.zip")
    if not os.path.isfile(meta_path) or not os.path.isfile(zip_path):
        raise PackageError("预览已过期，请重新上传采集包")
    try:
        with open(meta_path, "r", encoding="utf-8") as fp:
            return json.load(fp)
    except Exception:
        raise PackageError("预览信息已损坏，请重新上传采集包")


def _save_capture_image(zf: zipfile.ZipFile, entry: str, code: str, building: str,
                        floor: str, index: int) -> str:
    """把包内图片落盘到 signage/{楼栋}/{楼层}/，并生成 480px 缩略图。"""
    from app.services.upload_service import (
        SIGNAGE_THUMB_MAX_WIDTH, UPLOAD_ROOT, convert_to_rgb, detect_image_format,
        generate_thumbnail,
    )
    from app.services.signage_code_rules import building_code, floor_code

    try:
        data = zf.read(entry)
    except KeyError:
        raise PackageError(f"包内缺少照片：{entry}")
    if len(data) > MAX_IMAGE_BYTES:
        raise PackageError(f"照片超过 20MB：{entry}")

    fmt = detect_image_format(data)
    if fmt not in ("JPEG", "PNG", "WebP"):
        raise PackageError(f"照片格式不支持（{fmt or '未知'}）：{entry}")

    ext = {"JPEG": ".jpg", "PNG": ".png", "WebP": ".jpg"}[fmt]
    suffix = "" if index == 0 else f"_{index + 1}"
    filename = f"{code}_installation_{utcnow_naive().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}{suffix}{ext}"

    sub_dir = f"signage/{building_code(building)}/{floor_code(floor)}"
    dir_path = os.path.join(UPLOAD_ROOT, *sub_dir.split("/"))
    os.makedirs(dir_path, exist_ok=True)
    abs_path = os.path.join(dir_path, filename)

    real_root = os.path.realpath(UPLOAD_ROOT)
    real_abs = os.path.realpath(abs_path)
    if real_abs != real_root and not real_abs.startswith(real_root + os.sep):
        raise PackageError("非法的文件保存路径")

    with open(abs_path, "wb") as fp:
        fp.write(data)
    convert_to_rgb(abs_path)
    generate_thumbnail(abs_path, max_width=SIGNAGE_THUMB_MAX_WIDTH)
    return f"{sub_dir}/{filename}"


def _build_signage_data(record: dict, default_campus: str) -> dict:
    data = {}
    for field in _RECORD_FIELDS:
        value = record.get(field)
        if value not in (None, ""):
            data[field] = value
    if not data.get("campus"):
        data["campus"] = default_campus or None
    data["source"] = "field_capture"
    data["external_ref"] = record["client_uuid"]
    data["captured_at"] = record.get("collected_at")
    return data


def _run_import(batch_id: int, token: str, on_conflict: str = "skip") -> None:
    from app.database import SessionLocal
    from app.models.signage import SignagePhoto
    from app.models.signage_import import SignageImportBatch
    from app.services.signage_service import create_signage, update_signage

    db: Session = SessionLocal()
    batch = None
    results: list[dict] = []
    try:
        batch = db.query(SignageImportBatch).filter(SignageImportBatch.id == batch_id).first()
        if not batch:
            return
        batch.status = "running"
        batch.progress = 0
        db.commit()

        meta = _load_preview(token)
        zip_path = os.path.join(IMPORT_ROOT, f"{token}.zip")
        counters = {"created": 0, "updated": 0, "skipped": 0, "failed": 0}

        with zipfile.ZipFile(zip_path) as zf:
            manifest = _read_manifest(zf)
            raw_records = manifest["records"]
            total = len(raw_records)
            default_campus = ""
            for raw in raw_records:
                if raw.get("campus"):
                    default_campus = raw["campus"]
                    break

            # 字典快照：整批只查一次，逐条比对（分类 / 楼栋+楼层）
            (
                category_names, floor_pairs, category_code_map, building_no_map, floor_no_map,
            ) = dictionary_sets(db)

            for index, raw in enumerate(raw_records, start=1):
                try:
                    record = _normalize_record(raw, index - 1)
                    # [新增 2026-10-23] 分类改名时按 code 对齐到当前名称，再判断是否存在
                    resolved_category = resolve_category_name(
                        record, category_names, category_code_map,
                    )
                    if resolved_category is None:
                        code_hint = record.get("category_code") or "无编码"
                        raise PackageError(f"分类不存在：{record['category']}（编码 {code_hint}）")
                    record["category"] = resolved_category
                    record_building = record.get("building") or ""
                    record_floor = record.get("floor") or ""
                    if (
                        record_building and record_floor
                        and (record_building, record_floor) not in floor_pairs
                    ):
                        # [新增 2026-10-23] 楼栋/楼层改名时按编号对齐到当前名称
                        new_building, new_floor = resolve_location(
                            record, floor_pairs, building_no_map, floor_no_map,
                        )
                        if new_building is None:
                            raise PackageError(f"楼栋/楼层不存在：{record_building}/{record_floor}")
                        record["building"], record["floor"] = new_building, new_floor

                    with db.begin_nested():
                        # 记录级幂等：同一 client_uuid 不重复建档
                        existing = (
                            db.query(Signage)
                            .filter(Signage.external_ref == record["client_uuid"])
                            .first()
                        )
                        data = _build_signage_data(record, default_campus)

                        if existing:
                            if on_conflict != "update":
                                raise _SkipRecord("该记录已导入过（client_uuid 重复）")

                            # [P4] 更新模式：只覆盖内容字段，编码 / 状态 / 有效期保持不变
                            update_data = {
                                key: value for key, value in data.items()
                                if key in _UPDATE_FIELDS
                            }
                            update_signage(
                                db, existing.id, update_data, batch.operator,
                                record_history=True,
                            )
                            # 照片是现场证据：已有主图时不替换，避免覆盖内业后续补传的图
                            if not existing.installation_photo and record["photos"]:
                                existing.installation_photo = _save_capture_image(
                                    zf, record["photos"][0], existing.code,
                                    record.get("building") or "", record.get("floor") or "",
                                    0,
                                )
                                reason = "已更新字段并补挂主图"
                            else:
                                reason = "已更新字段（照片未替换）"
                            signage = existing
                            outcome = "updated"
                        else:
                            signage = create_signage(db, data, batch.operator)
                            for photo_index, photo_entry in enumerate(record["photos"]):
                                rel_path = _save_capture_image(
                                    zf, photo_entry, signage.code,
                                    record.get("building") or "", record.get("floor") or "",
                                    photo_index,
                                )
                                if photo_index == 0:
                                    signage.installation_photo = rel_path
                                else:
                                    db.add(
                                        SignagePhoto(
                                            signage_id=signage.id,
                                            photo_type="installation",
                                            photo_url=rel_path,
                                            caption="现场采集补充",
                                            uploaded_by=batch.operator,
                                        )
                                    )
                            db.flush()
                            reason = ""
                            outcome = "created"

                    if outcome == "created":
                        counters["created"] += 1
                        result_label = "成功"
                    else:
                        counters["updated"] += 1
                        result_label = "更新"
                    results.append({
                        "line": index, "code": signage.code, "name": signage.name,
                        "category": signage.category, "building": signage.building or "",
                        "floor": signage.floor or "", "result": result_label, "reason": reason,
                    })
                except _SkipRecord as exc:
                    counters["skipped"] += 1
                    results.append({
                        "line": index, "code": "", "name": _clean(raw.get("name"), 200) or "",
                        "category": _clean(raw.get("category"), 50) or "",
                        "building": _clean(raw.get("building"), 100) or "",
                        "floor": _clean(raw.get("floor"), 20) or "",
                        "result": "跳过", "reason": str(exc),
                    })
                except (PackageError, ValueError) as exc:
                    counters["failed"] += 1
                    results.append({
                        "line": index, "code": "", "name": _clean(raw.get("name"), 200) or "",
                        "category": _clean(raw.get("category"), 50) or "",
                        "building": _clean(raw.get("building"), 100) or "",
                        "floor": _clean(raw.get("floor"), 20) or "",
                        "result": "失败", "reason": str(exc),
                    })
                    logger.warning("[标识导入] 第%s条失败: %s", index, exc)
                except Exception as exc:  # 单条异常不阻断整批
                    counters["failed"] += 1
                    results.append({
                        "line": index, "code": "", "name": _clean(raw.get("name"), 200) or "",
                        "category": _clean(raw.get("category"), 50) or "",
                        "building": _clean(raw.get("building"), 100) or "",
                        "floor": _clean(raw.get("floor"), 20) or "",
                        "result": "失败", "reason": f"数据异常（{exc}）",
                    })
                    logger.warning("[标识导入] 第%s条异常", index, exc_info=True)

                if index % BATCH_COMMIT_SIZE == 0 or index == total:
                    batch.created = counters["created"]
                    batch.updated = counters["updated"]
                    batch.skipped = counters["skipped"]
                    batch.failed = counters["failed"]
                    batch.progress = int(index * 100 / total) if total else 100
                    db.commit()

        report_path = _write_report(batch, results)
        batch.report_path = report_path
        batch.status = "success" if counters["failed"] == 0 else (
            "partial" if (counters["created"] or counters["updated"]) else "failed"
        )
        batch.progress = 100
        batch.finished_at = utcnow_naive()
        db.commit()
        logger.info(
            "[标识导入] 包=%s 总数=%s 新建=%s 更新=%s 跳过=%s 失败=%s",
            batch.package_name, batch.total, counters["created"], counters["updated"],
            counters["skipped"], counters["failed"],
        )
    except Exception as exc:
        db.rollback()
        logger.error("[标识导入] 整包处理失败 batch_id=%s: %s", batch_id, exc, exc_info=True)
        try:
            batch = db.query(SignageImportBatch).filter(SignageImportBatch.id == batch_id).first()
            if batch:
                batch.status = "failed"
                batch.error_detail = str(exc)[:2000]
                batch.finished_at = utcnow_naive()
                db.commit()
        except Exception:
            db.rollback()
    finally:
        # 导入结束后清理预览包，避免 60MB 级文件堆积
        for name in (f"{token}.zip", f"{token}.json"):
            try:
                os.remove(os.path.join(IMPORT_ROOT, name))
            except OSError:
                pass
        db.close()


class _SkipRecord(Exception):
    """记录被跳过（非错误）。"""


def _write_report(batch, results: list[dict]) -> str:
    """生成逐条结果报告（xlsx），文件名带批次号与时间戳。"""
    from app.services.excel_safety import append_safe

    os.makedirs(REPORT_DIR, exist_ok=True)
    stamp = utcnow_naive().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(REPORT_DIR, f"import_{batch.id}_{stamp}.xlsx")

    wb = Workbook()
    ws = wb.active
    ws.title = "导入结果"
    append_safe(ws, ["行号", "标识编码", "名称", "分类", "楼栋", "楼层", "结果", "原因"])
    for row in results:
        append_safe(ws, [
            row["line"], row["code"], row["name"], row["category"],
            row["building"], row["floor"], row["result"], row["reason"],
        ])
    for column, width in zip("ABCDEFGH", (8, 22, 26, 14, 14, 10, 10, 46)):
        ws.column_dimensions[column].width = width
    wb.save(path)
    return path


# ══════════════════════════════════════════════════════════════════════════
# 四、对外入口
# ══════════════════════════════════════════════════════════════════════════

def commit_package(
    db: Session, token: str, operator: str, on_conflict: str = "skip",
    force_dict: bool = False,
) -> dict:
    """凭预览 token 创建导入批次，返回 batch_id（实际入库由后台任务执行）。"""
    from app.models.signage_import import SignageImportBatch

    meta = _load_preview(token)
    summary = meta.get("summary") or {}
    file_hash = summary.get("file_hash")
    if not file_hash:
        raise PackageError("预览信息不完整，请重新上传采集包")

    # [P3] 字典强校验：采集包携带了版本且与内网不一致时拒绝入库，
    # 需管理员显式勾选「强制导入」（force_dict）才放行，避免分类/楼层错配批量写库。
    package_version = summary.get("dict_version") or ""
    if package_version and not summary.get("dict_version_match") and not force_dict:
        raise PackageError(
            "采集包字典版本与内网不一致（采集包 "
            f"{package_version} / 内网 {summary.get('expected_dict_version')}），"
            "请先让采集端导入最新字典；确认无误可勾选「强制导入」"
        )

    if db.query(SignageImportBatch.id).filter(SignageImportBatch.file_hash == file_hash).first():
        raise PackageError("该采集包已导入过，请勿重复搬运")

    batch = SignageImportBatch(
        package_name=summary.get("package_name") or "",
        file_hash=file_hash,
        package_bytes=os.path.getsize(os.path.join(IMPORT_ROOT, f"{token}.zip")),
        total=summary.get("total") or 0,
        status="pending",
        operator=operator,
        progress=0,
    )
    db.add(batch)
    db.commit()
    db.refresh(batch)
    return {"batch_id": batch.id, "total": batch.total}


def run_import_task(batch_id: int, token: str, on_conflict: str = "skip") -> None:
    """后台任务入口：导入任务全局串行，避免 generate_signage_code 竞态。"""
    try:
        run_serial(_run_import, batch_id, token, on_conflict)
    except Exception as exc:
        logger.error("[标识导入] 任务调度失败 batch_id=%s: %s", batch_id, exc, exc_info=True)


def progress_by_floor(db: Session) -> list[dict]:
    """采集进度：按楼栋 + 楼层聚合已录入数量与最近录入时间。

    [P3] 供管理端「采集进度」看板使用，用于判断哪些楼层还没开工 / 是否停滞。
    口径为台账全量（含手工与 Excel 导入），因为现场采集是主要来源，且不需要区分。
    """
    rows = (
        db.query(
            Signage.building,
            Signage.floor,
            func.count(Signage.id),
            func.max(Signage.created_at),
        )
        .group_by(Signage.building, Signage.floor)
        .order_by(Signage.building, Signage.floor)
        .all()
    )
    items = []
    for building, floor, count, last_at in rows:
        items.append(
            {
                "building": building or "",
                "floor": floor or "",
                "count": int(count or 0),
                "last_at": last_at.isoformat() if last_at else None,
            }
        )
    return items


def get_batch(db: Session, batch_id: int):
    from app.models.signage_import import SignageImportBatch

    return db.query(SignageImportBatch).filter(SignageImportBatch.id == batch_id).first()


def list_batches(db: Session, page: int = 1, page_size: int = 20):
    from app.models.signage_import import SignageImportBatch

    query = db.query(SignageImportBatch).order_by(SignageImportBatch.id.desc())
    total = query.count()
    items = query.offset((page - 1) * page_size).limit(page_size).all()
    return items, total


def report_path_of(batch) -> str | None:
    """校验报告路径仍位于报告目录内，防止路径被篡改后读取任意文件。"""
    path = batch.report_path
    if not path:
        return None
    real_root = os.path.realpath(REPORT_DIR)
    real_path = os.path.realpath(path)
    if real_path.startswith(real_root + os.sep) and os.path.isfile(real_path):
        return real_path
    return None
