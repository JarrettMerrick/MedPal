# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""默认管理员账号初始化 + 「系统必须始终保留至少一个超级管理员」保障

业务背景：
    - 系统预设了 admin_manager / dept_manager / employee 三个角色及全部权限，
      但未创建任何与角色绑定的用户，导致首次部署后无账号可登录。
    - 本模块负责在每次启动时保证「系统中至少存在一个超级管理员」：
        · 首次部署 / 库中无任何超级管理员 → 自动创建 admin 账号；
        · 已存在超级管理员 → 直接跳过，绝不覆盖或改动既有账号。
    - 超级管理员账号（含 admin）允许被删除（见 routers/users.py），但删除
      「最后一个超级管理员」会被拒绝，因此本模块的「补齐」只作为兜底场景：
      从旧备份恢复、DBA 手工改库、角色被误改等导致超管数量归零时，重启即自动修复。

数据流向：
    main.py startup() → init_default_roles()（先建角色/权限）
    → init_default_configs() → init_default_admin()（确保至少一个超级管理员）
    → 登录后 enforce_password_change 中间件强制其修改密码

注意事项：
    - 幂等：已有超级管理员时不创建、不修改任何账号，重复启动无副作用。
    - 首次创建的账号为 admin，初始口令来自 INIT_ADMIN_PASSWORD 环境变量；
      未提供则启动时随机生成并落盘到 DATA_ROOT/initial_admin_password.txt(0600)。
      该账号 must_change_password=True，首次登录强制修改密码。
    - 工号 admin 已被占用（但其角色不是超级管理员）时，就地将该账号提升为
      超级管理员，且**不重置其密码**——避免静默改掉使用者已知口令导致无法登录。
