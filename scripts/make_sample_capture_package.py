# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""生成「标识采集包」样例 zip，用于在内网联调/验收采集包导入功能。

采集端（外网 H5）未就绪时，可用本脚本产出与真实包结构完全一致的测试包：
    python scripts/make_sample_capture_package.py --out sample_capture.zip --count 5

生成内容：
    manifest.json       与 H5 导出规范一致（package_version=1）
    images/*.jpg        800x600 白底测试图（内容为标识名称/序号）
    checksums.sha256    逐文件校验
    README.txt          说明

注意：本脚本只依赖 Pillow（后端 requirements 已包含），不连接数据库。
"""

import argparse
import hashlib
import io
import json
import os
import uuid
import zipfile
from datetime import datetime

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # pragma: no cover
    raise SystemExit("需要 Pillow：pip install pillow")

_FONT_CANDIDATES = (
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/System/Library/Fonts/PingFang.ttc",
)


def _load_font(size: int = 48):
    for path in _FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def _render_image(text: str, index: int) -> bytes:
    image = Image.new("RGB", (800, 600), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle([20, 20, 780, 580], outline="#1F4E79", width=6)
    font = _load_font()
    draw.text((60, 220), text, fill="#1F4E79", font=font)
    draw.text((60, 300), f"NO.{index:03d}", fill="#888888", font=_load_font(36))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=80)
    return buffer.getvalue()


def build_package(
    *,
    count: int = 5,
    campus: str = "主院区",
    building: str = "3号楼",
    building_no: str = "",
    floor: str = "F5",
    floor_no: str = "",
    category: str = "门牌",
    category_code: str = "MP",
    material: str = "亚克力",
    size_spec: str = "600×400mm",
    craft: str = "8mm 亚克力激光雕刻 + 咖啡色烤漆 PANTONE 2477C + 文字丝印",
    manufacturer: str = "亚克力制作厂",
    install_date: str = "2026-10-01",
    operator: str = "测试采集员",
    dict_version: str = "",
    start_name: int = 1,
) -> bytes:
    """返回一个可直接导入的采集包 zip 字节流。"""
    records = []
    images = {}

    for offset in range(count):
        index = start_name + offset
        client_uuid = str(uuid.uuid4())
        name = f"测试标识{index:03d}"
        file_name = f"images/{client_uuid}.jpg"
        images[file_name] = _render_image(name, index)
        records.append(
            {
                "client_uuid": client_uuid,
                "collected_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "campus": campus,
                "building": building,
                "building_no": building_no,
                "floor": floor,
                "floor_no": floor_no,
                "name": name,
                "category": category,
                "category_code": category_code,
                "category_type": "标识标牌",
                "zone_type": "楼层导视/宣传",
                "material": material,
                "size_spec": size_spec,
                "craft": craft,
                "manufacturer": manufacturer,
                "install_date": install_date,
                "location_desc": f"走廊第{offset + 1}块",
                "ocr_text": name,
                "ocr_confidence": 0.9,
                "photos": [
                    {"file": file_name, "role": "installation", "bytes": len(images[file_name])}
                ],
            }
        )

    manifest = {
        "package_version": 1,
        "app_version": "sample-generator/1.0",
        "exported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "operator": operator,
        "device_id": "sample-device",
        "dict_version": dict_version,
        "record_count": len(records),
        "image_count": len(images),
        "records": records,
    }

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as zf:
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
        zf.writestr("manifest.json", manifest_bytes)
        for name, data in images.items():
            zf.writestr(name, data)

        checksums = [f"{hashlib.sha256(manifest_bytes).hexdigest()}  manifest.json"]
        for name, data in images.items():
            checksums.append(f"{hashlib.sha256(data).hexdigest()}  {name}")
        zf.writestr("checksums.sha256", "\n".join(checksums) + "\n")
        zf.writestr(
            "README.txt",
            "本文件为 MedPal 标识采集包样例，仅用于内网导入功能联调。\n"
            f"记录数：{len(records)}，图片数：{len(images)}\n",
        )
    return buffer.getvalue()


def main():
    parser = argparse.ArgumentParser(description="生成标识采集包样例 zip")
    parser.add_argument("--out", default="sample_capture.zip", help="输出文件路径")
    parser.add_argument("--count", type=int, default=5, help="记录条数")
    parser.add_argument("--campus", default="主院区")
    parser.add_argument("--building", default="3号楼")
    parser.add_argument("--building-no", default="", help="楼栋编号（如 03，用于改名后按编号对齐）")
    parser.add_argument("--floor", default="F5")
    parser.add_argument("--floor-no", default="", help="楼层编号（如 05 或 B01）")
    parser.add_argument("--category", default="门牌")
    parser.add_argument("--category-code", default="MP")
    parser.add_argument("--material", default="亚克力", help="材质（如 亚克力 / 铝型材）")
    parser.add_argument("--size", default="600×400mm", help="尺寸（如 600×400mm）")
    parser.add_argument("--operator", default="测试采集员")
    parser.add_argument("--dict-version", default="", help="采集端字典版本（留空表示不校验）")
    args = parser.parse_args()

    content = build_package(
        count=args.count, campus=args.campus, building=args.building, floor=args.floor,
        building_no=args.building_no, floor_no=args.floor_no,
        category=args.category, category_code=args.category_code,
        material=args.material, size_spec=args.size,
        operator=args.operator, dict_version=args.dict_version,
    )
    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)
    with open(args.out, "wb") as fp:
        fp.write(content)
    print(f"已生成：{args.out}（{len(content) / 1024:.1f}KB，{args.count} 条记录）")


if __name__ == "__main__":
    main()
