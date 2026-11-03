# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-30] 数据包安全校验（baseline / uplink / receipt 共用）

从 `signage_import_service` 的采集包校验逻辑抽取而来，统一处理：
  - zip-slip：路径必须落在包内相对目录，禁止绝对路径 / .. / 反斜杠；
  - zip bomb：条目数、单文件与解压总量、压缩比上限；
  - 校验和：checksums.sha256 必须覆盖除自身外的全部文件；
  - 文件名白名单：只允许 ASCII 字母、数字、下划线、点、斜杠、短横线。

不在此模块读写业务库，便于被内网导入与外网基线应用共用。
"""

from __future__ import annotations

import hashlib
import json
import re
import zipfile
from pathlib import PurePosixPath

MAX_PACKAGE_BYTES = 100 * 1024 * 1024        # 单包 100MB
MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024   # 解压后总量 500MB
MAX_ENTRIES = 1000
MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024     # baseline 附件单文件上限
MAX_COMPRESSION_RATIO = 200                   # 压缩比超过 200:1 视为可疑

_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-/]+$")
_CHECKSUM_LINE_RE = re.compile(r"^([a-fA-F0-9]{64})\s{1,2}(.+)$")


class PackageError(ValueError):
    """包内容不合法；对外返回 400，文案可直接展示给管理员。"""


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_archive_name(name: str) -> str:
    """校验包内路径并返回规范化名称。"""
    text = (name or "").replace("\\", "/").strip()
    if not text or text.startswith("/") or text.startswith("../") or "/../" in text:
        raise PackageError(f"包内路径不合法：{name!r}")
    if not _SAFE_NAME_RE.match(text):
        raise PackageError(f"包内文件名只允许 ASCII 字母、数字、下划线、点、短横线与斜杠：{name!r}")
    pure = PurePosixPath(text)
    if any(part in ("", ".", "..") for part in pure.parts):
        raise PackageError(f"包内路径不合法：{name!r}")
    return text


def assert_safe_zip(zf: zipfile.ZipFile) -> list[str]:
    """检查 zip 条目数量、路径、大小与压缩比，返回全部条目名。"""
    infos = zf.infolist()
    if len(infos) > MAX_ENTRIES:
        raise PackageError(f"包内文件过多（{len(infos)} 个，上限 {MAX_ENTRIES}）")

    total_uncompressed = 0
    names: list[str] = []
    for info in infos:
        name = safe_archive_name(info.filename)
        # 目录条目跳过内容检查
        if info.is_dir():
            continue
        if info.file_size > MAX_SINGLE_FILE_BYTES:
            raise PackageError(f"包内单个文件超过 50MB：{name}")
        total_uncompressed += info.file_size
        if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
            raise PackageError("包解压后总量超过 500MB，已拒绝")
        if info.compress_size > 0 and info.file_size / info.compress_size > MAX_COMPRESSION_RATIO:
            raise PackageError(f"包内文件压缩比异常，疑似 zip 炸弹：{name}")
        names.append(name)
    return names


def read_json(zf: zipfile.ZipFile, name: str) -> dict:
    """读取并解析 JSON；缺失或损坏抛出 PackageError。"""
    try:
        raw = zf.read(name)
    except KeyError:
        raise PackageError(f"包内缺少必需文件：{name}")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PackageError(f"{name} 不是合法的 UTF-8 JSON：{exc}")
    if not isinstance(value, dict):
        raise PackageError(f"{name} 顶层必须是对象")
    return value


def parse_checksums(zf: zipfile.ZipFile) -> dict[str, str]:
    """解析 checksums.sha256，返回 路径 → 哈希。"""
    try:
        raw = zf.read("checksums.sha256").decode("utf-8")
    except KeyError:
        raise PackageError("包内缺少 checksums.sha256，拒绝导入")
    except UnicodeDecodeError:
        raise PackageError("checksums.sha256 编码不合法")

    result: dict[str, str] = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        matched = _CHECKSUM_LINE_RE.match(line)
        if not matched:
            raise PackageError(f"checksums.sha256 行格式不正确：{line[:80]}")
        digest, path = matched.group(1).lower(), safe_archive_name(matched.group(2).lstrip("*"))
        result[path] = digest
    if not result:
        raise PackageError("checksums.sha256 为空")
    return result


def verify_checksums(zf: zipfile.ZipFile, checksums: dict[str, str]) -> None:
    """逐文件校验 SHA256；缺失或哈希不符直接拒绝整包。"""
    names = {info.filename for info in zf.infolist() if not info.is_dir()}
    missing = [name for name in checksums if name not in names]
    if missing:
        raise PackageError(f"包内缺少校验文件：{', '.join(missing[:5])}")
    extra = [name for name in names if name not in checksums and name != "checksums.sha256"]
    if extra:
        raise PackageError(f"包内存在未登记校验的文件：{', '.join(extra[:5])}")
    for name, expected in checksums.items():
        actual = sha256_bytes(zf.read(name))
        if actual != expected:
            raise PackageError(f"文件校验失败：{name}")


def read_manifest(zf: zipfile.ZipFile, expected_type: str | None = None) -> dict:
    manifest = read_json(zf, "manifest.json")
    package_type = manifest.get("package_type")
    if expected_type and package_type != expected_type:
        raise PackageError(f"包类型不正确：期望 {expected_type}，实际 {package_type or '未声明'}")
    schema = str(manifest.get("schema_version") or "")
    if schema and not schema.startswith("1."):
        raise PackageError(f"包结构版本不兼容：{schema}（当前支持 1.x）")
    if manifest.get("package_version") not in (1, None):
        raise PackageError(f"包格式版本不兼容：{manifest.get('package_version')}")
    return manifest