"""

import logging
import os
import secrets
import string

from sqlalchemy.orm import Session

from app.config import DATA_ROOT, settings
from app.dependencies import ROLE_SUPER_ADMIN
from app.models.user import User
from app.utils import hash_password

logger = logging.getLogger("admin_initializer")

# 默认管理员账号信息
DEFAULT_ADMIN_ID = "admin"                  # 工号（登录账号）
DEFAULT_ADMIN_NAME = "系统管理员"           # 显示名称

# [安全修复 2026-11-30] 移除源码内置的明文初始口令（原 "MedPal@admin"）。
# 该口令随源码与 README 一并公开：攻击者可在真实管理员首次登录前用它登录取到
# access_token，再调用 /api/auth/change-password（首登强制改密白名单内）把口令
# 改成自己的，从而永久接管超级管理员。改为「环境变量注入 / 启动随机生成」。
INIT_ADMIN_PASSWORD_FILE = DATA_ROOT / "initial_admin_password.txt"


def _generate_strong_password(length: int = 16) -> str:
    """生成随机强口令（大写 + 小写 + 数字 + 符号四类各至少一个）。"""
    alphabet = string.ascii_letters + string.digits + "!@#$%^&*"
    while True:
        pwd = "".join(secrets.choice(alphabet) for _ in range(length))
        if (
            any(c.islower() for c in pwd)
            and any(c.isupper() for c in pwd)
            and any(c.isdigit() for c in pwd)
            and any(c in "!@#$%^&*" for c in pwd)
        ):
            return pwd


def _resolve_initial_password() -> tuple[str, bool]:
    """确定超管初始口令，返回 (口令, 是否为本次随机生成)。

    优先级：INIT_ADMIN_PASSWORD 环境变量 > 随机生成。
    """
    configured = (getattr(settings, "init_admin_password", "") or "").strip()
    if configured:
        return configured, False
    return _generate_strong_password(), True


def _persist_initial_password(password: str, generated: bool) -> None:
    """把随机生成的初始口令写入数据目录（权限 0600）供运维一次性查阅。

    [安全修复 2026-11-30] 口令绝不写入日志：日志会长期留存并经 docker logs 外泄。
    改为写一次性文件，运维首次登录后应立即删除。
    若写入失败且口令是随机生成的，则抛错拒绝启动——否则会创建一个"谁也不知道
    口令"的超管账号，导致系统永久无法登录。
    """
    if not generated:
        # 口令由环境变量提供，运维手上已有，无需落盘
        return
    try:
        INIT_ADMIN_PASSWORD_FILE.parent.mkdir(parents=True, exist_ok=True)
        # 以 0600 直接创建后再写，避免写入瞬间存在他人可读窗口
        fd = os.open(
            str(INIT_ADMIN_PASSWORD_FILE),
            os.O_WRONLY | os.O_CREAT | os.O_TRUNC,
            0o600,
        )
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(password + "\n")
        os.chmod(str(INIT_ADMIN_PASSWORD_FILE), 0o600)
        logger.warning(
            "首次部署：超级管理员 %s 的初始口令已写入 %s（权限 0600）。"
            "请登录后立即修改口令并删除该文件。",
            DEFAULT_ADMIN_ID,
            INIT_ADMIN_PASSWORD_FILE,
        )
    except OSError as exc:
        logger.error(
            "初始口令写入 %s 失败：%s。请改用 INIT_ADMIN_PASSWORD 环境变量注入后重启。",
            INIT_ADMIN_PASSWORD_FILE,
            exc,
            exc_info=True,
        )
        raise RuntimeError(
            "无法持久化默认管理员初始口令，且未提供 INIT_ADMIN_PASSWORD。"
            "为避免创建无法登录的超管账号，已中止启动。"
        ) from exc


def count_super_admins(db: Session) -> int:
    """统计系统中的超级管理员账号数量（不区分启用状态）。

    供「至少保留一个超级管理员」的删除/禁用/降级校验复用。

    [调整 2026-10-17] 多角色：一个账号可能以「附加角色」的形式拥有超管权限
    （主角色列 role 只是镜像），因此必须按 user_roles 实际关联统计，
    否则会出现「系统里还有超管，却提示已是最后一个」的误判。
    同时并上主角色镜像列，兼容启动回填尚未完成的时间窗。
    """
    from app.models.role import Role, user_roles

    ids = {
        row[0]
        for row in db.query(user_roles.c.employee_id).join(
            Role, Role.id == user_roles.c.role_id
        ).filter(Role.name == ROLE_SUPER_ADMIN).all()
    }
    ids |= {
        row[0]
        for row in db.query(User.employee_id).filter(User.role == ROLE_SUPER_ADMIN).all()
    }
    return len(ids)


def init_default_admin(db: Session) -> bool:
    """确保系统中至少存在一个超级管理员账号（幂等）。

    返回是否发生了「创建 / 补齐」动作。
    """
    existing = count_super_admins(db)
    if existing > 0:
        logger.info("已存在 %d 个超级管理员账号，跳过默认管理员创建", existing)
        return False

    from app.models.role import Role

    admin_role = db.query(Role).filter(Role.name == ROLE_SUPER_ADMIN).first()
    if not admin_role:
        logger.warning("%s 角色不存在，无法创建默认管理员", ROLE_SUPER_ADMIN)
        return False

    # 场景一：工号 admin 已被占用（但其角色不是超级管理员）
    # → 就地提升为超级管理员，不重置密码（避免静默改掉使用者已知口令）
    occupied = db.query(User).filter(User.employee_id == DEFAULT_ADMIN_ID).first()
    if occupied is not None:
        occupied.role = ROLE_SUPER_ADMIN
        occupied.role_id = admin_role.id
        # [新增 2026-10-17] 多角色：提升时把超管角色并入现有角色集合（不覆盖其它角色）
        if admin_role not in list(occupied.roles or []):
            occupied.roles = list(occupied.roles or []) + [admin_role]
        occupied.is_active = True
        logger.warning(
            "系统中已无超级管理员，已将既有账号 %s 提升为超级管理员（密码保持不变）",
            DEFAULT_ADMIN_ID,
        )
        return True

    # 场景二：正常创建全新管理员账号
    # [安全修复 2026-11-30] 口令不再取自源码常量，改为环境变量或随机生成
    initial_password, generated = _resolve_initial_password()
    _persist_initial_password(initial_password, generated)

    admin = User(
        employee_id=DEFAULT_ADMIN_ID,
        name=DEFAULT_ADMIN_NAME,
        password_hash=hash_password(initial_password),
        role=ROLE_SUPER_ADMIN,
        role_id=admin_role.id,
        must_change_password=True,   # 首登强制改密，避免初始口令长期暴露
        is_active=True,
    )
    db.add(admin)
    # [新增 2026-10-17] 多角色：新建管理员同样写入角色关联，保证全新库首次启动
    # 就能在人员管理里看到「超级管理员」标签（而不是等下次重启回填）
    admin.roles = [admin_role]
    # [修复 2026-09-19] 不把初始口令写入日志（日志会长期留存并经 docker logs 外泄）。
    # [安全修复 2026-11-30] 口令来源改为：INIT_ADMIN_PASSWORD 环境变量 / 随机生成后
    # 写入 INIT_ADMIN_PASSWORD_FILE；本行日志只给出工号与该文件的处理指引。
    logger.info(
        "已自动创建默认管理员: 工号=%s（初始口令见 %s 或 INIT_ADMIN_PASSWORD 环境变量，"
        "首次登录须修改密码并删除口令文件）",
        DEFAULT_ADMIN_ID,
        INIT_ADMIN_PASSWORD_FILE,
    )
    return True
