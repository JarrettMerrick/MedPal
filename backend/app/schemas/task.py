# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求排期：请求模型

[新增 2026-09-30] 说明几处刻意设计：

- 日期一律用字符串收（"YYYY-MM-DD" 或 ISO 时间串），由服务层统一解析：
  前端 antd DatePicker 的取值格式多变，集中解析比在每个字段上写校验器更好维护；
- 编辑接口中"字段未传 = 不修改"，传空串 = 清空（如清空需求时间改回先来先做）；
- 金额字段用 float 接收，服务层统一 round(2)。
"""

from pydantic import BaseModel, Field, field_validator


class PurchaseItemIn(BaseModel):
    """采购明细行：采购项目 / 规格 / 工艺 / 数量"""

    item_name: str = Field(..., max_length=200, description="采购项目")
    spec: str | None = Field(None, max_length=200, description="规格")
    craft: str | None = Field(None, max_length=200, description="工艺")
    quantity: float | None = Field(None, description="数量")
    remark: str | None = Field(None, max_length=200, description="备注")

    @field_validator("quantity")
    @classmethod
    def _check_quantity(cls, value):
        if value is not None and value < 0:
            raise ValueError("数量不能为负数")
        return value


class InstallItemIn(BaseModel):
    """安装结算行：只需要「采购价格」（项目 / 数量由采购明细带入，金额由后端计算）。

    [调整 2026-10-17] 验收明细不再是自由录入的多行，而是**沿用下单采购时的条目**：
    行数、项目名称、规格/工艺、数量都以 design_task_purchase_items 为准，
    本模型只接收每行对应的采购价格（unit_price）。
    item_name / quantity 仍保留为可选入参，仅为兼容旧客户端与「无采购明细」的历史任务；
    有采购明细时后端一律以采购明细覆盖，不接受客户端改名/改数量。
    """

    item_name: str | None = Field(None, max_length=200, description="安装项目（有采购明细时以采购明细为准）")
    unit_price: float | None = Field(None, description="采购价格（单价）")
    quantity: float | None = Field(None, description="数量（有采购明细时以采购明细为准）")
    remark: str | None = Field(None, max_length=200, description="备注")

    @field_validator("unit_price", "quantity")
    @classmethod
    def _check_non_negative(cls, value, info):
        if value is not None and value < 0:
            raise ValueError(f"{info.field_name} 不能为负数")
        return value


class PurchaseIn(BaseModel):
    """采购信息（物资需求单号 + 负责人 + 明细）"""

    # [调整 2026-11-03] 原「采购单号」改为「物资需求单号」；保留 purchase_no 兼容旧客户端
    purchase_no: str | None = Field(None, max_length=64, description="采购单号（旧字段，兼容保留）")
    material_req_no: str | None = Field(None, max_length=64, description="物资需求单号")
    purchase_owner: str | None = Field(None, max_length=64, description="采购负责人（工号）")
    items: list[PurchaseItemIn] = Field(default_factory=list, description="采购明细")


class InstallIn(BaseModel):
    """安装结算信息（明细多行，总价由后端合计）"""

    items: list[InstallItemIn] = Field(default_factory=list, description="安装明细")


class TaskFileRefIn(BaseModel):
    """关联文件库文件（"关联附件"）：只存引用，不复制文件"""

    file_ids: list[int] = Field(default_factory=list, description="文件库文件 ID 列表")
    note: str | None = Field(None, max_length=200, description="关联说明")


class TaskCreateIn(BaseModel):
    """新增需求（需求编号：有 OA 申请填 OA 编号，留空由系统自动生成）"""

    # [调整 2026-10-17] 编号改为可留空：现场存在无 OA 申请的需求，
    # 留空时由 task_service 自动生成 REQ-YYYYMMDD-NNN
    oa_no: str | None = Field(None, max_length=64, description="需求编号（OA 编号；留空自动生成）")
    # [新增 2026-11-03] 是否无 OA 申请单（true=无OA，false=有OA）
    has_oa: bool = Field(False, description="是否无 OA 申请单（true=无OA）")
    # [新增 2026-11-03] 物资需求单号（下单采购时填写）
    material_req_no: str | None = Field(None, max_length=64, description="物资需求单号")
    title: str = Field(..., max_length=200, description="需求标题")
    requirement: str | None = Field(None, description="需求说明 / 文案内容")
    applicant_user_id: str | None = Field(None, max_length=64, description="申请人账号（工号）")
    # [新增 2026-10-05] 项目负责人：取自「品牌部员工」角色的账号（可空，兼容存量与快速录入）
    owner_user_id: str | None = Field(None, max_length=64, description="项目负责人账号（不限角色，留空默认录入人）")
    # [调整 2026-11-04] 需求类型（原「任务类型」）：标识标牌 / 平面设计 / 视频拍摄 / 文案发表（可空）
    task_type: str | None = Field(
        None, max_length=20,
        description="需求类型：signage 标识标牌 / floorplan 平面设计 / photo 视频拍摄 / promotion 文案发表",
    )
    # [新增 2026-10-17] 是否需要制作 + 制作规格要求（需要制作时规格必填，服务层校验）
    need_production: bool = Field(False, description="是否需要制作")
    production_spec: str | None = Field(None, max_length=2000, description="制作规格要求（需要制作时填写）")
    member_ids: list[str] = Field(default_factory=list, description="关联账号（可多选）")
    demand_date: str | None = Field(None, description="需求时间（交付完成时间），可空")
    planned_finish_date: str | None = Field(None, description="计划完成日期（手工作废字段，兼容旧版前端）")
    # [新增 2026-09-30] 录入时可直接关联文件库已有文件
    file_ids: list[int] = Field(default_factory=list, description="关联的文件库文件 ID")
    remark: str | None = Field(None, description="备注")


class TaskUpdateIn(BaseModel):
    """编辑需求（未传字段不改；需求编号不可修改，保证审计链完整）"""

    title: str | None = Field(None, max_length=200)
    requirement: str | None = None
    applicant_user_id: str | None = Field(None, max_length=64)
    # [新增 2026-11-03] 物资需求单号
    material_req_no: str | None = Field(None, max_length=64, description="物资需求单号")
    # 传空串表示清空负责人；不传表示不修改
    owner_user_id: str | None = Field(None, max_length=64)
    # 传空串表示清空类型；不传表示不修改
    task_type: str | None = Field(None, max_length=20)
    # [新增 2026-10-17] 是否需要制作 / 制作规格要求；不传表示不修改
    need_production: bool | None = None
    production_spec: str | None = None
    member_ids: list[str] | None = None
    demand_date: str | None = None
    planned_finish_date: str | None = None
    # 传数组 = 覆盖式同步关联文件；不传 = 不改动
    file_ids: list[int] | None = None
    remark: str | None = None


class DesignFileReviewIn(BaseModel):
    """[新增 2026-11-04] 单个设计文件的审核判定"""

    attachment_id: int = Field(..., description="设计文件附件 ID")
    result: str = Field(..., max_length=16, description="approved 通过 / rejected 退回")
    remark: str | None = Field(None, max_length=500, description="退回原因（退回时必填）")


class TaskStatusIn(BaseModel):
    """状态流转（可携带采购 / 安装信息一并提交）"""

    to_status: str = Field(..., max_length=20, description="目标状态")
    remark: str | None = Field(None, description="说明（作废 / 回退时必填原因）")
    purchase: PurchaseIn | None = Field(None, description="流转到「已下单采购」时的采购信息")
    install: InstallIn | None = Field(None, description="流转到「已安装完成」时的结算明细")
    # [新增 2026-11-03] 采购完成时可填写的 PR 单号与供应商
    pr_no: str | None = Field(None, max_length=64, description="采购 PR 单号（可选）")
    supplier_name: str | None = Field(None, max_length=200, description="供应商名称（可选）")
    # [新增 2026-11-04] 「无需审核」显式标记：该场景本就没有审核结论，豁免审核文件必填校验
    skip_review: bool = Field(False, description="是否「无需审核」跳过审核文件校验")
    # [新增 2026-11-04] 设计文件逐份判定：必须覆盖全部待审核文件
    design_file_reviews: list[DesignFileReviewIn] | None = Field(
        None, description="设计文件审核判定列表（逐份通过/退回）",
    )
