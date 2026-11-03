#!/usr/bin/env python
# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""本地演示数据生成器（清库 + 造全套可手测数据）。

用途
====
本地手工测试时，空库无法验证任何页面。本脚本一次性生成：
    角色权限（沿用 role_initializer 的预设口径：超管 / 科室管理员 / 品牌部 / 采购 / 职员）
    科室（含专科与设备介绍、图片）
    院区 → 楼栋 → 楼层 → 区域
    账号 + 人员档案（含形象照），覆盖各角色与「多角色」场景
    制度（分类 + 正文 + 历史版本）
    标识分类 / 供应商 / 标识台账 / 巡检 / 维修 / 平面图点位
    设计文件库（标准文件、普通文件、PDF/AI、标签）
    协作需求（覆盖全部状态，含采购明细与验收结算明细）

用法
====
    cd backend
    python scripts/seed_demo_data.py --reset --yes      # 清空数据库与 uploads 后重建（CI/脚本用）
    python scripts/seed_demo_data.py --reset            # 交互确认后重建
    python scripts/seed_demo_data.py --reset --yes --no-photos   # 跳过图片生成（更快）

安全说明
========
* `--reset` 会**删除** data/medical.db（含 -wal/-shm）与 data/uploads 下的全部文件；
  执行前会自动把数据库备份到 data/backups/pre_seed_<时间戳>.db；
* 生成的所有账号口令统一为 `MedPal@2026`，且 must_change_password=False，
  便于反复登录测试；生产环境严禁执行本脚本。
