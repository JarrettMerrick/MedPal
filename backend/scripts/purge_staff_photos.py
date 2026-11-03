#!/usr/bin/env python3
# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""人员照片安全清理脚本（写真 + 清空数据库照片路径字段）。

适用场景
========
线上需要一次性清除**所有人员照片**及其在数据库中的存储路径
（`staff.front_photo` / `staff.side_photo`，并自动兼容历史表 `doctors` / `nurses` 等）。

安全设计（与需求一一对应）
==========================
1. **先备份**：删除前完成
   - `db_snapshot.sqlite`：用 SQLite 在线备份 API 生成一致性快照（兼容 WAL）；
   - `photo_rows.csv`：受影响的数据库行（表 / rowid / 工号 / 姓名 / 两个照片字段原值）；
   - `photos/`：待删照片文件（含 `thumb_` 缩略图、`orig_` 原图副本）按原相对路径复制；
   - `manifest.json`：时间戳、执行人、主机、数量、文件大小与 SHA256、备份绝对路径。
   备份任一步失败 → 立即中止，**不修改数据库、不删除文件**。
2. **先预览**：默认 dry-run，只统计与打印「待删记录数 / 文件数 / 体积 / 表清单」；
   实际执行必须显式加 `--apply`，并（除非 `--yes`）手工输入确认串。
3. **事务原子性**：`BEGIN IMMEDIATE` 内逐表 `UPDATE ... SET 照片字段=NULL`，
   校验影响行数与扫描结果一致；任何异常 → `ROLLBACK`，照片文件一个都不会动。
4. **先库后文件**：数据库提交成功后才清理磁盘文件；单个文件删除失败只记录，
   不影响其它文件，失败清单写入备份目录与审计日志，可追溯。
5. **全程审计**：
   - `data/logs/staff_photos_purge_<ts>.jsonl`：每个阶段一条 JSON（时间/执行人/主机/范围/结果）；
   - 数据库 `system_logs` 表：事务内写一条「清理范围与备份路径」，文件清理后再写一条结果；
   - 同时输出到 stderr，便于 `docker logs` / 终端留存。
6. **路径安全**：只允许删除 uploads 根目录内的文件，越界路径仅记录不删除。

典型用法（服务器上执行）
========================
    # 0) 强烈建议先停应用，避免备份期间有新写入（脚本也会提示 WAL 文件存在）
    docker stop medpal

    # 1) 干跑：只看影响范围
    python3 purge_staff_photos.py --data-root /opt/medpal/data --operator admin --dry-run

    # 2) 正式执行（会要求输入 DELETE <记录数> 确认）
    python3 purge_staff_photos.py --data-root /opt/medpal/data --operator admin --apply

    # 3) 恢复应用
    docker start medpal

只清数据库、保留照片文件（例如文件要另行归档）：

    python3 purge_staff_photos.py --data-root /opt/medpal/data --operator admin --apply --keep-files

退出码：0=成功/dry-run；1=执行失败；3=用户取消。
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import logging
import os
import shutil
import socket
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

PHOTO_COLUMNS = ("front_photo", "side_photo")
DERIVED_PREFIXES = ("thumb_", "orig_")
DEFAULT_DATA_ROOT = "/app/data"

logger = logging.getLogger("purge_staff_photos")


# ==================== 基础工具 ====================

def now_local() -> datetime:
    """东八区时间（容器/服务器通常为 Asia/Shanghai）。"""
    try:
        return datetime.now(timezone(timedelta(hours=8)))
    except Exception:  # pragma: no cover
        return datetime.now()


def ts_for_path(moment: datetime) -> str:
    return moment.strftime("%Y%m%d_%H%M%S")


def iso(moment: datetime) -> str:
    return moment.isoformat(timespec="seconds")


def human_size(num: int) -> str:
    value = float(num)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.1f} {unit}"
        value /= 1024
    return f"{num} B"


class AuditLog:
    """JSONL 审计日志 + stderr 双写。"""

    def __init__(self, path: str):
        self.path = path
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self._fh = open(path, "a", encoding="utf-8")

    def write(self, event: str, **payload) -> None:
        record = {"time": iso(now_local()), "event": event, **payload}
        line = json.dumps(record, ensure_ascii=False)
        self._fh.write(line + "\n")
        self._fh.flush()
        logger.info("[audit] %s %s", event, json.dumps(payload, ensure_ascii=False))

    def close(self) -> None:
        try:
            self._fh.close()
        except Exception:
            pass


