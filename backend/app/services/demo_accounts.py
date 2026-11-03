# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""演示 / 测试账号白名单（登录页「快捷登录」的数据源）。

[新增 2026-10-20] 本地手工测试时反复输入工号与密码成本很高，
登录页因此提供「一键以某个角色登录」的入口。

安全约束（缺一不可，任何一条不满足都不会放行）：
  1. 环境闸门：`settings.environment != "production"` 且 `settings.demo_login_enabled`
     未被显式关闭。生产环境即使误设 ENABLE_DEMO_LOGIN=true 也恒不可用；
  2. 工号白名单：只允许本模块 DEMO_ACCOUNTS 中列出的工号，
     不接受任意工号（避免变成「无密码登录任意账号」的后门）；
  3. 账号有效性：账号必须存在且 is_active=True。

白名单与 `backend/scripts/seed_demo_data.py` 生成的演示账号保持一致：
如手工改动过工号，请同步修改此处，否则登录页不会展示该入口。
"""

from app.config import settings

# 演示账号：工号 / 登录页展示的角色标签 / 用途说明
DEMO_ACCOUNTS: tuple[dict[str, str], ...] = (
    {
        "employee_id": "admin",
        "label": "超级管理员",
        "description": "全部权限：账号、角色、制度、标识、任务与系统设置",
    },
    {
        "employee_id": "900001",
        "label": "科室管理员",
        "description": "管辖内科、外科的人员与科室资料，可审核本科室变更",
    },
    {
        "employee_id": "900002",
        "label": "品牌部员工",
        "description": "协作需求全流程推进（含采购、验收与金额查看）",
    },
    {
        "employee_id": "900003",
        "label": "采购职能",
        "description": "填写采购单与验收价格，不含金额汇总与人员管理",
    },
    {
        "employee_id": "900004",
        "label": "职员",
        "description": "查看本科室人员与制度，接收与自己相关的任务",
    },
    {
        "employee_id": "900005",
        "label": "员工 + 采购",
        "description": "多角色账号：验证多角色菜单可见性与顶栏角色徽标",
    },
)

_DEMO_BY_ID: dict[str, dict[str, str]] = {
    item["employee_id"]: item for item in DEMO_ACCOUNTS
}


def demo_login_available() -> bool:
    """快捷登录是否可用（环境闸门 + 配置开关，二者都满足才开放）。"""
    return bool(settings.demo_login_enabled) and settings.environment != "production"


def is_demo_account(employee_id: str | None) -> bool:
    """工号是否在白名单内（仅做格式层面的判断，不代表账号真实存在）。"""
    return (employee_id or "").strip() in _DEMO_BY_ID


def get_demo_meta(employee_id: str | None) -> dict[str, str] | None:
    """取演示账号的展示元信息（label / description）。"""
    return _DEMO_BY_ID.get((employee_id or "").strip())
