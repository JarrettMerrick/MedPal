# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

import logging
import re
from typing import Optional

from sqlalchemy.orm import Session

from app.config import settings
from app.models.system_config import SystemConfig

logger = logging.getLogger("system_config")

# ── 品牌（单位信息）配置 key ──────────────────────────────────────
# [新增 2026-09-10] 系统设置模块：单位名称（中/英）、系统名称与单位 Logo 公开访问路径。
# 数据仍复用 system_configs 表（key/value），无需新建表与数据迁移。
ORG_NAME_CN_KEY = "org_name_cn"
ORG_NAME_EN_KEY = "org_name_en"
SYSTEM_NAME_KEY = "system_name"
ORG_LOGO_URL_KEY = "org_logo_url"
# [新增 2026-09-12] 宣传标语（Slogan）：显示在登录页与已登录页面底部。
# 整串均可编辑（含「MedPal —」前缀），清空后前端不渲染该区域。
ORG_SLOGAN_KEY = "org_slogan"
# 宣传标语内置默认值：首次初始化时预置，开箱即用；管理员可修改或清空隐藏。
DEFAULT_ORG_SLOGAN = "MedPal — 让医院宣传更有序、更高效。"
# 名称类 key：写入时统一剔除 HTML 标签与控制字符。
# [调整 2026-09-12] 标语会直接渲染进页面文本，纳入本集合以获得同等防注入清洗。
BRANDING_NAME_KEYS = frozenset({
    ORG_NAME_CN_KEY, ORG_NAME_EN_KEY, SYSTEM_NAME_KEY, ORG_SLOGAN_KEY,
})
BRANDING_CONFIG_KEYS = frozenset({
    ORG_NAME_CN_KEY, ORG_NAME_EN_KEY, SYSTEM_NAME_KEY, ORG_LOGO_URL_KEY, ORG_SLOGAN_KEY,
})

# ── 账号设置配置 key ──────────────────────────────────────────────
# [新增 2026-09-10] 账号设置模块：新建账号默认口令模板 + 登录页注册开关。
DEFAULT_PASSWORD_TEMPLATE_KEY = "default_password_template"
REGISTRATION_ENABLED_KEY = "registration_enabled"
# 口令模板为空时的内置回退值（未配置即使用它）
DEFAULT_PASSWORD_TEMPLATE_FALLBACK = "MedPal@2026"
# 口令模板长度上限
DEFAULT_PASSWORD_TEMPLATE_MAX_LEN = 50
# 读取需 system.config 权限的敏感配置项：
# 口令模板直接决定所有新建账号的初始口令，不能对任意登录用户开放读取。
SENSITIVE_READ_KEYS = frozenset({DEFAULT_PASSWORD_TEMPLATE_KEY})