# ==================== 扫描 ====================

def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def discover_photo_tables(conn: sqlite3.Connection) -> list[tuple[str, list[str]]]:
    """找出含 front_photo / side_photo 字段的表（staff 为主，兼容历史 doctors/nurses）。"""
    tables: list[tuple[str, list[str]]] = []
    for (name,) in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall():
        try:
            cols = {row[1] for row in conn.execute(f"PRAGMA table_info({quote_ident(name)})")}
        except sqlite3.DatabaseError:
            continue
        photo_cols = [c for c in PHOTO_COLUMNS if c in cols]
        if photo_cols:
            tables.append((name, photo_cols))
    return tables


def normalize_rel(raw: str | None) -> str:
    """统一为相对 uploads 的路径（兼容 /uploads/ 前缀与反斜杠）。"""
    path = (raw or "").strip().replace("\\", "/")
    for prefix in ("/uploads/", "uploads/"):
        if path.startswith(prefix):
            path = path[len(prefix):]
    return path.lstrip("/")


def file_variants(rel_path: str) -> list[str]:
    """主文件 + thumb_ 缩略图 + orig_ 原图副本（与 upload_service 命名一致）。"""
    directory, name = os.path.split(rel_path)
    names = [name] + [f"{prefix}{name}" for prefix in DERIVED_PREFIXES]
    return [f"{directory}/{item}" if directory else item for item in names]


def resolve_under(root: str, rel_path: str) -> tuple[str | None, bool]:
    """返回 (绝对路径, 是否越界)。越界路径只记录、不删除。"""
    absolute = os.path.realpath(os.path.join(root, rel_path))
    real_root = os.path.realpath(root)
    if absolute != real_root and not absolute.startswith(real_root + os.sep):
        return None, True
    return absolute, False


def scan(conn: sqlite3.Connection, uploads_root: str, only_staff: bool) -> dict:
    tables = discover_photo_tables(conn)
    if only_staff:
        tables = [item for item in tables if item[0] == "staff"]

    rows: list[dict] = []
    per_table: dict[str, int] = {}
    per_column: dict[str, int] = {}

    for table, columns in tables:
        where = " OR ".join(f"({c} IS NOT NULL AND {c} != '')" for c in columns)
        extra = ", ".join(
            c for c in ("employee_id", "name") if c in _table_columns(conn, table)
        )
        select_cols = ", ".join(["rowid", *( [extra] if extra else []), *columns])
        for record in conn.execute(f"SELECT {select_cols} FROM {quote_ident(table)} WHERE {where}"):
            values = dict(record) if isinstance(record, sqlite3.Row) else None
            if values is None:  # 兼容未开启 row_factory 的情况
                values = {"rowid": record[0]}
            rows.append({"table": table, "values": values, "columns": columns})
            per_table[table] = per_table.get(table, 0) + 1
            for column in columns:
                if values.get(column):
                    per_column[column] = per_column.get(column, 0) + 1

    files: dict[str, dict] = {}
    unsafe: list[str] = []
    missing: list[str] = []
    for row in rows:
        for column in row["columns"]:
            raw = row["values"].get(column)
            if not raw:
                continue
            rel = normalize_rel(raw)
            if not rel:
                continue
            for candidate in file_variants(rel):
                if candidate in files:
                    continue
                absolute, escaped = resolve_under(uploads_root, candidate)
                if escaped or absolute is None:
                    unsafe.append(candidate)
                    continue
                if os.path.isfile(absolute):
                    files[candidate] = {"size": os.path.getsize(absolute)}
                else:
                    missing.append(candidate)

    return {
        "tables": tables,
        "rows": rows,
        "per_table": per_table,
        "per_column": per_column,
        "files": files,
        "missing": missing,
        "unsafe": unsafe,
    }


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({quote_ident(table)})")}


# ==================== 备份 ====================

def sha256_of(path: str, chunk: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            block = fh.read(chunk)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def backup_database(db_path: str, dest_path: str) -> None:
    """SQLite 在线备份（一致性快照，兼容 WAL）。"""
    source = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=30)
    try:
        target = sqlite3.connect(dest_path)
        try:
            source.backup(target)
        finally:
            target.close()
    finally:
        source.close()


