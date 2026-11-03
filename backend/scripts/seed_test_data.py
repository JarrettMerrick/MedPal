#!/usr/bin/env python
# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""补齐测试数据（**非破坏性**、可反复执行）。

与 `seed_demo_data.py` 的分工
=============================
* `seed_demo_data.py`：**清库重建**全套演示数据（--reset 会删除数据库与 uploads），
  适合从零搭演示环境；
* 本脚本：只「补齐缺失项」，**不清库、不删文件**，适合已经用了一段时间、
  只想补测试账号 / 宣传物料 / 公告的本地环境。

生成内容
========
1. 科室：内科、品牌宣传部、采购中心、信息科（已存在则跳过）；
2. 演示账号（口令统一 `MedPal@2026`，must_change_password=False，
   review_status=approved），同时补 `staff` 人员档案：
       900001 张明远  科室管理员（内科）
       900002 李静怡  品牌部员工（品牌宣传部）
       900003 王海涛  采购职能（采购中心）
       900004 陈晓雯  职员（内科）
       900005 赵启帆  员工 + 采购（多角色）
   —— 与 `app/services/demo_accounts.py` 的白名单一一对应，
      补齐后登录页「测试账号快捷登录」即刻出现 6 个入口（含 admin）。
3. 宣传物料：宣传视频 / 折页 PDF / PPT 模板 / Logo / 实景照 / 手册 PDF（按标题幂等补齐），
   其中一条标记为「过期物料」、一条设为「隐藏」，便于验证水印与可见性规则；
4. 制度：分类 + 若干制度正文（按名称幂等）；
5. 标识：分类 / 供应商 / 标识台账（含设计图与安装图，按编码幂等）；
6. 文件管理：若干文件库记录（PDF / AI / 图片 / 压缩包，按名称幂等）；
7. 协作需求：覆盖多种状态的任务与关联人（按需求编号幂等）；
8. 站内信：系统通知 / 群发 / 私发若干条（含未读与星标，按标题幂等）；
9. 系统公告：若干条公告（按标题幂等）。

用法
====
    cd backend
    python scripts/seed_test_data.py            # 只补缺失项
    python scripts/seed_test_data.py --force-promo   # 即使已有物料也再补一套