# ── 功能开关配置 key ──────────────────────────────────────────────
# [新增 2026-09-14] 「系统设置 → 功能开关」控制的**单位级**功能启停。
# 取值统一规范化为 "1"（启用）/ "0"（停用），默认状态见下方 FEATURE_DEFAULT_ENABLED。
#
# 与权限点的两层关系（两者都通过才放行）：
#   1) 功能开关：整个单位是否启用该功能 —— 单位级，在「功能开关」页配置；
#   2) feature.* 权限点：该角色是否可访问该功能 —— 角色级，在「角色管理」配置。
FEATURE_MESSAGES_KEY = "feature_messages_enabled"
FEATURE_SIGNAGE_KEY = "feature_signage_enabled"
# [新增 2026-09-14] 制度牌（即「制度管理」模块）功能开关
FEATURE_REGULATION_KEY = "feature_regulation_enabled"
# [新增 2026-09-30] 协作需求排期（品牌部协作需求）功能开关
FEATURE_TASKS_KEY = "feature_tasks_enabled"
# [新增 2026-10-17] 文件管理（原属「标识平面」类目，现独立为单独功能与单独权限）
FEATURE_FILE_KEY = "feature_file_enabled"
# [新增 2026-10-21] 系统公告（登录弹窗 + 菜单「历史公告」）功能开关
FEATURE_ANNOUNCEMENT_KEY = "feature_announcement_enabled"
# [新增 2026-10-21] 宣传物料（品牌协作 → 宣传物料：医院标准宣传素材集中管理）
FEATURE_PROMO_KEY = "feature_promo_enabled"
# [移除 2026-11-30] FEATURE_MFRP_KEY（MFRP服务开关）：功能已整体下线。
# 功能标识 → 配置 key。对外统一用 "messages" / "signage" / "regulation" / "tasks" /
# "file" / "announcement" 这一套名称，使设置页、公开接口、权限点与接口依赖共用同一份定义。
FEATURE_CONFIG_KEYS = {
    "messages": FEATURE_MESSAGES_KEY,
    "signage": FEATURE_SIGNAGE_KEY,
    "regulation": FEATURE_REGULATION_KEY,
    "tasks": FEATURE_TASKS_KEY,
    "file": FEATURE_FILE_KEY,
    "announcement": FEATURE_ANNOUNCEMENT_KEY,
    "promo": FEATURE_PROMO_KEY,
}
# 功能中文名（用于接口 403 提示与设置页展示）
FEATURE_LABELS = {
    "messages": "站内信",
    "signage": "标识平面与标识设置",
    "regulation": "制度牌",
    "tasks": "协作需求",
    "file": "文件管理",
    "announcement": "系统公告",
    "promo": "宣传物料",
}
# [调整 2026-11-30] 功能开关默认状态：未配置时的兜底值，同时作为初始化种子值。
# 按需求：标识平面与标识设置 / 协作需求 / 文件管理 / 系统公告 / 宣传物料
# 默认关闭；站内信 / 制度牌保持默认开启。
FEATURE_DEFAULT_ENABLED = {
    "messages": True,
    "signage": False,
    "regulation": True,
    "tasks": False,
    "file": False,
    "announcement": False,
    "promo": False,
}
# 默认关闭的功能标识：初始化与存量默认值对齐共用，顺序跟随 FEATURE_CONFIG_KEYS
FEATURE_DEFAULT_DISABLED = tuple(
    name for name in FEATURE_CONFIG_KEYS if not FEATURE_DEFAULT_ENABLED[name]
)
# 功能开关对应的配置 key 集合：这些 key 的变更不发站内信（见 routers/system_config.py）
FEATURE_CONFIG_KEY_SET = frozenset(FEATURE_CONFIG_KEYS.values())
# 开关类配置：写入时统一规范化为 "1"/"0"
SWITCH_CONFIG_KEYS = frozenset({
    REGISTRATION_ENABLED_KEY, FEATURE_MESSAGES_KEY, FEATURE_SIGNAGE_KEY,
    FEATURE_REGULATION_KEY, FEATURE_TASKS_KEY, FEATURE_FILE_KEY,
    FEATURE_ANNOUNCEMENT_KEY, FEATURE_PROMO_KEY,
})

# [改进/S1] 系统配置 key 白名单：唯一的合法配置项来源，防止凭空创建任意 key
# 污染业务逻辑或制造无限行。新增配置项时需在此登记。
ALLOWED_CONFIG_KEYS = frozenset({
    "data_sync_notice",  # 数据同步说明（首页展示文案）
    ORG_NAME_CN_KEY,     # 单位名称（中文）
    ORG_NAME_EN_KEY,     # 单位名称（英文）
    SYSTEM_NAME_KEY,     # 系统名称（登录页/首页展示，可自定义）
    ORG_LOGO_URL_KEY,    # 单位 Logo 公开访问路径
    ORG_SLOGAN_KEY,      # 宣传标语（登录页/已登录页面底部）
    DEFAULT_PASSWORD_TEMPLATE_KEY,  # 新建账号默认口令模板
    REGISTRATION_ENABLED_KEY,       # 登录页注册开关
    FEATURE_MESSAGES_KEY,           # 功能开关 - 站内信
    FEATURE_SIGNAGE_KEY,            # 功能开关 - 标识平面与标识设置
    FEATURE_REGULATION_KEY,         # 功能开关 - 制度牌
    FEATURE_TASKS_KEY,              # 功能开关 - 协作需求排期
    FEATURE_FILE_KEY,               # 功能开关 - 文件管理
    FEATURE_ANNOUNCEMENT_KEY,       # 功能开关 - 系统公告
    FEATURE_PROMO_KEY,              # 功能开关 - 宣传物料
})