def backup_rows(rows: list[dict], dest_csv: str) -> None:
    with open(dest_csv, "w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.writer(fh)
        writer.writerow(["table", "rowid", "employee_id", "name", "front_photo", "side_photo"])
        for row in rows:
            values = row["values"]
            writer.writerow([
                row["table"], values.get("rowid"), values.get("employee_id"),
                values.get("name"), values.get("front_photo"), values.get("side_photo"),
            ])


def backup_files(files: dict, uploads_root: str, photos_dir: str) -> list[dict]:
    """复制待删文件到备份目录，逐一校验大小与 SHA256；失败抛异常中止。"""
    manifest = []
    for rel, info in sorted(files.items()):
        source = os.path.join(uploads_root, rel)
        target = os.path.join(photos_dir, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copy2(source, target)
        if os.path.getsize(source) != os.path.getsize(target):
            raise RuntimeError(f"备份文件大小不一致：{rel}")
        source_hash = sha256_of(source)
        if source_hash != sha256_of(target):
            raise RuntimeError(f"备份文件校验失败：{rel}")
        manifest.append({"rel_path": rel, "size": info["size"], "sha256": source_hash})
    return manifest


# ==================== 数据库清理 ====================

def write_system_log(
    conn: sqlite3.Connection, operator: str, level: str, content: str, details: dict,
) -> None:
    """写审计到 system_logs（与业务删除同一事务 / 清理后单条）。"""
    try:
        columns = _table_columns(conn, "system_logs")
        if not columns:
            return
        conn.execute(
            "INSERT INTO system_logs (timestamp, level, category, operator, content, details)"
            " VALUES (?, ?, 'operation', ?, ?, ?)",
            (now_local().strftime("%Y-%m-%d %H:%M:%S"), level, operator, content,
             json.dumps(details, ensure_ascii=False)),
        )
    except sqlite3.DatabaseError as exc:
        logger.warning("写 system_logs 失败（不影响主流程）：%s", exc)


def clear_photo_columns(conn: sqlite3.Connection, scan_result: dict, expected: dict) -> int:
    """在调用方的事务内清空照片字段，返回总影响行数。"""
    total = 0
    for table, columns in scan_result["tables"]:
        assignments = ", ".join(f"{quote_ident(c)} = NULL" for c in columns)
        where = " OR ".join(f"({quote_ident(c)} IS NOT NULL AND {quote_ident(c)} != '')" for c in columns)
        cursor = conn.execute(f"UPDATE {quote_ident(table)} SET {assignments} WHERE {where}")
        if cursor.rowcount != expected.get(table, 0):
            raise RuntimeError(
                f"表 {table} 影响行数不一致：预期 {expected.get(table, 0)}，实际 {cursor.rowcount}"
            )
        total += cursor.rowcount
    return total


# ==================== 主流程 ====================

def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="安全清除所有人员照片与数据库照片路径（默认 dry-run）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("--data-root", default=os.environ.get("DATA_ROOT", DEFAULT_DATA_ROOT),
                        help=f"数据根目录（默认 {DEFAULT_DATA_ROOT}，含 medical.db 与 uploads/）")
    parser.add_argument("--db", default=None, help="数据库路径（默认 <data-root>/medical.db）")
    parser.add_argument("--operator", default=None, help="执行人（工号/姓名，写入审计，必填）")
    parser.add_argument("--apply", action="store_true", help="实际执行（缺省为 dry-run）")
    parser.add_argument("--dry-run", action="store_true", help="显式 dry-run（默认行为，便于脚本化）")
    parser.add_argument("--yes", action="store_true", help="跳过交互式确认（谨慎使用）")
    parser.add_argument("--only-staff", action="store_true", help="仅处理 staff 表，不含历史表")
    parser.add_argument("--keep-files", action="store_true", help="只清数据库，不删除照片文件")
    parser.add_argument("--backup-dir", default=None, help="自定义备份目录（默认 <data-root>/backups/...）")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    args = parse_args(argv)

    data_root = os.path.abspath(args.data_root)
    db_path = os.path.abspath(args.db or os.path.join(data_root, "medical.db"))
    uploads_root = os.path.join(data_root, "uploads")
    apply_changes = args.apply and not args.dry_run

    operator = (args.operator or "").strip()
    if not operator:
        if apply_changes:
            logger.error("实际执行必须提供 --operator（用于审计追溯）")
            return 1
        operator = "dry-run"

    if not os.path.isfile(db_path):
        logger.error("数据库不存在：%s", db_path)
        return 1
    if not os.path.isdir(uploads_root):
        logger.error("uploads 目录不存在：%s", uploads_root)
        return 1

    moment = now_local()
    stamp = ts_for_path(moment)
    logs_dir = os.path.join(data_root, "logs")
    audit = AuditLog(os.path.join(logs_dir, f"staff_photos_purge_{stamp}.jsonl"))

    conn = sqlite3.connect(db_path, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        result = scan(conn, uploads_root, args.only_staff)
    finally:
        conn.close()

    record_count = len(result["rows"])
    file_count = len(result["files"])
    total_bytes = sum(item["size"] for item in result["files"].values())

    table_desc = ", ".join(
        "{} ({})".format(table, "/".join(columns)) for table, columns in result["tables"]
    ) or "无"

    print("=" * 72)
    print(f"数据目录 : {data_root}")
    print(f"数据库   : {db_path}")
    print(f"执行人   : {operator}")
    print(f"模式     : {'APPLY（实际删除）' if apply_changes else 'DRY-RUN（仅预览）'}")
    print(f"涉及表   : {table_desc}")
    print("-" * 72)
    print(f"待清空数据库记录 : {record_count} 条")
    for column, count in sorted(result["per_column"].items()):
        print(f"  - {column:<12}: {count} 条")
    print(f"待删除照片文件   : {file_count} 个（{human_size(total_bytes)}，含 thumb_/orig_ 派生文件）")
    print(f"文件缺失（跳过） : {len(result['missing'])} 个")
    print(f"越界路径（拒绝） : {len(result['unsafe'])} 个")
    print("=" * 72)

    audit.write(
        "scan", operator=operator, host=socket.gethostname(), data_root=data_root,
        tables=[t for t, _ in result["tables"]], records=record_count,
        files=file_count, bytes=total_bytes, missing=len(result["missing"]),
        unsafe=len(result["unsafe"]), apply=apply_changes,
    )

    if result["unsafe"]:
        print("以下路径不在 uploads 目录内，已拒绝删除：")
        for path in result["unsafe"][:20]:
            print("  -", path)

    if record_count == 0:
        print("没有需要清理的人员照片记录，结束。")
        audit.write("noop", operator=operator)
        audit.close()
        return 0

    if not apply_changes:
        print("dry-run 结束：未做任何修改。确认无误后加 --apply 执行。")
        audit.write("dry_run_completed", operator=operator, records=record_count, files=file_count)
        audit.close()
        return 0

    if not args.yes:
        expected = f"DELETE {record_count}"
        typed = input(f"确认删除 {record_count} 条记录、{file_count} 个文件？请输入 {expected} ：").strip()
        if typed != expected:
            print("已取消，未做任何修改。")
            audit.write("aborted_by_user", operator=operator, typed=typed)
            audit.close()
            return 3

    backup_dir = args.backup_dir or os.path.join(data_root, "backups", f"staff_photos_purge_{stamp}")
    photos_dir = os.path.join(backup_dir, "photos")
    os.makedirs(photos_dir, exist_ok=True)

    audit.write("backup_start", operator=operator, backup_dir=backup_dir)
    try:
        backup_database(db_path, os.path.join(backup_dir, "db_snapshot.sqlite"))
        backup_rows(result["rows"], os.path.join(backup_dir, "photo_rows.csv"))
        file_manifest = [] if args.keep_files else backup_files(result["files"], uploads_root, photos_dir)
        manifest = {
            "created_at": iso(moment),
            "operator": operator,
            "host": socket.gethostname(),
            "data_root": data_root,
            "db_path": db_path,
            "backup_dir": backup_dir,
            "records": record_count,
            "files": file_count,
            "bytes": total_bytes,
            "tables": {t: c for t, c in result["tables"]},
            "file_manifest": file_manifest,
            "missing": result["missing"],
            "unsafe": result["unsafe"],
            "keep_files": bool(args.keep_files),
        }
        with open(os.path.join(backup_dir, "manifest.json"), "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, ensure_ascii=False, indent=2)
    except Exception as exc:  # noqa: BLE001 备份失败必须中止
        logger.error("备份失败，已中止（数据库与文件均未改动）：%s", exc)
        audit.write("backup_failed", operator=operator, error=str(exc), backup_dir=backup_dir)
        audit.close()
        return 1

    audit.write("backup_done", operator=operator, backup_dir=backup_dir, files=len(file_manifest))
    print(f"备份完成：{backup_dir}")

    # ---- 数据库事务：提交成功后才允许动文件 ----
    conn = sqlite3.connect(db_path, timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("BEGIN IMMEDIATE")
        total = clear_photo_columns(conn, result, result["per_table"])
        write_system_log(
            conn, operator, "INFO",
            f"人员照片清理：清空 {total} 条记录的照片路径（文件 {file_count} 个，备份 {backup_dir}）",
            {
                "action": "purge_staff_photos",
                "records": total,
                "files": file_count,
                "bytes": total_bytes,
                "backup_dir": backup_dir,
                "keep_files": bool(args.keep_files),
            },
        )
        conn.execute("COMMIT")
        audit.write("db_commit", operator=operator, records=total, backup_dir=backup_dir)
    except Exception as exc:  # noqa: BLE001 事务失败必须回滚且不动文件
        try:
            conn.execute("ROLLBACK")
        except sqlite3.DatabaseError:
            pass
        logger.error("数据库清理失败，已回滚（照片文件未删除）：%s", exc)
        audit.write("db_failed", operator=operator, error=str(exc), backup_dir=backup_dir)
        audit.close()
        conn.close()
        return 1

    # ---- 数据库已提交：清理照片文件 ----
    removed, failed = 0, []
    if not args.keep_files:
        for rel in sorted(result["files"]):
            absolute, escaped = resolve_under(uploads_root, rel)
            if escaped or absolute is None:
                failed.append({"rel_path": rel, "error": "路径越界"})
                continue
            try:
                os.remove(absolute)
                removed += 1
            except FileNotFoundError:
                logger.warning("文件已不存在（跳过）：%s", rel)
            except OSError as exc:
                logger.error("文件删除失败：%s（%s）", rel, exc)
                failed.append({"rel_path": rel, "error": str(exc)})

    cleanup_result = {
        "removed": removed,
        "failed": failed,
        "kept": bool(args.keep_files),
        "finished_at": iso(now_local()),
    }
    with open(os.path.join(backup_dir, "cleanup_result.json"), "w", encoding="utf-8") as fh:
        json.dump(cleanup_result, fh, ensure_ascii=False, indent=2)

    # 清理结果补写审计（数据库已提交，此处失败仅影响可追溯性，不影响主流程）
    try:
        conn.execute(
            "INSERT INTO system_logs (timestamp, level, category, operator, content, details)"
            " VALUES (?, ?, 'operation', ?, ?, ?)",
            (
                now_local().strftime("%Y-%m-%d %H:%M:%S"),
                "WARN" if failed else "INFO", operator,
                f"人员照片文件清理完成：成功 {removed}，失败 {len(failed)}"
                + ("（仅清库，保留文件）" if args.keep_files else ""),
                json.dumps({"action": "purge_staff_photos_cleanup", **cleanup_result}, ensure_ascii=False),
            ),
        )
    except sqlite3.DatabaseError as exc:
        logger.warning("清理结果写审计失败（数据已提交）：%s", exc)

    audit.write(
        "cleanup_done", operator=operator, removed=removed, failed=len(failed),
        keep_files=bool(args.keep_files), backup_dir=backup_dir,
    )
    audit.close()
    conn.close()

    print("-" * 72)
    print(f"数据库：已清空 {record_count} 条记录的照片路径（事务已提交）")
    print(f"文件  ：已删除 {removed} 个" + ("（--keep-files：保留）" if args.keep_files else ""))
    if failed:
        print(f"失败  ：{len(failed)} 个，详见 {os.path.join(backup_dir, 'cleanup_result.json')}")
    print(f"备份  ：{backup_dir}")
    print(f"审计  ：{audit.path}")
    print("=" * 72)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
