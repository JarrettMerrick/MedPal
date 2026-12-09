# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求排期模型

[新增 2026-09-30] 品牌部协作需求排期系统
======================================
业务链路：员工在 OA 提交设计流程 → 领导审批通过 → 品牌部在本系统新增需求
（需求编号 = OA 编号；无 OA 申请时系统自动生成）→ 系统按「需求时间 / 生成时间」
自动排期 → 被关联的员工实时看到需求状态与队列位置 → 品牌部推进状态直到安装完成，
作废需求退出队列。

六张表：
    design_tasks                任务主表（状态 / 需求时间 / 采购单号 / 安装总价…）
    design_task_members         关联账号（决定"谁能看到这个任务"）
    design_task_purchase_items  采购明细（采购项目 / 规格 / 工艺 / 数量，多行）
    design_task_install_items   安装结算明细（单价 / 数量 / 金额，多行，合计回写主表）
    design_task_attachments     任务附件（OA 审批单、文案稿…）
    design_task_timeline        状态流转轨迹（跳步 / 回退 / 作废一律留痕）

设计取舍：
- **排期序号（seq）、紧急度、预计完成日期一律实时计算，不落库**：
  队列位置会随新任务插入而变化，落库必然出现"存的序号与真实位置不一致"；
  紧急度与预计完成日期同理（依赖"今天"与历史产能）。
- **金额只对 `task.view_amount` 开放**：采购单价、安装单价与总价属敏感数据，
  由接口层直接剔除字段（不是前端隐藏），详见 services/task_service.py。
- **状态进入时间逐列存储**（queued_at … cancelled_at）：统计各环节耗时、
  判断"停留排队中是否满 15 个工作日"都只查主表即可，无需回溯 timeline。
- 状态存**英文短码**（queued / copy_check / …），展示名在前端映射，
  避免中文入库后在做筛选与导出时出现口径不一致。
- 金额用 Float 存储（SQLite 场景），服务层统一 round(2)，避免 Decimal
  在 JSON 序列化时被输出成字符串导致前端无法直接参与计算。
