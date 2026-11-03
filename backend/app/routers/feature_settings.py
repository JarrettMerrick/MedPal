# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""功能开关路由（系统设置 → 功能开关）。

- `GET /api/public/features`   免登录：读取各功能启停状态，供前端菜单/入口按开关显隐；
- `GET /api/feature-settings`  需 system.config：设置页汇总（当前开关 + 功能元信息）。

设计说明：
- 保存复用现有 `PUT /api/system-config/{key}`（同样要求 system.config），不新增写端点；
- 开关是**单位级**控制，与角色级的 feature.* 权限点互为两层，两者都通过才放行；
- 接口层的强制校验统一在 `main.py` 通过 `include_router(dependencies=...)` 挂载，
  见 `require_feature_enabled`，避免逐个接口漏挂。
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import PERM_SYSTEM_CONFIG, get_current_user, has_permission
from app.models.user import User
from app.services.system_config_service import FEATURE_CONFIG_KEYS, get_feature_flags

router = APIRouter(tags=["功能开关"])

# 角色级门禁：所有功能开关共用**同一个**权限点（需求：合并为一个权限，命名为「功能开关」）。
# 早前按功能拆分的 feature.messages / feature.signage / feature.regulation 已废弃，
# 由 role_initializer 的合并迁移统一折算到本权限点。
FEATURE_ACCESS_PERMISSION = "feature.access"