安全说明
========
* 生产环境（ENVIRONMENT=production）拒绝执行；
* 不会修改已存在账号的密码（避免把真实账号口令改成演示口令）。
"""

from __future__ import annotations

import argparse
import io
import os
import subprocess
import sys
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DEMO_PASSWORD = "MedPal@2026"

# (名称, 分类, 允许工种, 说明)
DEPARTMENTS = [
    ("内科", "临床专科", "doctor,nurse", "呼吸、消化、内分泌等内科常见病诊疗"),
    ("品牌宣传部", "行政科室", "admin", "标识标牌、宣传物料与协作需求归口管理"),
    ("采购中心", "行政科室", "admin", "物资与制作类采购、供应商管理"),
    ("信息科", "行政科室", "admin,technician", "HIS 系统、网络与设备维护"),
]

# (工号, 姓名, 工种, 科室, 角色, 职称, 职务)
DEMO_USERS = [
    ("900001", "张明远", "admin", "内科", ["dept_manager"], "主任医师", "内科主任"),
    ("900002", "李静怡", "admin", "品牌宣传部", ["brand_staff"], "主管", "品牌设计主管"),
    ("900003", "王海涛", "admin", "采购中心", ["purchaser"], "主管", "采购专员"),
    ("900004", "陈晓雯", "admin", "内科", ["employee"], "护师", "科室文员"),
    ("900005", "赵启帆", "doctor", "内科", ["employee", "purchaser"], "医师", "住院医师"),
]

WORK_TYPE_MAP = {"doctor": "doctor", "nurse": "nurse", "technician": "technician", "admin": "admin_user"}


class _FakeUpload:
    """模拟 FastAPI 的 UploadFile（宣传物料服务只需要 filename / file / content_type）。"""

    def __init__(self, filename: str, data: bytes, content_type: str = "application/octet-stream"):
        self.filename = filename
        self.file = io.BytesIO(data)
        self.content_type = content_type


# ==================== 账号 / 人员 ====================

def ensure_departments(db) -> int:
    from app.models.department import Department

    created = 0
    for name, category, work_types, desc in DEPARTMENTS:
        if db.query(Department).filter(Department.name == name).first():
            continue
        db.add(Department(
            name=name, category=category, description=desc,
            allowed_work_types=work_types, updated_by="admin",
        ))
        created += 1
    db.flush()
    return created


def ensure_users(db) -> int:
    from app.models.role import Role
    from app.models.staff import Staff
    from app.models.user import User
    from app.utils import hash_password, utc_now

    role_map = {role.name: role for role in db.query(Role).all()}
    created = 0
    for employee_id, name, work_type, dept, role_names, title, position in DEMO_USERS:
        if db.query(User).filter(User.employee_id == employee_id).first():
            continue
        roles = [role_map[r] for r in role_names if r in role_map]
        if not roles:
            print(f"[skip] {employee_id} 找不到角色 {role_names}（请先启动一次后端初始化角色）")
            continue

        user = User(
            employee_id=employee_id,
            name=name,
            password_hash=hash_password(DEMO_PASSWORD),
            role=roles[0].name,
            role_id=roles[0].id,
            department=dept,
            user_type=WORK_TYPE_MAP.get(work_type, "admin_user"),
            is_active=True,
            must_change_password=False,
            review_status="approved",
            password_changed_at=utc_now(),
        )
        db.add(user)
        db.flush()
        user.roles = roles
        db.flush()

        if not db.query(Staff).filter(Staff.employee_id == employee_id).first():
            db.add(Staff(
                employee_id=employee_id, name=name, work_type=work_type, department=dept,
                title=title or None, position=position or None,
                education="本科" if work_type == "nurse" else "硕士",
                status="active", updated_by="admin",
            ))
        created += 1
    db.flush()
    return created


# ==================== 宣传物料 ====================

def _make_image_bytes(text: str, color: tuple[int, int, int], size=(1600, 1000)) -> bytes:
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", size, color)
    draw = ImageDraw.Draw(image)
    font = None
    for path in ("C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf"):
        try:
            font = ImageFont.truetype(path, int(size[1] * 0.09))
            break
        except Exception:
            continue
    if font is None:
        font = ImageFont.load_default()
    # 简单构图：底部色带 + 居中标题
    draw.rectangle([(0, size[1] * 0.72), (size[0], size[1])], fill=tuple(max(0, c - 30) for c in color))
    draw.text((size[0] * 0.06, size[1] * 0.36), text, font=font, fill=(255, 255, 255))

    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=88)
    return buffer.getvalue()


def _make_pdf_bytes(title: str, subtitle: str) -> bytes:
    """用 PyMuPDF 生成一页矢量 PDF（验证首页渲染）。"""
    import fitz

    doc = fitz.open()
    page = doc.new_page(width=842, height=595)  # A4 横向
    page.draw_rect(fitz.Rect(0, 0, 842, 595), color=None, fill=(0.13, 0.27, 0.45))
    page.insert_text((60, 160), title, fontsize=40, color=(1, 1, 1))
    page.insert_text((60, 220), subtitle, fontsize=18, color=(0.85, 0.9, 1))
    page.insert_text((60, 300), "MedPal Demo Data - for local testing only", fontsize=12, color=(0.8, 0.85, 0.95))
    data = doc.tobytes()
    doc.close()
    return data


def _make_pptx_bytes() -> bytes:
    """用 python-pptx 生成一页 PPT（验证首页渲染 + 封面）。"""
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt

    presentation = Presentation()
    presentation.slide_width = Inches(13.333)
    presentation.slide_height = Inches(7.5)
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])

    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor(0x2B, 0x4C, 0x7E)

    box = slide.shapes.add_textbox(Inches(1), Inches(2.4), Inches(11), Inches(1.4))
    paragraph = box.text_frame.paragraphs[0]
    run = paragraph.add_run()
    run.text = "医院品牌宣传 PPT 模板"
    run.font.size = Pt(44)
    run.font.bold = True
    run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)

    sub = slide.shapes.add_textbox(Inches(1), Inches(3.9), Inches(11), Inches(1))
    sub_paragraph = sub.text_frame.paragraphs[0]
    sub_run = sub_paragraph.add_run()
    sub_run.text = "品牌宣传部 · 标准视觉规范（演示数据）"
    sub_run.font.size = Pt(20)
    sub_run.font.color.rgb = RGBColor(0xC9, 0xD6, 0xEA)

    buffer = io.BytesIO()
    presentation.save(buffer)
    return buffer.getvalue()


def _make_video_bytes() -> bytes | None:
    """用 ffmpeg 生成 2 秒测试视频（无 ffmpeg 时跳过视频物料）。"""
    from app.services.promo_material_service import _ffmpeg_executable

    exe = _ffmpeg_executable()
    if not exe:
        return None
    with tempfile.TemporaryDirectory(prefix="seed-video-") as tmp_dir:
        output = os.path.join(tmp_dir, "demo.mp4")
        try:
            subprocess.run(
                [exe, "-y", "-loglevel", "error", "-f", "lavfi",
                 "-i", "testsrc=duration=2:size=1280x720:rate=25",
                 "-pix_fmt", "yuv420p", output],
                capture_output=True, timeout=120, check=False,
            )
        except Exception:
            return None
        if not os.path.isfile(output):
            return None
        with open(output, "rb") as fh:
            return fh.read()


def ensure_promo_materials(db, force: bool = False) -> int:
    from app.models.promo_material import PromoMaterial
    from app.models.user import User
    from app.services import promo_material_service as svc

    operator = db.query(User).filter(User.employee_id == "900002").first()
    if operator is None:
        operator = db.query(User).filter(User.employee_id == "admin").first()
    if operator is None:
        print("[skip] 缺少可用的操作账号")
        return 0

    created = 0
    samples = [
        # (文件名, 内容, 名称, 分类, 说明)
        ("医院形象宣传片.mp4", _make_video_bytes(), "医院形象宣传片（2026 版）", "video",
         "15 秒形象片，用于院区大屏与公众号投放"),
        ("门诊宣传折页.pdf", _make_pdf_bytes("门诊就诊指南", "挂号 · 检查 · 取药 全流程说明"),
         "门诊就诊指南折页", "fold", "A4 三折页，门诊大厅摆放"),
        ("品牌宣传模板.pptx", _make_pptx_bytes(), "医院品牌宣传 PPT 模板", "ppt",
         "标准版式，可直接套用替换文字"),
        ("医院Logo横版.png", _make_image_bytes("医院 Logo 横版", (18, 78, 132), (1400, 500)),
         "医院 Logo（横版）", "logo", "PNG 透明底，最小边距 8px"),
        ("门诊大厅实景.jpg", _make_image_bytes("门诊大厅实景", (24, 110, 96)),
         "门诊大厅实景照", "photo", "实景宣传图，可用于折页与展板"),
        ("住院须知手册.pdf", _make_pdf_bytes("住院须知手册", "入院 · 住院 · 出院 全流程指引"),
         "住院须知手册", "handbook", "12 页手册，入院时发放"),
    ]

    existing = {material.title: material for material in db.query(PromoMaterial).all()}

    for filename, data, title, category, description in samples:
        if not force and title in existing:
            print(f"[skip] 宣传物料已存在：{title}")
            continue
        if not data:
            print(f"[skip] {title}：缺少生成条件（如未安装 ffmpeg）")
            continue
        material = svc.create_material(
            db, operator,
            file=_FakeUpload(filename, data),
            title=title, category=category, description=description,
        )
        existing[title] = material
        created += 1

    # 刻意造出两种状态，便于验证「过期水印 / 仅品牌部可见」：
    expired_target = existing.get("住院须知手册")
    hidden_target = existing.get("门诊大厅实景照")
    if expired_target is not None and not expired_target.is_expired:
        svc.set_expired(db, operator, expired_target.id, True)
    if hidden_target is not None and not hidden_target.is_hidden:
        svc.set_hidden(db, operator, hidden_target.id, True)
    return created


# ==================== 公告 ====================

ANNOUNCEMENT_SAMPLES = [
    ("【测试】测试环境数据已生成",
     "<p>本地测试数据已就绪：演示账号、宣传物料（含过期 / 隐藏样例）、标识、协作需求与站内信均已生成。</p>"
     "<p>可前往「品牌协作 → 宣传物料」查看效果。</p>"),
    ("【测试】宣传物料使用规范更新",
     "<p>宣传物料新增「格式标签」与「过期物料」标记，请按规范使用。</p>"),
    ("【测试】年度标识盘点安排",
     "<p>本年度标识盘点将于下月开始，请各科室配合核对本科室标识。</p>"),
]


def ensure_announcement(db) -> int:
    from app.models.announcement import Announcement
    from app.models.user import User
    from app.services import announcement_service as ann

    operator = db.query(User).filter(User.employee_id == "admin").first()
    if operator is None:
        return 0

    existing = {row[0] for row in db.query(Announcement.title).all()}
    created = 0
    for title, content in ANNOUNCEMENT_SAMPLES:
        if title in existing:
            continue
        ann.create_announcement(db, operator, title, content)
        created += 1
    return created


# ==================== 制度 ====================

REGULATION_CATEGORIES = [
    ("通用管理", "GEN"),
    ("标识管理", "SGN"),
    ("宣传管理", "PUB"),
]

REGULATIONS = [
    ("医院标识标牌管理办法", "SGN", "标识分类、制作、安装与验收要求",
     "<p><strong>第一条</strong> 为规范医院标识标牌管理，制定本办法。</p>"
     "<p><strong>第二条</strong> 标识分类包括院区导视、科室牌、警示标识与宣传展板。</p>"
     "<p><strong>第三条</strong> 新增标识须经品牌宣传部审核后制作。</p>"),
    ("宣传物料使用规范", "PUB", "宣传物料分类与使用要求",
     "<p><strong>一、</strong> 宣传物料包括视频、折页、手册、Logo、PPT 与照片。</p>"
     "<p><strong>二、</strong> 过期物料须标记「不可使用」，未经确认不得对外发布。</p>"),
    ("标识巡检与维修制度", "SGN", "巡检周期与维修响应",
     "<p>巡检周期按标识分类设定；发现破损、褪色、缺失应在 3 个工作日内报修。</p>"),
    ("文件库归档管理规范", "GEN", "文件归档、版本与回收站规则",
     "<p>设计文件统一归档至「文件管理」，保留历史版本；删除进入回收站，30 天内可恢复。</p>"),
    ("协作需求受理与排期规则", "GEN", "需求受理、排期与验收",
     "<p>紧急需求须注明原因；排期按需求时间与生成时间先后排序，制作完成需现场验收。</p>"),
]


def ensure_regulations(db) -> int:
    from app.models.regulation import Regulation, RegulationCategory

    category_map = {row.code: row for row in db.query(RegulationCategory).all()}
    for index, (name, code) in enumerate(REGULATION_CATEGORIES):
        if code in category_map:
            continue
        category = RegulationCategory(name=name, code=code, sort_order=index)
        db.add(category)
        db.flush()
        category_map[code] = category

    created = 0
    for name, code, _summary, content in REGULATIONS:
        if db.query(Regulation).filter(Regulation.name == name).first():
            continue
        category = category_map.get(code)
        db.add(Regulation(
            name=name,
            category_id=category.id if category else None,
            category_name=category.name if category else None,
            version="V1.0",
            content=content,
            created_by="admin",
            updated_by="admin",
        ))
        created += 1
    db.flush()
    return created


# ==================== 标识 ====================

SIGNAGE_CATEGORIES = [
    ("医院导视", "HOS", "#2F9E64", "circle", 30),
    ("科室牌", "DEP", "#1D6FB8", "square", 90),
    ("警示标识", "WRN", "#D97706", "triangle", 30),
    ("宣传展板", "PUB", "#7C3AED", "diamond", None),
]

SUPPLIERS = [
    ("华信标识制作有限公司", "张经理", "13800000001", "本市工业园区 8 号"),
    ("精工广告制作中心", "李工", "13800000002", "本市文创园 3 栋"),
]

# (编码, 名称, 分类, 类别类型, 材质, 规格, 状态, 院区, 楼栋, 楼层, 中文文案, 英文文案)
SIGNAGE_ITEMS = [
    ("TEST-SG-001", "门诊楼入口院区导视", "医院导视", "标识标牌", "不锈钢拉丝", "2400×800mm", "normal", "本部", "门诊楼", "1F", "门诊楼", "Outpatient Building"),
    ("TEST-SG-002", "住院部楼层索引", "医院导视", "标识标牌", "铝板烤漆", "1200×900mm", "normal", "本部", "住院楼", "3F", "住院部 3 层", "Inpatient 3F"),
    ("TEST-SG-003", "内科诊室门牌", "科室牌", "标识标牌", "亚克力", "300×150mm", "normal", "本部", "门诊楼", "2F", "内科诊室", "Internal Medicine"),
    ("TEST-SG-004", "外科诊室门牌", "科室牌", "标识标牌", "亚克力", "300×150mm", "abnormal", "本部", "门诊楼", "2F", "外科诊室", "Surgery"),
    ("TEST-SG-005", "放射科警示标识", "警示标识", "标识标牌", "PVC 贴膜", "200×200mm", "normal", "本部", "医技楼", "B1", "当心电离辐射", "Caution: Radiation"),
    ("TEST-SG-006", "消防通道警示牌", "警示标识", "标识标牌", "铝板反光膜", "400×300mm", "normal", "东院", "综合楼", "1F", "消防通道 禁止占用", "Fire Lane"),
    ("TEST-SG-007", "院庆宣传展板", "宣传展板", "平面宣传", "KT 板", "2400×1200mm", "normal", "本部", "门诊楼", "1F", "建院 70 周年", "70th Anniversary"),
    ("TEST-SG-008", "健康宣教展板", "宣传展板", "平面宣传", "KT 板", "1800×1200mm", "normal", "东院", "综合楼", "2F", "慢病健康宣教", "Health Education"),
    ("TEST-SG-009", "地下车库指引", "医院导视", "标识标牌", "铝板烤漆", "1600×600mm", "abnormal", "本部", "车库", "B2", "地下车库", "Parking"),
    ("TEST-SG-010", "检验科窗口牌", "科室牌", "标识标牌", "亚克力", "600×200mm", "normal", "本部", "医技楼", "2F", "检验科采血窗口", "Laboratory"),
]


def _save_upload_file(subdir: str, filename: str, data: bytes) -> str:
    """把测试文件写入 uploads/<subdir>/，返回相对路径。"""
    from app.config import DATA_ROOT

    directory = Path(DATA_ROOT) / "uploads" / subdir
    directory.mkdir(parents=True, exist_ok=True)
    (directory / filename).write_bytes(data)
    return f"{subdir}/{filename}"


def ensure_signage(db) -> int:
    from datetime import date

    from app.models.signage import Signage
    from app.models.signage_settings import SignageCategory, Supplier

    category_map = {row.name: row for row in db.query(SignageCategory).all()}
    for name, code, color, shape, cycle in SIGNAGE_CATEGORIES:
        if name in category_map:
            continue
        category = SignageCategory(
            name=name, code=code, color=color, shape=shape,
            inspection_cycle_days=cycle, is_active=True,
        )
        db.add(category)
        db.flush()
        category_map[name] = category

    supplier_names = [row.name for row in db.query(Supplier).all()]
    for name, contact, phone, address in SUPPLIERS:
        if name in supplier_names:
            continue
        db.add(Supplier(name=name, contact_person=contact, phone=phone, address=address))
    db.flush()

    created = 0
    for index, item in enumerate(SIGNAGE_ITEMS):
        code, name, category, category_type, material, size, status, campus, building, floor, cn, en = item
        if db.query(Signage).filter(Signage.code == code).first():
            continue
        palette = ((28, 84, 148), (22, 120, 104), (158, 66, 46), (78, 66, 148), (176, 122, 26), (38, 62, 92))
        color = palette[index % len(palette)]
        design_photo = _save_upload_file("signage", f"{code}_design.jpg", _make_image_bytes(f"{name} 设计图", color, (1200, 800)))
        installation_photo = None
        if status == "normal" and index % 2 == 0:
            installation_photo = _save_upload_file("signage", f"{code}_install.jpg", _make_image_bytes(f"{name} 现场", color, (1200, 900)))
        db.add(Signage(
            code=code, name=name, category=category, category_type=category_type,
            material=material, size_spec=size, install_date=date.today(),
            validity_type="long_term", campus=campus, building=building, floor=floor,
            zone_type="楼层导视/宣传", location_desc=f"{campus}{building}{floor}",
            display_text_cn=cn, display_text_en=en, status=status,
            manufacturer=SUPPLIERS[index % len(SUPPLIERS)][0], vendor_contact=SUPPLIERS[index % len(SUPPLIERS)][1],
            design_photo=design_photo, installation_photo=installation_photo,
            created_by="900002", updated_by="900002",
        ))
        created += 1
    db.flush()
    return created


# ==================== 文件管理 ====================

def ensure_design_files(db) -> int:
    from app.models.design_file import DesignFile
    from app.models.user import User
    from app.services import design_file_service as dfs

    operator = db.query(User).filter(User.employee_id == "900002").first()
    if operator is None:
        return 0

    pdf_bytes = _make_pdf_bytes("标准设计文件", "用于标识制作的标准稿件")
    image_bytes = _make_image_bytes("宣传主视觉", (30, 100, 180), (1400, 900))
    samples = [
        ("【测试】医院标准 LOGO 矢量.ai", ".ai", pdf_bytes, True, "标准 LOGO，可直接引用"),
        ("【测试】门诊导视设计稿.pdf", ".pdf", pdf_bytes, True, "门诊导视标准稿"),
        ("【测试】宣传主视觉.jpg", ".jpg", image_bytes, False, "院庆主视觉"),
        ("【测试】标识源文件打包.zip", ".zip", b"PK\x03\x04seed-demo", False, "AI/PSD 源文件打包"),
    ]

    created = 0
    for name, _ext, data, is_standard, remark in samples:
        if db.query(DesignFile).filter(DesignFile.name == name).first():
            continue
        saved = dfs.save_library_file(_FakeUpload(name, data))
        dfs.create_file(
            db=db, saved=saved, name=name, category_id=None,
            is_standard=is_standard, remark=remark,
            operator=operator.employee_id, operator_name=operator.name,
        )
        created += 1
    db.flush()
    return created


# ==================== 协作需求 ====================

TASK_SAMPLES = [
    ("TEST-REQ-001", "门诊楼标识升级改造", "queued", "signage", True, "900002", 1),
    ("TEST-REQ-002", "院庆宣传折页设计", "designing", "promotion", True, "900004", 3),
    ("TEST-REQ-003", "科室门牌补充制作", "pending_purchase", "signage", True, "900002", 5),
    ("TEST-REQ-004", "健康宣教展板更新", "reviewing", "floorplan", False, "900004", 2),
    ("TEST-REQ-005", "医师节拍摄需求", "queued", "photo", False, "900005", 0),
    ("TEST-REQ-006", "地下车库指引制作", "installed", "signage", True, "900002", 12),
]


def ensure_tasks(db) -> int:
    from datetime import timedelta

    from app.models.task import DesignTask, DesignTaskMember
    from app.services.queue_number_service import backfill_queue_numbers
    from app.utils import utc_now

    created = 0
    for oa_no, title, status, task_type, need_production, applicant, days_ago in TASK_SAMPLES:
        if db.query(DesignTask).filter(DesignTask.oa_no == oa_no).first():
            continue
        created_at = utc_now() - timedelta(days=days_ago)
        task = DesignTask(
            oa_no=oa_no,
            title=title,
            requirement=f"{title}（测试数据）",
            applicant_user_id=applicant,
            creator_user_id="900002",
            owner_user_id="900002",
            status=status,
            task_type=task_type,
            need_production=need_production,
            production_spec="不锈钢 / 亚克力，按标准工艺制作" if need_production else None,
            queued_at=created_at,
            created_at=created_at,
            updated_at=created_at,
        )
        db.add(task)
        db.flush()
        db.add(DesignTaskMember(task_id=task.id, user_id=applicant, member_role="applicant"))
        if applicant != "900004":
            db.add(DesignTaskMember(task_id=task.id, user_id="900004", member_role="related"))
        created += 1
    db.flush()
    # 脚本直接插入的任务需要补排队号（幂等）
    backfill_queue_numbers(db)
    return created


# ==================== 站内信 ====================

MESSAGE_SAMPLES = [
    ("【测试】系统功能已更新", "<p>新增「宣传物料」「历史公告」等模块，欢迎体验。</p>", "broadcast", True),
    ("【测试】本周标识巡检待办", "<p>本周有 3 个标识待巡检，请前往「标识巡检」处理。</p>", "system", False),
    ("【测试】协作需求排期提醒", "<p>您有一条需求已进入「核对文案」，请及时确认文案内容。</p>", "direct", False),
]


def ensure_messages(db) -> int:
    from datetime import timedelta

    from app.models.message import Message, MessageRecipient
    from app.models.user import User
    from app.utils import utc_now

    sender = db.query(User).filter(User.employee_id == "admin").first()
    # 包含 admin 本人：便于登录超管后立刻看到未读角标与消息列表
    recipients = ["admin", "900001", "900002", "900003", "900004", "900005"]
    created = 0
    for index, (title, content, msg_type, unread) in enumerate(MESSAGE_SAMPLES):
        if db.query(Message).filter(Message.title == title).first():
            continue
        message = Message(
            title=title,
            content=content,
            sender_id=sender.employee_id if sender else None,
            msg_type=msg_type,
            created_at=utc_now() - timedelta(days=index),
        )
        db.add(message)
        db.flush()
        for position, employee_id in enumerate(recipients):
            # 前两条保持全未读（便于验证未读角标/加粗），第三条已读
            is_read = not unread
            db.add(MessageRecipient(
                message_id=message.id,
                user_id=employee_id,
                is_read=is_read,
                read_at=utc_now() if is_read else None,
                is_starred=(index == 0 and position == 1),
            ))
        created += 1
    db.flush()
    return created


# ==================== 入口 ====================

def main() -> None:
    parser = argparse.ArgumentParser(description="非破坏性补齐本地测试数据")
    parser.add_argument("--force-promo", action="store_true", help="即使已有宣传物料也再补一套")
    args = parser.parse_args()

    from app.config import settings

    if settings.environment == "production":
        raise SystemExit("检测到 ENVIRONMENT=production，拒绝生成测试数据。")

    import app.models  # noqa: F401  注册全部模型
    from app.database import Base, SessionLocal, engine
    from app.models.user import User

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        departments = ensure_departments(db)
        users = ensure_users(db)
        promos = ensure_promo_materials(db, force=args.force_promo)
        regulations = ensure_regulations(db)
        signage = ensure_signage(db)
        design_files = ensure_design_files(db)
        tasks = ensure_tasks(db)
        messages = ensure_messages(db)
        announcements = ensure_announcement(db)
        db.commit()

        from app.models.announcement import Announcement
        from app.models.design_file import DesignFile
        from app.models.message import Message
        from app.models.promo_material import PromoMaterial
        from app.models.regulation import Regulation
        from app.models.signage import Signage
        from app.models.task import DesignTask

        print("\n=== 测试数据补齐完成 ===")
        print(
            f"新增：科室 {departments} / 账号 {users} / 物料 {promos} / 制度 {regulations} / "
            f"标识 {signage} / 文件 {design_files} / 需求 {tasks} / 站内信 {messages} / 公告 {announcements}"
        )
        print(
            f"当前总量：人员 {db.query(User).count()} / 制度 {db.query(Regulation).count()} / "
            f"标识 {db.query(Signage).count()} / 文件 {db.query(DesignFile).count()} / "
            f"需求 {db.query(DesignTask).count()} / 物料 {db.query(PromoMaterial).count()} / "
            f"站内信 {db.query(Message).count()} / 公告 {db.query(Announcement).count()}"
        )
        print(f"当前账号总数：{db.query(User).count()}（口令统一 {DEMO_PASSWORD}）")
        print("登录页「测试账号快捷登录」应显示：")
        for employee_id in ("admin", "900001", "900002", "900003", "900004", "900005"):
            user = db.query(User).filter(User.employee_id == employee_id).first()
            # 控制台编码在 Windows 下可能是 GBK，这里只用纯 ASCII 标记避免 UnicodeEncodeError
            print(f"  {employee_id:<7} {'[OK] ' + user.name if user else '[MISSING]'}")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
