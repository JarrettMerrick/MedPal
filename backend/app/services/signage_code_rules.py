# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""标识编码分段规则（方案 C）

格式：{院区代号}-{楼栋2位}-{楼层2位}-{序号3位}，例如 Z-03-05-012。

[新增 2026-10-23] 背景：标识存量盘点规模约 30000 块、19 栋楼、约 122 层，
原编码「院区-分类-楼栋-楼层-序号」在按楼层盘点时无法按位置排序（分类段把楼层打散），
且分类调整会让历史编码语义失真。方案 C 去掉分类段、把位置前置，字符串排序即巡检路线顺序。

本模块只负责**分段解析**，序列号生成与唯一性仍由 signage_service.generate_signage_code 负责。
[约束] 分段规则必须唯一实现，禁止在其它模块重复拼装编码。
"""

import re

from app.models.campus import Campus

# 缺省院区代号：院区未配置 code 且名称为空时使用
DEFAULT_CAMPUS_CODE = "X"
# 楼栋 / 楼层缺失时的占位段（对应「院区级 / 楼栋级」标识）
MISSING_SEGMENT = "00"
# 段内禁止出现的字符：既是编码分隔符，也是文件系统路径分隔/非法字符
_UNSAFE_SEGMENT = re.compile(r'[\\/:*?"<>|\s]+')


def _sanitize(text: str) -> str:
    """清除非数字楼栋名中的路径分隔符与空白，避免编码与落盘目录被污染。"""
    return _UNSAFE_SEGMENT.sub("", text)


def campus_code(db, campus) -> str:
    """院区代号：优先取院区设置中的 code，未配置则取院区名称首字母大写。"""
    if not campus:
        return DEFAULT_CAMPUS_CODE
    campus_obj = db.query(Campus).filter(Campus.name == campus).first()
    if campus_obj and campus_obj.code:
        return _sanitize(str(campus_obj.code).strip().upper()) or DEFAULT_CAMPUS_CODE
    name = str(campus).strip()
    return _sanitize(name[:1].upper()) if name else DEFAULT_CAMPUS_CODE


def building_code(building) -> str:
    """楼栋号：提取编号数字补零至两位（"2号楼"→"02"、"3"→"03"）。

    无数字时保留原文（如「门诊楼」），完全缺失为 "00"。
    """
    if not building:
        return MISSING_SEGMENT
    text = str(building).split("-")[0].strip()
    if not text:
        return MISSING_SEGMENT
    matched = re.search(r"\d+", text)
    if matched:
        return matched.group().zfill(2)
    # 无数字的楼栋名（如「门诊楼」）保留原文，但清除路径分隔符，避免落盘目录被破坏
    return _sanitize(text) or MISSING_SEGMENT


def floor_code(floor) -> str:
    """楼层号：统一解析为两位编号。

    地下层（-1 / B1 / 地下1）→ B01；地上（F3 / 3F / 3）→ 03；缺失为 "00"。
    """
    if not floor:
        return MISSING_SEGMENT
    text = str(floor).strip().upper()
    if not text:
        return MISSING_SEGMENT
    basement = re.match(r"^(?:-|B|地下)\s*(\d+)$", text)
    if basement:
        return f"B{int(basement.group(1)):02d}"
    matched = re.search(r"\d+", text)
    if matched:
        return f"{int(matched.group()):02d}"
    return MISSING_SEGMENT


def build_prefix(db, campus, building, floor) -> str:
    """组装编码前缀（不含序号段）。"""
    return f"{campus_code(db, campus)}-{building_code(building)}-{floor_code(floor)}"