# 功能元信息：设置页按此顺序渲染。
# 新增一个功能开关时，只需在此登记 + 在 system_config_service 里加配置 key，
# 前端设置页会自动多出一张卡片，无需改动前端（角色级门禁仍复用上面那一个权限点）。
FEATURE_META = [
    {
        "key": "messages",
        "config_key": FEATURE_CONFIG_KEYS["messages"],
        "label": "站内信",
        "applies_to": "左侧菜单「站内信」与顶部消息铃铛",
        "description": (
            "系统通知、私发与群发的统一消息中心。关闭后：菜单与铃铛入口隐藏，"
            "相关接口返回 403。历史消息数据保留，重新开启即可继续查看。"
        ),
    },
    {
        "key": "signage",
        "config_key": FEATURE_CONFIG_KEYS["signage"],
        "label": "标识平面与标识设置",
        "applies_to": "左侧菜单「标识平面」「标识设置」两个分组",
        "description": (
            "合并控制「标识平面」（标识总览 / 标识管理 / 标识标记 / 维修记录 / 标识预警 / 标识巡检）"
            "与「标识设置」（院区管理 / 平面设置 / 标识分类 / 供应商设置）。"
            "关闭后两个分组一并隐藏，相关接口返回 403。"
        ),
    },
    {
        "key": "regulation",
        "config_key": FEATURE_CONFIG_KEYS["regulation"],
        "label": "制度牌",
        "applies_to": "左侧菜单「制度管理」（含数据管理中的制度导出/导入模板）",
        "description": (
            "制度牌（制度管理）模块：制度列表、制度详情、版本历史与类别维护。"
            "关闭后：菜单入口隐藏，制度相关接口与「数据管理」中的制度导出/导入一并返回 403。"
            "已有制度数据不会删除，重新开启即可继续使用。"
        ),
    },
    {
        "key": "tasks",
        "config_key": FEATURE_CONFIG_KEYS["tasks"],
        "label": "协作需求",
        "applies_to": "左侧菜单「协作需求」与工作台的任务卡片",
        "description": (
            "品牌部协作需求排期：需求录入、自动排期（需求时间/生成时间）、"
            "状态流转（排队 → 核对文案 → 设计 → 待审核 → 待采购 → 采购中 → 任务完成）、"
            "采购与验收明细、附件与流转轨迹。关闭后：菜单入口与工作台卡片隐藏，任务相关接口返回 403。"
            "任务数据不会删除，重新开启即可继续使用。"
        ),
    },
    {
        # [新增 2026-10-17] 文件管理由「标识平面」类目迁出，改为独立开关：
        # 单位可以单独关闭文件库而不影响标识平面相关功能。
        "key": "file",
        "config_key": FEATURE_CONFIG_KEYS["file"],
        "label": "文件管理",
        "applies_to": "左侧菜单「文件管理」及任务详情中的「关联文件」",
        "description": (
            "设计文件集中管理：分类 / 标签 / 版本 / 回收站 / 标准设计文件，"
            "以及任务详情里的关联文件。关闭后：菜单入口隐藏，文件库与文件分类接口返回 403。"
            "已上传文件不会被删除，重新开启即可继续查看。"
        ),
    },
    {
        # [新增 2026-10-21] 公告开关：单位可按需停用公告能力
        # （关闭后不再有登录弹窗，菜单「历史公告」一并隐藏）。
        "key": "announcement",
        "config_key": FEATURE_CONFIG_KEYS["announcement"],
        "label": "系统公告",
        "applies_to": "左侧菜单「历史公告」、工作台「公告栏」与登录后的公告弹窗",
        "description": (
            "系统公告：工作台公告栏展示最近一次发布的公告，登录时强制阅读最新公告弹窗，"
            "历史公告页可查阅全部公告（未读加粗）。"
            "关闭后：公告栏与菜单入口一并隐藏、不再弹出公告，公告相关接口返回 403。"
            "已发布公告不会删除，重新开启即可继续查看。"
        ),
    },
    {
        # [新增 2026-10-21] 宣传物料：医院标准宣传素材的集中管理
        "key": "promo",
        "config_key": FEATURE_CONFIG_KEYS["promo"],
        "label": "宣传物料",
        "applies_to": "左侧菜单「品牌协作 → 宣传物料」",
        "description": (
            "集中管理医院标准宣传物料：宣传视频、宣传折页、宣传手册、医院 Logo、"
            "PPT 模板与各类医院照片；所有人员可查看与下载，仅品牌部员工与超级管理员可维护。"
            "关闭后：菜单入口隐藏，物料相关接口返回 403；已上传物料不会删除，"
            "重新开启即可继续查看。"
        ),
    },
    {
        # [新增 2026-11-02] 公网服务：合并「采集包导入」与「外网同步」为 MFRP服务
        "key": "mfrp",
        "config_key": FEATURE_CONFIG_KEYS["mfrp"],
        "label": "公网服务",
        "applies_to": "左侧菜单「系统 → MFRP服务」（采集包导入 / 外网同步）",
        "description": (
            "MFRP服务：外网 H5 采集包导入、外网协作站基线/回传同步与账号映射。"
            "关闭后：菜单入口隐藏，采集包导入与外网同步接口返回 403；"
            "已导入数据与外网账号不会删除，重新开启即可继续使用。"
        ),
    },
]


@router.get("/api/public/features")
def get_public_features(db: Session = Depends(get_db)):
    """公开特性开关（免登录）。

    仅暴露「各功能是否启用」这几个布尔值，不含任何敏感信息；
    目的是让前端在首屏（含登录页、强制改密页）即可决定菜单与入口的显隐，
    避免出现"先渲染全部菜单、再闪一下消失"的观感问题。
    """
    return get_feature_flags(db)


@router.get("/api/feature-settings")
def get_feature_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """功能开关设置页汇总（需系统配置权限）"""
    if not has_permission(current_user, PERM_SYSTEM_CONFIG):
        raise HTTPException(status_code=403, detail="权限不足")

    flags = get_feature_flags(db)
    return {
        # 角色级门禁：所有功能开关共用的同一个权限点（供设置页提示管理员前往「角色管理」授权）
        "permission": FEATURE_ACCESS_PERMISSION,
        "features": [
            {**item, "enabled": flags.get(item["key"], True)}
            for item in FEATURE_META
        ]
    }