# [新增 2026-09-10] 按 key 的长度上限（未列出者使用 MAX_CONFIG_VALUE_LEN）
# [调整 2026-09-12] 标语上限取 100，与「单位名称（中文）」保持一致，可容纳约 50 个汉字。
KEY_MAX_LENGTH = {
    ORG_NAME_CN_KEY: 100,
    ORG_NAME_EN_KEY: 150,
    SYSTEM_NAME_KEY: 100,
    ORG_LOGO_URL_KEY: 255,
    ORG_SLOGAN_KEY: 100,
    DEFAULT_PASSWORD_TEMPLATE_KEY: DEFAULT_PASSWORD_TEMPLATE_MAX_LEN,
}

# 名称类配置需剔除 HTML 标签与控制字符（防止在页面/标题中注入标签）
_HTML_TAG_RE = re.compile(r"<[^>]*>")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

# [改进/S1] 配置值最大长度，防止写入超长字符串造成存储/渲染 DoS
# [改进/2026-07-15] 2000 对于富文本编辑器生成的 HTML 源码（含标签）偏小，
# 公告栏富文本内容易超限导致保存失败。上调至 5000，兼顾安全与可用性。
# [改进/2026-09-10] 公告栏需承载长篇内容，5000 仍频繁超限，按需求上调至 50000。
# 注意：该上限作用于 **所有** 系统配置项（config_value 为 TEXT 列，无数据库层限制），
# 若后续需要对特定项单独限流，请在此处按 config_key 分支判断。
MAX_CONFIG_VALUE_LEN = 50000


def is_allowed_config_key(key: str) -> bool:
    """判断配置 key 是否在白名单内"""
    return key in ALLOWED_CONFIG_KEYS


def validate_config_value(key: str, value: Optional[str]) -> str:
    """按配置 key 规范化并校验取值，返回清洗后的值；不合规抛 ValueError。

    [新增 2026-09-10] 供 PUT /api/system-config/{key} 调用：
      - 单位名称（中/英）、系统名称、宣传标语：剔除 HTML 标签与控制字符、
        去首尾空白，再按 key 限长；
      - 开关类（登录页注册开关、功能开关）：统一规范化为 "1"/"0"；
      - Logo 路径 / 其他配置（如公告富文本）：保持原样，仅做总长度上限校验。
    """
    raw = "" if value is None else str(value)
    if key in BRANDING_NAME_KEYS:
        cleaned = _CONTROL_CHAR_RE.sub("", _HTML_TAG_RE.sub("", raw)).strip()
        limit = KEY_MAX_LENGTH[key]
        if len(cleaned) > limit:
            raise ValueError(f"名称长度超过限制（最多 {limit} 字符）")
        return cleaned
    if key == DEFAULT_PASSWORD_TEMPLATE_KEY:
        # 口令模板：允许为空（表示使用内置默认），支持 {工号} 占位符
        cleaned = _CONTROL_CHAR_RE.sub("", _HTML_TAG_RE.sub("", raw)).strip()
        if len(cleaned) > DEFAULT_PASSWORD_TEMPLATE_MAX_LEN:
            raise ValueError(f"口令模板长度超过限制（最多 {DEFAULT_PASSWORD_TEMPLATE_MAX_LEN} 字符）")
        # 生成结果不足 6 位会让新账号得到弱口令，直接拒绝
        if cleaned and len(cleaned.replace("{工号}", "000000")) < 6:
            raise ValueError("口令模板过短：生成的口令至少需要 6 个字符")
        return cleaned
    if key in SWITCH_CONFIG_KEYS:
        # 开关类配置（登录页注册开关 / 功能开关）：统一规范化为 "1"/"0"
        return "1" if raw.strip().lower() in ("1", "true", "on", "yes") else "0"
    if len(raw) > MAX_CONFIG_VALUE_LEN:
        raise ValueError(f"配置值长度超过限制（最多 {MAX_CONFIG_VALUE_LEN} 字符）")
    return raw