"""

from sqlalchemy import (
    Boolean, Column, DateTime, Float, ForeignKey, Index, Integer, String, Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship

from app.database import Base
from app.utils import utc_now

# ── 任务状态 ─────────────────────────────────────────────────────────
# [调整 2026-10-17] 按「需求/生产流程」重构状态机，主流程为线性七步：
#   排队 → 核对文案 → 设计 → 待审核 → 待采购 → 采购中 → 任务完成
# 其中「待采购 / 采购中」只在 need_production=True（需要制作）时经过；
# 不需要制作的需求在「待审核」通过后直接进入「任务完成」。
STATUS_QUEUED = "queued"            # 排队（新建即进入，唯一参与排期序号计算的状态）
STATUS_COPY_CHECK = "copy_check"    # 核对文案
STATUS_DESIGNING = "designing"      # 设计
STATUS_REVIEWING = "reviewing"      # 待审核
STATUS_REVISING = "revising"        # 需修改（审核不通过/验收不通过，回炉重做）
STATUS_PENDING_PURCHASE = "pending_purchase"  # 待采购（仅需要制作的需求）
STATUS_PURCHASING = "purchasing"    # 采购中
STATUS_TO_CONFIRM = "to_confirm"    # 待验收（设计师填写验收明细后确认）
# 任务完成（终态）。状态码沿用 installed，原因：
#   1) 存量数据的 status 已是 installed，改码需要数据迁移且收益为零；
#   2) 安装结算明细（design_task_install_items）与"验收完成"是同一件事，
#      字段语义仍然成立；展示名统一由 STATUS_LABELS / 前端映射给出。
STATUS_INSTALLED = "installed"      # 任务完成（终态）
STATUS_CANCELLED = "cancelled"      # 已作废（终态，退出队列）

# 全部状态（列表筛选与校验使用；顺序即业务推进顺序）
ALL_STATUSES = (
    STATUS_QUEUED,
    STATUS_COPY_CHECK,
    STATUS_DESIGNING,
    STATUS_REVIEWING,
    STATUS_REVISING,
    STATUS_PENDING_PURCHASE,
    STATUS_PURCHASING,
    STATUS_TO_CONFIRM,
    STATUS_INSTALLED,
    STATUS_CANCELLED,
)

# 终态：不参与排期、不参与"未处理"提醒
TERMINAL_STATUSES = (STATUS_INSTALLED, STATUS_CANCELLED)

# 进行中（已离开排队队列但尚未终结）—— 列表页单独分组展示
ACTIVE_STATUSES = (
    STATUS_COPY_CHECK, STATUS_DESIGNING, STATUS_REVIEWING,
    STATUS_REVISING, STATUS_PENDING_PURCHASE, STATUS_PURCHASING,
    STATUS_TO_CONFIRM,
)

# ── 状态流转白名单（服务层 change_status 强制校验） ───────────────────
# 只描述「向前推进」的合法路径；作废（任意非终态 → cancelled）与
# 终态回退（仅超级管理员，用于纠错）在服务层单独处理。
#
# [调整 2026-11-03] 新增审核回退（revising）与验收确认（to_confirm）：
#   reviewing → revising   审核不通过，退回修改（回炉到 designing）
#   reviewing → to_confirm 不需要制作的需求，审核通过后直接待验收
#   purchasing → to_confirm 采购完成后进入待验收（不再直接完成）
#   to_confirm → installed  验收确认通过（设计师填写验收明细后确认）
#   to_confirm → revising   验收不通过，退回修改
ALLOWED_TRANSITIONS = {
    STATUS_QUEUED: (STATUS_COPY_CHECK,),
    STATUS_COPY_CHECK: (STATUS_DESIGNING,),
    STATUS_DESIGNING: (STATUS_REVIEWING,),
    STATUS_REVIEWING: (
        STATUS_PENDING_PURCHASE, STATUS_TO_CONFIRM, STATUS_REVISING,
    ),
    STATUS_REVISING: (STATUS_DESIGNING,),
    STATUS_PENDING_PURCHASE: (STATUS_PURCHASING,),
    STATUS_PURCHASING: (STATUS_TO_CONFIRM,),
    STATUS_TO_CONFIRM: (STATUS_INSTALLED, STATUS_REVISING),
}

# 每个流转对应的操作名（审计日志 / 通知文案 / 前端按钮共用一份口径）
TRANSITION_ACTIONS = {
    (STATUS_QUEUED, STATUS_COPY_CHECK): "开始任务",
    (STATUS_COPY_CHECK, STATUS_DESIGNING): "文案核对完成",
    (STATUS_DESIGNING, STATUS_REVIEWING): "提交审核",
    (STATUS_REVIEWING, STATUS_PENDING_PURCHASE): "审核完成",
    (STATUS_REVIEWING, STATUS_TO_CONFIRM): "审核通过",
    (STATUS_REVIEWING, STATUS_REVISING): "退回修改",
    (STATUS_REVISING, STATUS_DESIGNING): "重新设计",
    (STATUS_PENDING_PURCHASE, STATUS_PURCHASING): "提交采购单",
    (STATUS_PURCHASING, STATUS_TO_CONFIRM): "采购完成",
    (STATUS_TO_CONFIRM, STATUS_INSTALLED): "验收确认",
    (STATUS_TO_CONFIRM, STATUS_REVISING): "验收不通过",
}

# ── 状态中文名（后端提示语与导出使用；前端另有一份用于界面映射） ─────────
STATUS_LABELS = {
    STATUS_QUEUED: "排队",
    STATUS_COPY_CHECK: "核对文案",
    STATUS_DESIGNING: "设计中",
    STATUS_REVIEWING: "待审核",
    STATUS_REVISING: "需修改",
    STATUS_PENDING_PURCHASE: "待下采购订单",
    STATUS_PURCHASING: "采购处理中",
    STATUS_TO_CONFIRM: "待验收",
    STATUS_INSTALLED: "任务完成",
    STATUS_CANCELLED: "已作废",
}

# ── 关联人在任务中的角色 ────────────────────────────────────────────
MEMBER_ROLE_APPLICANT = "applicant"  # 申请人（OA 提交人）
MEMBER_ROLE_RELATED = "related"      # 相关人（需同步知晓的其他人）

# ── 需求类型（原「任务类型」）────────────────────────────────────────
# [新增 2026-10-05] 品牌部的四类工作：标识标牌 / 平面设计 / 视频拍摄 / 文案发表。
# [调整 2026-11-04] 对外名称由「任务类型」改为「需求类型」，四类选项的中文名
# 同步改为完整表述。英文短码保持不变（signage/floorplan/photo/promotion），
# 因此存量数据无需迁移，仅展示层文案变化。
TASK_TYPE_SIGNAGE = "signage"        # 标识标牌（各类标识牌 / 导视 / 标牌）
TASK_TYPE_FLOORPLAN = "floorplan"    # 平面设计（平面图 / 布局图 / 视觉设计）
TASK_TYPE_PHOTO = "photo"            # 视频拍摄（照片 / 视频拍摄）
TASK_TYPE_PROMOTION = "promotion"    # 文案发表（文案撰写 / 公众号 / 宣传物料）

TASK_TYPES = (
    TASK_TYPE_SIGNAGE, TASK_TYPE_FLOORPLAN, TASK_TYPE_PHOTO, TASK_TYPE_PROMOTION,
)

TASK_TYPE_LABELS = {
    TASK_TYPE_SIGNAGE: "标识标牌",
    TASK_TYPE_FLOORPLAN: "平面设计",
    TASK_TYPE_PHOTO: "视频拍摄",
    TASK_TYPE_PROMOTION: "文案发表",
}


class DesignTask(Base):
    """协作需求主表（类名沿用 DesignTask）"""

    __tablename__ = "design_tasks"
    __table_args__ = (
        # 队列查询：按状态筛选 + 按生成时间排序
        Index("ix_design_task_status_created", "status", "created_at"),
        # 逾期与需求时间区间筛选
        Index("ix_design_task_demand_date", "demand_date"),
        # 「我申请的任务」入口
        Index("ix_design_task_applicant", "applicant_user_id"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True, comment="任务ID")
    # [调整 2026-10-17] 需求编号：有 OA 申请时 = OA 编号（一个 OA 编号只允许一个需求）；
    # 没有 OA 申请时由系统自动生成（REQ-YYYYMMDD-NNN），保证每条需求都有可引用编号
    oa_no = Column(
        String(64), nullable=False, unique=True, index=True,
        comment="需求编号（OA 编号或系统自动生成 REQ-YYYYMMDD-NNN）",
    )
    title = Column(String(200), nullable=False, comment="需求标题")
    requirement = Column(Text, nullable=True, comment="需求说明 / 文案内容")

    # [新增 2026-10-20] 排队号：YYMM + 当月三位序号（如 2610041 = 26 年 10 月第 41 个任务）。
    # 建单时由「月度计数器」一次性分配并落库，之后不再变动：
    # 若实时按创建顺序现算，删除历史任务会让其它任务的号前移，已对外引用的号码就对不上了。
    queue_no = Column(String(10), nullable=True, index=True, comment="排队号：YYMM+当月三位序号")

    applicant_user_id = Column(String(64), nullable=True, comment="申请人账号（工号）")
    creator_user_id = Column(String(64), nullable=True, comment="录入人账号（工号）")

    # 需求时间 = 要求安装交付完成的时间；为空表示无固定需求时间（按生成时间先来先做）
    demand_date = Column(DateTime, nullable=True, comment="需求时间（交付完成时间）；NULL=无固定需求")

    status = Column(
        String(20), nullable=False, default=STATUS_QUEUED, index=True,
        comment="状态：queued 排队 / copy_check 核对文案 / designing 设计 / "
                "reviewing 待审核 / revising 需修改 / pending_purchase 待采购 / "
                "purchasing 采购中 / to_confirm 待验收 / "
                "installed 任务完成 / cancelled 已作废",
    )

    # ── 采购 ────────────────────────────────────────────────────────
    purchase_no = Column(String(64), nullable=True, comment="采购单号")
    purchase_owner = Column(String(64), nullable=True, comment="采购负责人账号（工号）")
    # [新增 2026-11-03] 物资需求单号（下单采购时填写）
    material_req_no = Column(String(64), nullable=True, comment="物资需求单号")
    # [新增 2026-11-03] 采购 PR 单号（采购完成时填写，可选）
    pr_no = Column(String(64), nullable=True, comment="采购 PR 单号")
    # [新增 2026-11-03] 供应商名称（从系统供应商中选取，可选）
    supplier_name = Column(String(200), nullable=True, comment="供应商名称")
    # [新增 2026-11-03] 供应商联系人与电话（选供应商时快照，避免供应商信息变更后历史单据跟着变）
    supplier_contact = Column(String(100), nullable=True, comment="供应商联系人")
    supplier_phone = Column(String(50), nullable=True, comment="供应商电话")

    # ── 安装结算 ────────────────────────────────────────────────────
    install_total = Column(Float, nullable=True, comment="安装总价（安装明细自动合计，仅品牌部可见）")

    # [新增 2026-10-05] 项目负责人：任务归属到具体的人（可空，兼容存量任务）
    # [调整 2026-10-05] **不限角色**：可指派给任意启用账号（含跨科室协作的外包/领导）；
    # 录入时未指定则默认为录入人自己（由 task_service.create_task 兜底）。
    owner_user_id = Column(
        String(64), nullable=True, index=True,
        comment="项目负责人账号（工号，不限角色，默认录入人）",
    )

    # ── 外网协作站来源（[新增 2026-10-30]）──────────────────────────
    # manual=内网录入 / external=外网 Portal 回传导入。
    source = Column(
        String(20), nullable=False, default="manual", server_default="manual",
        comment="数据来源：manual 内网录入 / external 外网回传",
    )
    # 外网提交记录级幂等键（client_uuid），唯一索引见 database.ensure_extra_indexes
    external_ref = Column(String(64), nullable=True, comment="外网 client_uuid（幂等键）")
    external_no = Column(String(64), nullable=True, index=True, comment="外网需求编号 WX-YYYYMMDD-NNN")
    external_submitter = Column(String(100), nullable=True, comment="外网提交人展示名(账号)")
    external_submitted_at = Column(DateTime, nullable=True, comment="外网提交时间")
    # 是否允许随 baseline 下发到外网；外网导入的任务固定为 1
    external_visible = Column(
        Boolean, nullable=False, default=False, server_default="0",
        comment="是否共享到外网（1 是 / 0 否）",
    )
    external_synced_at = Column(DateTime, nullable=True, comment="最近一次进入基线的时间")

    # [新增 2026-10-05] 任务类型：标识 / 平面 / 拍摄 / 宣传（可空，兼容存量任务）
    task_type = Column(
        String(20), nullable=True, index=True,
        comment="任务类型：signage 标识 / floorplan 平面 / photo 拍摄 / promotion 宣传",
    )

    # [新增 2026-10-17] 是否需要制作 + 制作规格要求：
    # 现场反馈部分需求只需出图/出方案、无需进入制作环节；勾选"需要制作"时
    # 必须填写规格要求（材质/尺寸/工艺/安装等），供制作方报价与施工。
    need_production = Column(
        Boolean, nullable=False, default=False,
        comment="是否需要制作：1 需要 / 0 不需要",
    )
    production_spec = Column(Text, nullable=True, comment="制作规格要求（需要制作时填写）")

    # 品牌部手工填写的计划完成日期；为空时前端展示系统估算值（并标注"系统估算"）
    planned_finish_date = Column(DateTime, nullable=True, comment="计划完成日期（手工填写）")

    # ── 各状态进入时间（耗时统计与提醒判定） ─────────────────────────
    queued_at = Column(DateTime, nullable=True, comment="进入「排队」时间")
    copy_check_at = Column(DateTime, nullable=True, comment="进入「核对文案」时间")
    designing_at = Column(DateTime, nullable=True, comment="进入「设计」时间")
    reviewing_at = Column(DateTime, nullable=True, comment="进入「待审核」时间")
    revising_at = Column(DateTime, nullable=True, comment="进入「需修改」时间")
    # [新增 2026-10-17] 待采购环节的进入时间（不需要制作的需求不会写入）
    pending_purchase_at = Column(DateTime, nullable=True, comment="进入「待采购」时间")
    purchasing_at = Column(DateTime, nullable=True, comment="进入「采购中」时间")
    to_confirm_at = Column(DateTime, nullable=True, comment="进入「待验收」时间")
    installed_at = Column(DateTime, nullable=True, comment="进入「任务完成」时间")

    # ── 作废 ────────────────────────────────────────────────────────
    cancelled_at = Column(DateTime, nullable=True, comment="作废时间")
    cancelled_by = Column(String(64), nullable=True, comment="作废操作人工号")
    cancel_reason = Column(Text, nullable=True, comment="作废原因")

    remark = Column(Text, nullable=True, comment="备注")

    # ── 提醒节流（避免每日重复打扰） ─────────────────────────────────
    last_idle_notify_at = Column(DateTime, nullable=True, comment="上次「停留过久」提醒时间")
    last_overdue_notify_at = Column(DateTime, nullable=True, comment="上次「已逾期」提醒时间")

    created_at = Column(DateTime, default=utc_now, index=True, comment="生成时间（UTC，排期基准）")
    updated_at = Column(DateTime, default=utc_now, onupdate=utc_now, comment="更新时间（UTC）")

    members = relationship(
        "DesignTaskMember", back_populates="task", cascade="all, delete-orphan",
    )
    purchase_items = relationship(
        "DesignTaskPurchaseItem", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignTaskPurchaseItem.sort_order",
    )
    install_items = relationship(
        "DesignTaskInstallItem", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignTaskInstallItem.sort_order",
    )
    attachments = relationship(
        "DesignTaskAttachment", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignTaskAttachment.id",
    )
    # [新增 2026-11-04] 设计文件审核历史：逐份逐轮留痕，附件被清理后仍保留
    file_reviews = relationship(
        "DesignFileReview", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignFileReview.id",
    )
    file_refs = relationship(
        "DesignTaskFileRef", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignTaskFileRef.id",
    )
    timeline = relationship(
        "DesignTaskTimeline", back_populates="task", cascade="all, delete-orphan",
        order_by="DesignTaskTimeline.id",
    )


class DesignTaskMember(Base):
    """任务关联账号：决定普通员工能否看到该任务（品牌部看全部）"""

    __tablename__ = "design_task_members"
    __table_args__ = (
        UniqueConstraint("task_id", "user_id", name="uq_design_task_member"),
        # 「我的任务」查询：按人查任务
        Index("ix_design_task_member_user", "user_id"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(String(64), nullable=False, comment="关联账号（工号）")
    member_role = Column(
        String(20), nullable=False, default=MEMBER_ROLE_RELATED,
        comment="关联角色：applicant 申请人 / related 相关人",
    )
    created_at = Column(DateTime, default=utc_now, comment="创建时间（UTC）")

    task = relationship("DesignTask", back_populates="members")


class DesignTaskPurchaseItem(Base):
    """采购明细行：采购项目 / 规格 / 工艺 / 数量"""

    __tablename__ = "design_task_purchase_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    item_name = Column(String(200), nullable=False, comment="采购项目")
    spec = Column(String(200), nullable=True, comment="规格")
    craft = Column(String(200), nullable=True, comment="工艺")
    quantity = Column(Float, nullable=True, comment="数量")
    remark = Column(String(200), nullable=True, comment="备注")
    sort_order = Column(Integer, nullable=False, default=0, comment="展示顺序")

    task = relationship("DesignTask", back_populates="purchase_items")


class DesignTaskInstallItem(Base):
    """安装结算明细行：项目 / 单价 / 数量 / 金额（仅品牌部可见）"""

    __tablename__ = "design_task_install_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    item_name = Column(String(200), nullable=False, comment="安装项目")
    unit_price = Column(Float, nullable=True, comment="单价（仅品牌部可见）")
    quantity = Column(Float, nullable=True, comment="数量")
    amount = Column(Float, nullable=True, comment="金额 = 单价 × 数量（仅品牌部可见）")
    remark = Column(String(200), nullable=True, comment="备注")
    sort_order = Column(Integer, nullable=False, default=0, comment="展示顺序")

    task = relationship("DesignTask", back_populates="install_items")


class DesignTaskAttachment(Base):
    """任务附件（OA 审批单、文案稿等）

    落盘路径：<DATA_ROOT>/uploads/tasks/<task_id>/<文件名>
    访问控制：main.py 的 _can_access_upload_path 按任务可见性校验，
    即"品牌部 或 该任务关联人"方可下载。
    """

    __tablename__ = "design_task_attachments"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    file_name = Column(String(255), nullable=False, comment="原始文件名")
    file_path = Column(String(500), nullable=False, comment="访问路径（/uploads/tasks/…）")
    file_size = Column(Integer, nullable=True, comment="文件大小（字节）")
    content_type = Column(String(100), nullable=True, comment="MIME 类型")
    uploader_id = Column(String(64), nullable=True, comment="上传人工号")
    # [新增 2026-10-20] 附件用途：attachment=普通附件 / review_shot=审核聊天截图。
    # 审核截图在「提交审核」时可选上传，详情页独立展示，避免与普通附件混在一起。
    # 存量数据由启动自动补列时的 DEFAULT 'attachment' 覆盖。
    purpose = Column(
        String(20), nullable=False, default="attachment", server_default="attachment",
        comment="用途：attachment 普通附件 / review_shot 审核聊天截图",
    )
    # ── 外网协作站来源（[新增 2026-10-30]）──────────────────────────
    source = Column(
        String(20), nullable=False, default="manual", server_default="manual",
        comment="来源：manual 内网 / external 外网回传",
    )
    external_ref = Column(String(64), nullable=True, comment="外网附件 file_uuid（幂等键）")
    sha256 = Column(String(64), nullable=True, comment="文件 SHA256（去重与校验）")
    external_uploader = Column(String(100), nullable=True, comment="外网上传人展示名(账号)")
    # 只有勾选"允许外发"的普通附件才会随 baseline 下发
    external_visible = Column(
        Boolean, nullable=False, default=False, server_default="0",
        comment="是否允许随 baseline 下发到外网",
    )
    created_at = Column(DateTime, default=utc_now, comment="上传时间（UTC）")

    # ── [新增 2026-11-04] 设计文件逐份审核 ──────────────────────────
    # 仅 purpose='design_file' 的行使用；其余用途恒为 NULL。
    # 审核通过的文件才登记进「文件管理」，未通过/待审核的只挂在任务上。
    review_status = Column(
        String(16), nullable=True,
        comment="设计文件审核状态：pending 待审核 / approved 已通过 / rejected 已退回",
    )
    review_remark = Column(String(500), nullable=True, comment="退回原因")
    reviewed_by = Column(String(64), nullable=True, comment="审核人工号")
    reviewed_at = Column(DateTime, nullable=True, comment="审核时间（UTC）")
    review_round = Column(
        Integer, nullable=False, default=1, server_default="1",
        comment="审核轮次（同一文件多轮退回时递增）",
    )
    # [新增 2026-11-04] 退回文件的保留期治理标记，便于定时任务筛选与留痕
    rejected_at = Column(DateTime, nullable=True, comment="被退回时间（保留期起算点）")
    compressed_at = Column(DateTime, nullable=True, comment="退回文件压缩时间（满 90 天）")
    purged_at = Column(DateTime, nullable=True, comment="退回文件清理时间（满 365 天）")

    task = relationship("DesignTask", back_populates="attachments")


class DesignFileReview(Base):
    """[新增 2026-11-04] 设计文件审核历史（逐份逐轮留痕）。

    与附件上的 review_status 的区别：
      - 附件字段表示**当前**审核结论，供列表/详情快速展示；
      - 本表记录**每一轮**判定（谁、何时、通过还是退回、为什么），
        文件被 365 天清理后本表仍保留，保证审核过程可追溯。
    """

    __tablename__ = "design_file_reviews"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(
        Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    # 清理后附件记录会消失，故不设外键约束，仅保留可空 ID 便于追溯
    attachment_id = Column(Integer, nullable=True, index=True, comment="附件 ID（清理后置空）")
    file_name = Column(String(255), nullable=True, comment="审核时的文件名快照")
    round = Column(Integer, nullable=False, default=1, comment="审核轮次")
    result = Column(String(16), nullable=False, comment="approved 通过 / rejected 退回")
    remark = Column(String(500), nullable=True, comment="退回原因或审核说明")
    reviewer_id = Column(String(64), nullable=True, comment="审核人工号")
    reviewer_name = Column(String(100), nullable=True, comment="审核人姓名快照")
    created_at = Column(DateTime, default=utc_now, comment="判定时间（UTC）")

    task = relationship("DesignTask", back_populates="file_reviews")


class DesignTaskTimeline(Base):
    """状态流转轨迹：跳步、回退、作废、恢复一律留痕"""

    __tablename__ = "design_task_timeline"
    __table_args__ = (
        Index("ix_design_task_timeline_task_time", "task_id", "created_at"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False)
    from_status = Column(String(20), nullable=True, comment="原状态；NULL 表示任务创建")
    to_status = Column(String(20), nullable=False, comment="目标状态")
    operator_id = Column(String(64), nullable=True, comment="操作人工号")
    operator_name = Column(String(64), nullable=True, comment="操作人姓名（冗余存储，便于展示）")
    remark = Column(Text, nullable=True, comment="说明（如作废原因、回退原因）")
    created_at = Column(DateTime, default=utc_now, index=True, comment="操作时间（UTC）")

    task = relationship("DesignTask", back_populates="timeline")


# 任务附件允许的扩展名与 MIME（独立于人员照片的 700×700 最小分辨率限制）
TASK_ATTACHMENT_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".pdf", ".docx", ".xlsx", ".zip"}
TASK_ATTACHMENT_CONTENT_TYPES = {
    "image/jpeg", "image/png", "image/webp",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/zip", "application/x-zip-compressed",
}

# 附件数量上限（单任务）
TASK_ATTACHMENT_MAX_COUNT = 20

# 关联文件库文件的数量上限（单任务）
TASK_FILE_REF_MAX_COUNT = 50


class DesignTaskFileRef(Base):
    """任务关联的设计文件（引用文件库已有文件，不复制物理文件）

    [新增 2026-09-30] 任务的"附件"有两种来源：
      1. **上传新文件** → design_task_attachments（落盘在 uploads/tasks/<任务ID>/）；
      2. **关联已有文件** → 本表（指向 design_files，磁盘只存一份，与标识引用共享同一份文件）。

    两条约束：
      - 关联关系随任务可见性展示，但**下载仍受文件库权限（file.view）约束** ——
        没有文件库权限的关联人能看到"关联了哪个文件"，但点下载会被拒绝；
      - 文件库的引用保护会把本表的引用一并计入（见 design_file_service._reference_counts），
        避免"被任务关联的文件"被误删；文件被彻底删除后，本表残留引用会在展示时
        标注为"文件已不存在"，不会导致任务详情报错。
    """

    __tablename__ = "design_task_file_refs"
    __table_args__ = (
        # 同一任务不重复关联同一文件（重复提交视为幂等）
        UniqueConstraint("task_id", "file_id", name="uq_design_task_file_ref"),
        # 文件库按文件反查被哪些任务引用（引用保护与详情展示）
        Index("ix_design_task_file_ref_file", "file_id"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(Integer, ForeignKey("design_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id = Column(Integer, ForeignKey("design_files.id"), nullable=False, comment="文件库文件ID（design_files.id）")
    note = Column(String(200), nullable=True, comment="关联说明（如：最终版、客户确认稿）")
    created_by = Column(String(64), nullable=True, comment="操作人工号")
    created_at = Column(DateTime, default=utc_now, comment="关联时间（UTC）")

    task = relationship("DesignTask", back_populates="file_refs")