"""

from __future__ import annotations

import argparse
import asyncio
import io
import shutil
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DEMO_PASSWORD = "MedPal@2026"
TODAY = date.today()


# ══════════════════════════════════════════════════════════════════
# 一、重置数据（必须在导入 app.database 之前完成）
# ══════════════════════════════════════════════════════════════════

def _sqlite_path() -> Path:
    from app.config import settings

    url = settings.database_url
    if not url.startswith("sqlite:///"):
        raise SystemExit(f"当前 DATABASE_URL 不是 SQLite，脚本拒绝执行：{url}")
    return Path(url[len("sqlite:///"):])


def reset_all_data() -> None:
    """备份并删除数据库，清空 uploads 目录。"""
    from app.config import DATA_ROOT

    db_path = _sqlite_path()
    backup_dir = Path(DATA_ROOT) / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)

    if db_path.exists():
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_path = backup_dir / f"pre_seed_{stamp}.db"
        shutil.copy2(db_path, backup_path)
        print(f"[reset] 已备份数据库 → {backup_path}")

    for suffix in ("", "-wal", "-shm"):
        target = Path(str(db_path) + suffix)
        if target.exists():
            target.unlink()
            print(f"[reset] 已删除 {target}")

    uploads = Path(DATA_ROOT) / "uploads"
    if uploads.exists():
        shutil.rmtree(uploads)
        print(f"[reset] 已清空上传目录 {uploads}")


# ══════════════════════════════════════════════════════════════════
# 二、图片 / 文件生成
# ══════════════════════════════════════════════════════════════════

_PALETTE = [
    ((28, 84, 148), (255, 255, 255)),
    ((22, 120, 104), (255, 255, 255)),
    ((158, 66, 46), (255, 255, 255)),
    ((78, 66, 148), (255, 255, 255)),
    ((176, 122, 26), (255, 255, 255)),
    ((38, 62, 92), (255, 255, 255)),
]


def _font(size: int):
    from PIL import ImageFont

    for path in ("C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf"):
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            continue
    return ImageFont.load_default()


def _render_image(text: str, idx: int, size=(1000, 750), subtitle: str = ""):
    """生成一张带文字与几何装饰的测试图（Pillow）。"""
    from PIL import Image, ImageDraw

    bg, fg = _PALETTE[idx % len(_PALETTE)]
    img = Image.new("RGB", size, bg)
    draw = ImageDraw.Draw(img)
    w, h = size
    draw.rectangle([36, 36, w - 36, h - 36], outline=fg, width=5)
    draw.ellipse([w - 300, 60, w - 70, 290], outline=fg, width=4)
    draw.line([70, h - 90, w - 70, h - 90], fill=fg, width=3)

    font = _font(54)
    sub_font = _font(26)
    tw = draw.textlength(text, font=font)
    draw.text(((w - tw) / 2, h / 2 - 60), text, font=font, fill=fg)
    if subtitle:
        sw = draw.textlength(subtitle, font=sub_font)
        draw.text(((w - sw) / 2, h / 2 + 30), subtitle, font=sub_font, fill=fg)
    return img


def photo_bytes(text: str, idx: int, subtitle: str = "") -> bytes:
    buf = io.BytesIO()
    _render_image(text, idx, subtitle=subtitle).save(buf, format="JPEG", quality=88)
    return buf.getvalue()


def pdf_bytes(text: str, idx: int) -> bytes:
    """用 Pillow 输出单页 PDF（内容以 %PDF- 开头，满足文件库魔数校验）。"""
    buf = io.BytesIO()
    _render_image(text, idx, size=(900, 1200)).save(buf, format="PDF", resolution=96.0)
    return buf.getvalue()


def _upload(data: bytes, filename: str, mime: str):
    from starlette.datastructures import Headers, UploadFile

    return UploadFile(file=io.BytesIO(data), filename=filename, headers=Headers({"content-type": mime}))


def save_person_photo(entity_type: str, employee_id: str, photo_type: str, text: str, idx: int) -> str:
    """走真实上传服务落盘（自动生成 thumb_ 缩略图，与线上路径规则一致）。"""
    from app.services.upload_service import save_upload_file

    upload = _upload(photo_bytes(text, idx, subtitle=employee_id), f"{employee_id}.jpg", "image/jpeg")
    return asyncio.run(
        save_upload_file(upload, entity_type=entity_type, entity_id=employee_id, photo_type=photo_type)
    )


def save_plain_photo(subdir: str, text: str, idx: int, prefix: str) -> str:
    from app.services.upload_service import save_validated_photo

    upload = _upload(photo_bytes(text, idx), f"{prefix}.jpg", "image/jpeg")
    return save_validated_photo(upload, subdir=subdir, name_prefix=prefix)


# ══════════════════════════════════════════════════════════════════
# 三、演示数据定义
# ══════════════════════════════════════════════════════════════════

DEPARTMENTS = [
    ("内科", "临床专科", "doctor", "呼吸、消化、内分泌等内科常见病诊疗"),
    ("心血管内科", "临床专科", "doctor", "冠心病、高血压、心律失常诊疗"),
    ("神经内科", "临床专科", "doctor", "脑血管病、癫痫、头痛诊疗"),
    ("外科", "临床专科", "doctor", "普外、泌尿、创伤外科诊疗"),
    ("骨科", "临床专科", "doctor", "骨关节、脊柱与运动损伤诊疗"),
    ("儿科", "临床专科", "doctor", "儿童常见病与新生儿诊疗"),
    ("护理部", "护理病区", "nurse", "全院护理质量管理与培训"),
    ("内科病区", "护理病区", "nurse", "内科住院病区（60 张床位）"),
    ("外科病区", "护理病区", "nurse", "外科住院病区（48 张床位）"),
    ("门诊部", "行政科室", "admin,doctor,nurse", "门诊排班、导医与患者服务"),
    ("医务科", "行政科室", "admin", "医疗质量、病历与医疗安全管理"),
    ("品牌宣传部", "行政科室", "admin", "标识标牌、宣传物料与协作需求归口管理"),
    ("采购中心", "行政科室", "admin", "物资与制作类采购、供应商管理"),
    ("信息科", "行政科室", "admin,technician", "HIS 系统、网络与设备维护"),
]

# (工号, 姓名, 工种, 科室, 角色列表, 职称, 职务)
DEMO_USERS = [
    ("900001", "张明远", "admin", "内科", ["dept_manager"], "主任医师", "内科主任"),
    ("900002", "李静怡", "admin", "品牌宣传部", ["brand_staff"], "主管", "品牌设计主管"),
    ("900003", "王海涛", "admin", "采购中心", ["purchaser"], "主管", "采购专员"),
    ("900004", "陈晓雯", "admin", "内科", ["employee"], "护师", "科室文员"),
    ("900005", "赵启帆", "doctor", "内科", ["employee", "purchaser"], "医师", "住院医师"),
    ("100001", "刘建国", "doctor", "内科", ["employee"], "主任医师", "医疗组长"),
    ("100002", "孙雅琴", "doctor", "外科", ["employee"], "副主任医师", "医疗组长"),
    ("100003", "周敏", "nurse", "内科病区", ["employee"], "主管护师", "护士长"),
    ("100004", "吴文博", "technician", "信息科", ["employee"], "工程师", "系统运维"),
    ("100005", "郑海峰", "doctor", "心血管内科", ["employee"], "主任医师", "科主任"),
    ("100006", "冯雪", "nurse", "外科病区", ["employee"], "护师", "责任护士"),
    ("100007", "何佳", "doctor", "儿科", ["employee"], "主治医师", "门诊医师"),
    ("100008", "许志强", "admin", "医务科", ["employee"], "主治医师", "医务干事"),
    ("100009", "罗永强", "doctor", "神经内科", ["employee"], "副主任医师", "已离职示例"),
    ("100010", "邓丽", "nurse", "内科病区", ["employee"], "护士", "责任护士"),
]

REGULATIONS = [
    ("医疗核心制度", "MED", [
        ("首诊负责制度", "V2.1", "首诊医师须对患者全程负责，不得以任何理由推诿。"),
        ("三级查房制度", "V1.8", "主任医师每周至少查房 1 次，主治医师每日查房 1 次。"),
        ("疑难病例讨论制度", "V1.3", "疑难病例须在 3 个工作日内组织科内或全院讨论。"),
    ]),
    ("感染防控", "INF", [
        ("手卫生管理规范", "V3.0", "接触患者前后严格执行七步洗手法，速干手消毒剂每床配备。"),
        ("医疗废物分类处置规范", "V2.2", "感染性、损伤性、病理性废物分袋收集，交接双签。"),
    ]),
    ("标识管理", "SIG", [
        ("标识标牌管理办法", "V1.5", "新增标识须经品牌宣传部审核，编码规则为「院区-分类-楼栋-楼层-序号」。"),
    ]),
]

SIGNAGE_CATEGORIES = [
    ("消防安全", "XF", "#E4572E", "circle", 30),
    ("导向标识", "DX", "#2F6FED", "square", 90),
    ("警示标识", "JS", "#F2B01E", "triangle", 60),
    ("宣传栏", "XC", "#2FA86A", "square", None),
    ("科室牌", "KS", "#7A5AF8", "square", 180),
]

SUPPLIERS = [
    ("华美标识制作有限公司", "张伟", "13800001111", "示例市工业园区 3 号"),
    ("远航广告工程有限公司", "刘芳", "13900002222", "示例市文创园 B 座"),
    ("安泰消防器材有限公司", "陈强", "13700003333", "示例市安防市场 12 号"),
]


# ══════════════════════════════════════════════════════════════════
# 四、数据构建
# ══════════════════════════════════════════════════════════════════

def build_all(with_photos: bool = True) -> None:
    import app.models  # noqa: F401  注册全部模型
    from app.database import Base, SessionLocal, engine
    from app.models.campus import Area, Building, Campus, Floor
    from app.models.department import Department, DepartmentEquipment, DepartmentSpecialty, SpecialtyImage
    from app.models.design_file import DesignFile, DesignFileTag, FileTag
    from app.models.regulation import Regulation, RegulationCategory, RegulationHistory
    from app.models.role import Role
    from app.models.signage import (
        FloorPlan, Signage, SignageInspection, SignagePhoto, SignagePoint, SignageRepair,
    )
    from app.models.signage_settings import SignageCategory, Supplier
    from app.models.staff import Staff
    from app.models.task import (
        STATUS_CANCELLED, STATUS_COPY_CHECK, STATUS_DESIGNING, STATUS_INSTALLED,
        STATUS_PENDING_PURCHASE, STATUS_PURCHASING, STATUS_QUEUED, STATUS_REVIEWING,
        DesignTask, DesignTaskInstallItem, DesignTaskMember, DesignTaskPurchaseItem,
        DesignTaskTimeline,
    )
    from app.models.user import User
    from app.models.user_department_scope import UserDepartmentScope
    from app.services.admin_initializer import init_default_admin
    from app.services.design_file_service import create_file, save_library_file
    from app.services.role_initializer import init_default_roles
    from app.services.signage_service import create_signage
    from app.services.system_config_service import (
        ORG_NAME_CN_KEY, ORG_NAME_EN_KEY, SYSTEM_NAME_KEY, init_default_configs, update_config,
    )
    from app.services.upload_service import ensure_upload_dirs
    from app.utils import hash_password, utc_now

    Base.metadata.create_all(bind=engine)
    ensure_upload_dirs()
    db = SessionLocal()

    try:
        # ── 基础：角色权限 / 系统配置 / 超管 ──────────────────────────
        init_default_roles(db)
        init_default_configs(db)
        init_default_admin(db)
        db.commit()

        update_config(db, ORG_NAME_CN_KEY, "示例市第一人民医院", "admin", "单位名称（中文）")
        update_config(db, ORG_NAME_EN_KEY, "Sample First People's Hospital", "admin", "单位名称（英文）")
        update_config(db, SYSTEM_NAME_KEY, "MedPal 医院信息管理系统", "admin", "系统名称")
        update_config(db, "org_slogan", "以患者为中心，让每一处标识都清晰可读。", "admin", "宣传标语")
        update_config(db, "data_sync_notice", "演示环境：数据每日 02:00 自动备份，可随时重置。", "admin", "数据同步说明")
        db.commit()

        role_map = {role.name: role for role in db.query(Role).all()}

        # ── 科室 ─────────────────────────────────────────────────────
        dept_map: dict[str, Department] = {}
        for name, category, work_types, desc in DEPARTMENTS:
            dept = Department(name=name, category=category, description=desc,
                              allowed_work_types=work_types, updated_by="admin")
            db.add(dept)
        db.flush()
        dept_map = {d.name: d for d in db.query(Department).all()}
        print(f"[data] 科室 {len(dept_map)} 个")

        # 内科：专科介绍 + 设备（含图片）
        if with_photos:
            spec1 = DepartmentSpecialty(department_id=dept_map["内科"].id, name="呼吸内科专业组",
                                        detail="慢性阻塞性肺疾病、哮喘、肺部感染规范化诊疗。", sort_order=0)
            spec2 = DepartmentSpecialty(department_id=dept_map["内科"].id, name="消化内科专业组",
                                        detail="胃肠镜精查、消化道出血与炎症性肠病诊疗。", sort_order=1)
            db.add_all([spec1, spec2])
            db.flush()
            img1 = save_plain_photo("dept", "呼吸内科专业组", 0, prefix="dept")
            img2 = save_plain_photo("dept", "消化内科专业组", 1, prefix="dept")
            db.add_all([
                SpecialtyImage(specialty_id=spec1.id, image_url=img1, caption="肺功能检查室", sort_order=0),
                SpecialtyImage(specialty_id=spec2.id, image_url=img2, caption="内镜中心", sort_order=0),
            ])
            eq = DepartmentEquipment(department_id=dept_map["内科"].id, name="无创呼吸机",
                                     model="ResMed Stellar 150", function_description="无创通气支持",
                                     features="容量/压力双模式，适用于Ⅱ型呼吸衰竭。", sort_order=0)
            db.add(eq)
            db.flush()
        db.commit()

        # ── 院区 / 楼栋 / 楼层 / 区域 ────────────────────────────────
        campus_main = Campus(name="本部院区", code="BD", address="示例市健康路 1 号",
                             description="门急诊与住院主体院区", created_by="admin")
        campus_east = Campus(name="东院区", code="DY", address="示例市东湖大道 88 号",
                             description="康复与体检中心", created_by="admin")
        db.add_all([campus_main, campus_east])
        db.flush()

        b1 = Building(campus_id=campus_main.id, name="1 号楼", building_number="01",
                      description="住院综合楼", created_by="admin")
        b2 = Building(campus_id=campus_main.id, name="门诊楼", building_number="02",
                      description="门急诊", created_by="admin")
        b3 = Building(campus_id=campus_east.id, name="综合楼", building_number="01",
                      description="康复体检", created_by="admin")
        db.add_all([b1, b2, b3])
        db.flush()

        floor_specs = [
            (b1, "B1", "地下车库"), (b1, "F1", "住院大厅"), (b1, "F2", "内科病区"),
            (b1, "F3", "外科病区"), (b1, "F4", "行政区"),
            (b2, "F1", "门诊大厅"), (b2, "F2", "专科门诊"),
            (b3, "F1", "体检中心"),
        ]
        floors: dict[tuple[int, str], Floor] = {}
        for building, number, fname in floor_specs:
            floor = Floor(building_id=building.id, floor_number=number, floor_name=fname,
                          created_by="admin")
            db.add(floor)
            db.flush()
            floors[(building.id, number)] = floor

        area_specs = [
            (floors[(b1.id, "F2")], "内科东区", "east"),
            (floors[(b1.id, "F2")], "内科西区", "west"),
            (floors[(b2.id, "F1")], "门诊大厅", "merged"),
            (floors[(b2.id, "F2")], "专科门诊东区", "east"),
        ]
        for floor, name, area_type in area_specs:
            db.add(Area(floor_id=floor.id, name=name, area_type=area_type, created_by="admin"))
        db.commit()
        print(f"[data] 院区 2 个、楼栋 3 栋、楼层 {len(floors)} 层")

        # ── 账号 + 人员档案 ─────────────────────────────────────────
        def make_user(employee_id: str, name: str, work_type: str, department: str,
                      role_names: list[str], title: str = "", position: str = "",
                      active: bool = True, front_photo: bool = True) -> User:
            roles = [role_map[r] for r in role_names if r in role_map]
            user = User(
                employee_id=employee_id,
                name=name,
                password_hash=hash_password(DEMO_PASSWORD),
                role=roles[0].name,
                role_id=roles[0].id,
                department=department,
                user_type={"doctor": "doctor", "nurse": "nurse", "technician": "technician"}.get(
                    work_type, "admin_user"),
                is_active=active,
                must_change_password=False,
                review_status="approved",
                password_changed_at=utc_now(),
            )
            db.add(user)
            db.flush()
            user.roles = roles
            db.flush()

            photo = None
            if with_photos and front_photo and work_type in ("doctor", "nurse", "technician", "admin"):
                photo = save_person_photo(work_type, employee_id, "front", f"{name}", len(employee_id))

            staff = Staff(
                employee_id=employee_id, name=name, work_type=work_type, department=department,
                title=title or None, position=position or None,
                education="本科" if work_type == "nurse" else "硕士",
                expertise_short="常见病规范化诊疗" if work_type == "doctor" else None,
                expertise_standard=(
                    "从事临床工作 10 余年，擅长本专业常见病、多发病的诊治与慢病管理。"
                    if work_type == "doctor" else None
                ),
                honors="2025 年度先进个人" if work_type == "doctor" else None,
                front_photo=photo,
                updated_by="admin",
            )
            db.add(staff)
            db.flush()
            return user

        # 默认超管 admin：改成可用于快捷登录的演示口令，取消首登强制改密
        admin = db.query(User).filter(User.employee_id == "admin").first()
        admin.name = "系统管理员"
        admin.password_hash = hash_password(DEMO_PASSWORD)
        admin.must_change_password = False
        admin.department = "信息科"
        admin.password_changed_at = utc_now()

        users: dict[str, User] = {"admin": admin}
        for emp_id, name, work_type, dept, roles, title, position in DEMO_USERS:
            users[emp_id] = make_user(emp_id, name, work_type, dept, roles, title, position)

        # 离职示例：保留档案但停用账号
        staff_map = {s.employee_id: s for s in db.query(Staff).all()}
        users["100009"].is_active = False
        resigned_staff = staff_map["100009"]
        resigned_staff.status = "resigned"
        resigned_staff.resigned_at = datetime.combine(TODAY - timedelta(days=40), time(17, 0))
        resigned_staff.resign_reason = "个人原因离职"

        # 科室管理员的数据范围：管辖内科 + 外科
        db.add_all([
            UserDepartmentScope(employee_id="900001", department_id=dept_map["内科"].id),
            UserDepartmentScope(employee_id="900001", department_id=dept_map["外科"].id),
        ])
        db.commit()
        print(f"[data] 账号 {db.query(User).count()} 个、人员档案 {db.query(Staff).count()} 份")

        # ── 制度 ─────────────────────────────────────────────────────
        for order, (cat_name, cat_code, items) in enumerate(REGULATIONS):
            category = RegulationCategory(name=cat_name, code=cat_code, sort_order=order)
            db.add(category)
            db.flush()
            for idx, (title, version, summary) in enumerate(items):
                content = (
                    f"<h3>{title}</h3>"
                    f"<p><strong>第一条</strong> {summary}</p>"
                    f"<p><strong>第二条</strong> 各科室应指定专人负责，每季度自查一次并留存记录。</p>"
                    f"<p><strong>第三条</strong> 违反本制度造成不良后果的，按医院相关规定处理。</p>"
                    f"<p>（演示数据，第 {idx + 1} 条制度）</p>"
                )
                reg = Regulation(
                    name=title, category_id=category.id, category_name=cat_name,
                    version=version, content=content, created_by="admin", updated_by="admin",
                    created_at=datetime.now() - timedelta(days=60 - idx * 7),
                )
                db.add(reg)
                db.flush()
                db.add(RegulationHistory(regulation_id=reg.id, version=version, content=content,
                                         edited_by="admin", change_summary="初始版本"))
        db.commit()
        print(f"[data] 制度 {db.query(Regulation).count()} 条")

        # ── 标识分类 / 供应商 ───────────────────────────────────────
        cat_map: dict[str, SignageCategory] = {}
        for name, code, color, shape, cycle in SIGNAGE_CATEGORIES:
            cat = SignageCategory(name=name, code=code, color=color, shape=shape,
                                  inspection_cycle_days=cycle, description=f"{name}类标识")
            db.add(cat)
            cat_map[name] = cat
        db.flush()
        suppliers = [Supplier(name=n, contact_person=c, phone=p, address=a) for n, c, p, a in SUPPLIERS]
        db.add_all(suppliers)
        db.commit()

        # ── 设计文件库 ──────────────────────────────────────────────
        def add_library_file(name: str, text: str, category: str, standard: bool,
                             ext: str = "jpg", idx: int = 0, tags: list[str] | None = None):
            if ext == "pdf":
                data = pdf_bytes(text, idx)
                upload = _upload(data, f"{name}.pdf", "application/pdf")
            elif ext == "ai":
                data = pdf_bytes(text, idx)
                upload = _upload(data, f"{name}.ai", "application/postscript")
            else:
                data = photo_bytes(text, idx)
                upload = _upload(data, f"{name}.jpg", "image/jpeg")
            saved = save_library_file(upload)
            record = create_file(
                db, saved, name=name, category_id=cat_map[category].id, is_standard=standard,
                remark="演示数据", operator="900002", operator_name="李静怡",
            )
            for tag_name in tags or []:
                tag = db.query(FileTag).filter(FileTag.name == tag_name).first()
                if tag:
                    db.add(DesignFileTag(file_id=record.id, tag_id=tag.id))
            return record

        db.add_all([
            FileTag(name="亚克力", group_name="材质", color="#2F6FED", created_by="900002"),
            FileTag(name="不锈钢", group_name="材质", color="#8C8C8C", created_by="900002"),
            FileTag(name="室内", group_name="场景", color="#2FA86A", created_by="900002"),
            FileTag(name="室外", group_name="场景", color="#E4572E", created_by="900002"),
        ])
        db.commit()

        std_spec_files = [
            add_library_file("消防安全-灭火器标识标准图", "灭火器标识", "消防安全", True, "jpg", 0, ["亚克力", "室内"]),
            add_library_file("消防安全-消火栓标识标准图", "消火栓标识", "消防安全", True, "ai", 1, ["不锈钢"]),
            add_library_file("导向标识-楼层索引标准图", "楼层索引", "导向标识", True, "jpg", 2, ["亚克力"]),
            add_library_file("警示标识-小心地滑标准图", "小心地滑", "警示标识", True, "jpg", 3, ["室外"]),
            add_library_file("标识制作规范手册", "制作规范", "导向标识", True, "pdf", 4),
        ]
        extra_files = [
            add_library_file("门诊大厅易拉宝-秋季义诊", "秋季义诊", "宣传栏", False, "jpg", 5),
            add_library_file("院庆宣传海报-主视觉", "院庆主视觉", "宣传栏", False, "jpg", 0),
            add_library_file("科室牌-内科病区", "内科病区", "科室牌", False, "jpg", 1),
        ]
        print(f"[data] 设计文件 {db.query(DesignFile).count()} 个")

        # ── 标识台账 ────────────────────────────────────────────────
        signage_specs = [
            # code, name, category, building, floor, zone, status, 关联标准文件索引
            ("BD-XF-01-F1-001", "1 号楼一层消火栓标识", "消防安全", b1, "F1", "楼栋导视/宣传", "normal", 1),
            ("BD-XF-01-F2-001", "1 号楼二层灭火器标识", "消防安全", b1, "F2", "楼栋导视/宣传", "normal", 0),
            ("BD-XF-01-F3-001", "1 号楼三层灭火器标识", "消防安全", b1, "F3", "楼栋导视/宣传", "damaged", 0),
            ("BD-DX-02-F1-001", "门诊大厅楼层索引", "导向标识", b2, "F1", "楼层导视/宣传", "normal", 2),
            ("BD-DX-02-F2-001", "门诊二层科室导向", "导向标识", b2, "F2", "楼层导视/宣传", "normal", 2),
            ("BD-JS-01-B1-001", "地下车库小心地滑警示", "警示标识", b1, "B1", "楼栋导视/宣传", "normal", 3),
            ("BD-KS-01-F2-001", "内科病区科室牌", "科室牌", b1, "F2", "楼层导视/宣传", "normal", None),
            ("BD-KS-01-F3-001", "外科病区科室牌", "科室牌", b1, "F3", "楼层导视/宣传", "normal", None),
            ("BD-XC-02-F1-001", "门诊大厅健康教育宣传栏", "宣传栏", b2, "F1", "院区导视/宣传", "normal", None),
            ("DY-XF-01-F1-001", "东院区体检中心消防标识", "消防安全", b3, "F1", "楼栋导视/宣传", "severely_damaged", 0),
            ("DY-DX-01-F1-001", "东院区体检中心导向牌", "导向标识", b3, "F1", "楼栋导视/宣传", "normal", 2),
            ("BD-JS-02-F1-001", "门诊入口警示标识（临时）", "警示标识", b2, "F1", "院区导视/宣传", "removed", 3),
        ]

        signages: list[Signage] = []
        for idx, (code, name, cat_name, building, floor_no, zone, status, std_idx) in enumerate(signage_specs):
            campus = campus_main if building.campus_id == campus_main.id else campus_east
            data = {
                "code": code, "name": name, "category": cat_name,
                "category_type": "平面宣传" if cat_name == "宣传栏" else "标识标牌",
                "material": "亚克力" if cat_name != "消防安全" else "不锈钢",
                "size_spec": "600×900mm" if cat_name == "宣传栏" else "300×200mm",
                "install_date": TODAY - timedelta(days=200 - idx * 8),
                "warranty_expire": TODAY + timedelta(days=165 + idx * 8),
                "validity_type": "temporary" if "临时" in name else "long_term",
                "validity_until": TODAY + timedelta(days=30) if "临时" in name else None,
                "campus": campus.name, "building": building.name, "floor": floor_no,
                "area": None, "zone_type": zone,
                "location_desc": f"{building.name} {floor_no} 层电梯厅",
                "display_text_cn": name, "display_text_en": "",
                "department_id": dept_map["品牌宣传部"].id,
                "status": status, "oa_number": f"OA-2026-{1000 + idx}",
                "manufacturer": SUPPLIERS[idx % len(SUPPLIERS)][0],
                "vendor_contact": SUPPLIERS[idx % len(SUPPLIERS)][2],
            }
            if with_photos:
                data["installation_photo"] = save_plain_photo("signage", name, idx, prefix=code)
            if std_idx is not None:
                file = std_spec_files[std_idx]
                data["design_file_id"] = file.id
                data["design_photo"] = file.stored_path
            signage = create_signage(db, data, created_by="900002")
            signages.append(signage)

            # 巡检记录：前 6 条各 1~2 次
            if idx < 6:
                for k in range(1 + idx % 2):
                    db.add(SignageInspection(
                        signage_id=signage.id,
                        inspection_date=TODAY - timedelta(days=10 * k + (idx % 3)),
                        inspector="900002",
                        result="normal" if k == 0 else "damaged",
                        notes="巡检正常，安装牢固" if k == 0 else "表面划伤，建议观察",
                    ))
            if with_photos:
                db.add(SignagePhoto(signage_id=signage.id, photo_type="installation",
                                    photo_url=signage.installation_photo,
                                    caption="安装现场", uploaded_by="900002"))
        db.commit()

        # 维修记录：损坏类的标识
        db.add_all([
            SignageRepair(signage_id=signages[2].id, repair_party="engineering",
                          oa_number="OA-REP-2026-001", started_by="900002",
                          started_at=datetime.now() - timedelta(days=3)),
            SignageRepair(signage_id=signages[9].id, repair_party="vendor",
                          supplier_id=suppliers[0].id, supplier_name=suppliers[0].name,
                          oa_number="OA-REP-2026-002", started_by="900002",
                          started_at=datetime.now() - timedelta(days=1)),
        ])
        db.commit()
        print(f"[data] 标识 {db.query(Signage).count()} 条（含巡检 / 维修）")

        # ── 平面图 + 点位 ───────────────────────────────────────────
        if with_photos:
            plan_img = save_plain_photo("floor_plan", "1 号楼二层平面图", 4, prefix="fp_BD_01_F2")
        else:
            plan_img = None
        plan = FloorPlan(
            name="1 号楼二层平面图", category="楼层平面", campus="本部院区",
            building="1 号楼", floor="F2", floor_code="BD-01-F2",
            floor_id=floors[(b1.id, "F2")].id, image_url=plan_img, version=1,
            is_active=True, description="内科病区平面",
        )
        db.add(plan)
        db.flush()
        for i, signage in enumerate(signages[:3]):
            db.add(SignagePoint(signage_id=signage.id, floor_plan_id=plan.id,
                                x_percent=20 + i * 18, y_percent=35 + (i % 2) * 20,
                                pin_icon="circle", pin_color="#E4572E"))
        db.commit()

        # ── 协作需求 ────────────────────────────────────────────────
        def add_task(oa_no, title, task_type, need_production, status, applicant,
                     demand_offset, created_offset, purchase=None, install=None,
                     production_spec=None, cancelled_reason=None):
            task = DesignTask(
                oa_no=oa_no, title=title, requirement=f"{title}（演示需求，含完整过程数据）",
                task_type=task_type, need_production=need_production,
                production_spec=production_spec,
                status=status, applicant_user_id=applicant, creator_user_id="900002",
                owner_user_id="900002",
                demand_date=datetime.combine(TODAY + timedelta(days=demand_offset), time(18, 0)),
                created_at=datetime.combine(TODAY + timedelta(days=created_offset), time(9, 30)),
                queued_at=datetime.combine(TODAY + timedelta(days=created_offset), time(9, 30)),
                remark="演示任务",
            )
            db.add(task)
            db.flush()
            db.add(DesignTaskMember(task_id=task.id, user_id=applicant, member_role="applicant"))
            db.add(DesignTaskMember(task_id=task.id, user_id="900002", member_role="related"))
            db.add(DesignTaskTimeline(task_id=task.id, from_status=None, to_status=STATUS_QUEUED,
                                      operator_id="900002", operator_name="李静怡",
                                      remark="创建需求"))
            if purchase:
                task.purchase_no, task.purchase_owner = purchase["no"], purchase["owner"]
                for i, row in enumerate(purchase["items"]):
                    db.add(DesignTaskPurchaseItem(
                        task_id=task.id, item_name=row[0], spec=row[1], craft=row[2],
                        quantity=row[3], remark="演示采购明细", sort_order=i,
                    ))
            if install:
                total = 0.0
                for i, row in enumerate(install):
                    amount = round(row[1] * row[2], 2)
                    total += amount
                    db.add(DesignTaskInstallItem(
                        task_id=task.id, item_name=row[0], unit_price=row[1], quantity=row[2],
                        amount=amount, sort_order=i,
                    ))
                task.install_total = round(total, 2)
            if cancelled_reason:
                task.cancelled_at = datetime.now() - timedelta(days=1)
                task.cancelled_by = "900002"
                task.cancel_reason = cancelled_reason
            db.flush()
            return task

        # 覆盖全部状态 + 不同类型，便于逐页验证
        add_task("REQ-DEMO-001", "门诊大厅导诊标识更新", "signage", False, STATUS_QUEUED, "900004", 2, 0)
        add_task("REQ-DEMO-002", "内科病区健康宣教海报", "promotion", False, STATUS_COPY_CHECK, "100003", 4, -1)
        add_task("REQ-DEMO-003", "1 号楼三层科室牌调整", "signage", True, STATUS_DESIGNING, "100001",
                 6, -3, production_spec="亚克力 5mm，尺寸 300×200mm，丝印工艺")
        add_task("REQ-DEMO-004", "东院区体检中心导向设计", "floorplan", True, STATUS_REVIEWING, "100005",
                 9, -5, production_spec="铝板贴膜，含楼层索引与科室导向")
        add_task("REQ-DEMO-005", "儿科门诊卡通警示牌", "signage", True, STATUS_PENDING_PURCHASE, "100007",
                 12, -7, production_spec="PVC 板 UV 打印，圆角处理")
        purchasing = add_task(
            "REQ-DEMO-006", "外科病区宣传栏制作", "promotion", True, STATUS_PURCHASING, "100002",
            15, -10,
            production_spec="铝合金边框 + 磁性背板，1800×1200mm",
            purchase={"no": "CG-2026-0068", "owner": "900003", "items": [
                ("铝合金宣传栏边框", "1800×1200mm", "阳极氧化", 2),
                ("磁性背板", "1800×1200mm", "哑光白", 2),
                ("亚克力面板", "1800×1200mm", "3mm 透明", 2),
            ]},
        )
        add_task(
            "REQ-DEMO-007", "门诊二层导向标识安装", "signage", True, STATUS_INSTALLED, "100005",
            -20, -35,
            production_spec="不锈钢拉丝 2mm，尺寸 400×250mm",
            purchase={"no": "CG-2026-0042", "owner": "900003", "items": [
                ("楼层导向牌", "400×250mm", "不锈钢拉丝", 6),
                ("科室导向牌", "400×250mm", "不锈钢拉丝", 10),
            ]},
            install=[("楼层导向牌", 168.0, 6), ("科室导向牌", 132.5, 10)],
        )
        add_task(
            "REQ-DEMO-008", "院庆主视觉海报设计", "photo", False, STATUS_INSTALLED, "900004",
            -12, -20,
        )
        add_task(
            "REQ-DEMO-009", "地下车库临时指引牌", "signage", True, STATUS_CANCELLED, "100008",
            5, -8, production_spec="KT 板裱冷板，600×900mm",
            cancelled_reason="OA 申请取消，需求合并至 REQ-DEMO-001",
        )
        db.commit()
        # [新增 2026-10-20] 为脚本直接插入的任务补排队号并初始化月度计数器
        from app.services.queue_number_service import backfill_queue_numbers
        queue_stat = backfill_queue_numbers(db)
        db.commit()
        print(f"[data] 协作需求 {db.query(DesignTask).count()} 条"
              f"（采购单号：{purchasing.purchase_no}，排队号回填 {queue_stat['assigned']} 条）")

        # ── 汇总 ────────────────────────────────────────────────────
        from app.models.design_file import DesignFile

        print("\n=== 演示数据生成完成 ===")
        print(f"角色 {db.query(Role).count()} 个 / 账号 {db.query(User).count()} 个 / 人员 {db.query(Staff).count()} 份")
        print(f"科室 {db.query(Department).count()} 个 / 制度 {db.query(Regulation).count()} 条")
        print(f"标识 {db.query(Signage).count()} 条 / 设计文件 {db.query(DesignFile).count()} 个")
        print("\n可登录账号（口令统一：MedPal@2026，或登录页「测试账号快捷登录」）：")
        for emp_id, name, _, dept, roles, _, _ in DEMO_USERS:
            print(f"  {emp_id}  {name:<6} {' / '.join(roles):<20} {dept}")
        print(f"  {'admin':<7} 系统管理员  超级管理员")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="清空本地数据库并生成全套演示数据")
    parser.add_argument("--reset", action="store_true", help="清空数据库与 uploads（破坏性操作）")
    parser.add_argument("--yes", action="store_true", help="跳过交互确认")
    parser.add_argument("--no-photos", action="store_true", help="不生成图片/设计文件（更快）")
    args = parser.parse_args()

    from app.config import settings

    if settings.environment == "production":
        raise SystemExit("检测到 ENVIRONMENT=production，拒绝生成演示数据。")

    if not args.reset:
        raise SystemExit("为防止误删数据，请显式传入 --reset（会清空数据库与 uploads）。")

    if not args.yes:
        answer = input(
            "将清空 data/medical.db 与 data/uploads 下的全部数据（数据库会先自动备份）。\n"
            "确认继续？输入 yes 执行："
        ).strip().lower()
        if answer != "yes":
            raise SystemExit("已取消。")

    reset_all_data()
    build_all(with_photos=not args.no_photos)


if __name__ == "__main__":
    main()