def get_config(db: Session, key: str) -> Optional[SystemConfig]:
    """获取配置"""
    return db.query(SystemConfig).filter(SystemConfig.config_key == key).first()


def get_config_value(db: Session, key: str, default: str = "") -> str:
    """获取配置值"""
    config = get_config(db, key)
    return config.config_value if config and config.config_value else default


def is_feature_default_enabled(feature: str) -> bool:
    """功能开关未配置时的默认状态。

    [新增 2026-11-30] 未知功能保持「默认启用」，避免新增功能因漏登记默认值
    而被意外关闭；已知功能一律以 FEATURE_DEFAULT_ENABLED 为准。
    """
    return FEATURE_DEFAULT_ENABLED.get(feature, True)


def get_feature_flags(db: Session) -> dict:
    """[新增 2026-09-14] 读取全部功能开关（未配置时按 FEATURE_DEFAULT_ENABLED 兜底）。

    [调整 2026-11-30] 默认值不再统一为「启用」：标识平面与标识设置 / 协作需求 /
    文件管理 / 系统公告 / 宣传物料 默认关闭，站内信 / 制度牌默认开启。

    供「功能开关」设置页、公开特性接口与接口层 require_feature_enabled 依赖共用，
    保证三处判定口径完全一致。

    返回：{"messages": bool, "signage": bool, ...}
    """
    return {
        name: get_config_value(db, key, "1" if is_feature_default_enabled(name) else "0") == "1"
        for name, key in FEATURE_CONFIG_KEYS.items()
    }


def update_config(db: Session, key: str, value: str, updated_by: str, description: str = "") -> SystemConfig:
    """更新配置"""
    config = get_config(db, key)
    if config:
        config.config_value = value
        config.updated_by = updated_by
    else:
        config = SystemConfig(
            config_key=key,
            config_value=value,
            description=description,
            updated_by=updated_by,
        )
        db.add(config)
    db.flush()
    db.commit()
    return config


def init_default_configs(db: Session):
    """初始化默认配置"""
    defaults = [
        # [调整 2026-09-10] 「数据同步说明」不再预置任何文案：
        # 原「每月最后一个工作日快照 + 次月10日前迁移至 HIS 系统」的默认公告已按要求删除。
        # 为空时首页公告栏显示占位文案「暂无公告」，由管理员按需自行填写。
        {"key": "data_sync_notice", "value": "", "description": "数据同步说明"},
        # [新增 2026-09-10] 品牌配置项：名称类默认留空，前端在为空时回退到内置默认文案；
        # 系统名称默认取 settings.app_name（即原有固定值），保证改造前后显示一致。
        {"key": ORG_NAME_CN_KEY, "value": "", "description": "单位名称（中文）"},
        {"key": ORG_NAME_EN_KEY, "value": "", "description": "单位名称（英文）"},
        {"key": SYSTEM_NAME_KEY, "value": settings.app_name, "description": "系统名称"},
        {"key": ORG_LOGO_URL_KEY, "value": "", "description": "单位 Logo 公开访问路径"},
        # [新增 2026-09-12] 宣传标语：按需求预置默认文案（开箱即用），
        # 管理员可在「单位设置」中修改，或清空为 "" 以隐藏该区域。
        {"key": ORG_SLOGAN_KEY, "value": DEFAULT_ORG_SLOGAN,
         "description": "宣传标语（登录页/已登录页面底部展示）"},
        # [新增 2026-09-10] 账号设置：默认口令模板（预置为内置默认值，便于管理员查看/修改）
        # 与登录页注册开关（默认关闭，避免改变现有登录页行为）
        {"key": DEFAULT_PASSWORD_TEMPLATE_KEY, "value": DEFAULT_PASSWORD_TEMPLATE_FALLBACK,
         "description": "新建账号默认口令模板（支持 {工号} 占位符）"},
        {"key": REGISTRATION_ENABLED_KEY, "value": "0", "description": "登录页注册开关（1 开 / 0 关）"},
        # [调整 2026-11-30] 功能开关：默认值改为按功能区分——
        # 标识平面与标识设置 / 协作需求 / 文件管理 / 系统公告 / 宣传物料
        # 默认关闭，站内信 / 制度牌默认开启。同时补齐 tasks / file / announcement /
        # promo 四个历史上缺失的种子行，保证首次变更时审计与配置页能取到中文 description。
        *[
            {
                "key": FEATURE_CONFIG_KEYS[name],
                "value": "1" if is_feature_default_enabled(name) else "0",
                "description": f"功能开关 - {FEATURE_LABELS[name]}（1 开 / 0 关）",
            }
            for name in FEATURE_CONFIG_KEYS
        ],
    ]
    for item in defaults:
        existing = get_config(db, item["key"])
        if not existing:
            config = SystemConfig(
                config_key=item["key"],
                config_value=item["value"],
                description=item["description"],
                updated_by="system",
            )
            db.add(config)
    db.flush()

    # [调整 2026-11-30] 存量库默认值对齐：早期版本把功能开关种子值写成 "1"，
    # 这些行由系统初始化写入（updated_by="system"），并非人工配置。
    # 新默认值生效后，仅把「仍由系统持有且值为 1」的默认关闭项改回 "0"；
    # 管理员手工设置过的行（updated_by 为工号）一律保持原值，不覆盖现场配置。
    switched_defaults = []
    for name in FEATURE_DEFAULT_DISABLED:
        cfg = get_config(db, FEATURE_CONFIG_KEYS[name])
        if cfg is not None and cfg.updated_by == "system" and (cfg.config_value or "") == "1":
            cfg.config_value = "0"
            switched_defaults.append(FEATURE_LABELS[name])
    if switched_defaults:
        logger.info(
            "功能开关默认值对齐：%s 由系统默认「开」调整为「关」（可在功能开关页重新开启）",
            "、".join(switched_defaults),
        )

    # [调整 2026-09-10] 清理历史遗留的默认公告：早期版本启动时会自动写入
    # 「每月末快照 / 次月10日前迁移至 HIS 系统」文案。该文案已按要求删除，
    # 此处仅在取值与旧默认文案**完全一致**时清空（即从未被人工编辑过），
    # 不会覆盖管理员已自行填写或修改过的公告内容。
    _LEGACY_DEFAULT_NOTICE = (
        "系统将于每月最后一个工作日对数据进行快照，"
        "并于次月10日前完成数据迁移至HIS系统。此过程无需您手动联系信息部更改。"
    )
    notice_cfg = get_config(db, "data_sync_notice")
    if notice_cfg is not None and (notice_cfg.config_value or "").strip() == _LEGACY_DEFAULT_NOTICE:
        notice_cfg.config_value = ""
        notice_cfg.updated_by = "system"
        # [修正 2026-09-19] INFO → DEBUG：属启动期一次性内部数据清理（把历史内置
        # 公告置空），无业务参数、对日常排查无帮助，按规范降级避免刷启动日志。
        logger.debug("已清空历史默认公告（原 HIS 数据迁移说明），公告栏将显示「暂无公告」")