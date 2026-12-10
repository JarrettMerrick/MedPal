# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

# [调整 2026-09-17] 登录文案需区分「注册被驳回」（可重新申请）与「账号被禁用」
from app.constants import REVIEW_REJECTED
from app.models.token_blacklist import TokenBlacklist
# [修复/问题14] 限流计数持久化模型（替代进程内存字典）
from app.models.rate_limit import RateLimitRecord
from app.models.user import User
from app.utils import (
    utc_now, decode_token, hash_password, verify_password,
)

MAX_LOGIN_ATTEMPTS = 5
LOCKOUT_DURATION_SECONDS = 60

logger = logging.getLogger(__name__)


# ---- 登录 / 刷新限流（基于来源 IP，锁定攻击者而非受害者，防止账号 DoS）----
# [修复/问题14]
# 旧实现把失败计数放在进程内存字典 `_IP_FAIL`，存在两点缺陷：
#   1. 多 worker / 多实例部署时每个进程各持一份计数，攻击者把请求分散到
#      不同进程即可绕过限流；
#   2. 进程重启计数即清零。
# 改为持久化到数据库后，所有进程共享同一份状态，重启亦不失效。
# 同时收紧阈值（登录 20 次/60s → 10 次/60s，封禁 300s → 600s），
# 并为 /refresh 增加了此前完全缺失的频控。
_RATE_POLICY: dict[str, dict[str, int]] = {
    "login":   {"limit": 10, "window": 60, "block": 600},
    "refresh": {"limit": 60, "window": 60, "block": 300},
    # [新增 2026-09-10] 登录页自助注册：每 IP 每小时最多 5 次提交，超限封禁 1 小时
    "registration": {"limit": 5, "window": 3600, "block": 3600},
}
_DEFAULT_POLICY = {"limit": 20, "window": 60, "block": 300}


def _policy(action: str) -> dict[str, int]:
    return _RATE_POLICY.get(action, _DEFAULT_POLICY)


def _get_rate_record(db: Session, client_ip: str, action: str) -> RateLimitRecord | None:
    return (
        db.query(RateLimitRecord)
        .filter(RateLimitRecord.ip_address == client_ip, RateLimitRecord.action == action)
        .first()
    )


def is_rate_limited(db: Session, client_ip: str | None, action: str) -> bool:
    """判断来源 IP 当前是否因超过阈值被封禁。"""
    if not client_ip:
        return False
    rec = _get_rate_record(db, client_ip, action)
    if rec is None or rec.blocked_until is None:
        return False
    return rec.blocked_until > utc_now()


def record_rate_attempt(
    db: Session, client_ip: str | None, action: str, cost: int = 1
) -> None:
    """记录一次尝试；窗口内累计达到阈值即封禁一段时间。

    登录侧对「失败尝试」计数，刷新侧对「全部请求」计数
    （防止被盗令牌被高频反复换发 access_token）。
    """
    if not client_ip:
        return
    policy = _policy(action)
    now = utc_now()
    rec = _get_rate_record(db, client_ip, action)
    if rec is None:
        rec = RateLimitRecord(
            ip_address=client_ip, action=action, attempts=0, window_start=now
        )
        db.add(rec)
        db.flush()

    # 统计窗口过期 → 重新计数
    if (now - rec.window_start) > timedelta(seconds=policy["window"]):
        rec.window_start = now
        rec.attempts = 0
        rec.blocked_until = None
    # 封禁到期 → 自动解除
    if rec.blocked_until is not None and rec.blocked_until <= now:
        rec.blocked_until = None
        rec.attempts = 0
        rec.window_start = now

    rec.attempts += cost
    if rec.attempts >= policy["limit"]:
        rec.blocked_until = now + timedelta(seconds=policy["block"])
    db.flush()


def reset_rate_limit(db: Session, client_ip: str | None, action: str) -> None:
    """登录成功等场景清除该 IP 的失败计数。"""
    if not client_ip:
        return
    rec = _get_rate_record(db, client_ip, action)
    if rec is not None:
        rec.attempts = 0
        rec.blocked_until = None
        rec.window_start = utc_now()
        db.flush()


def authenticate_user(
    db: Session, employee_id: str, password: str, client_ip: str | None = None
) -> tuple[User | None, str | None]:
    """验证用户登录，返回 (user, error_msg)

    安全说明：失败计数基于来源 IP 限流，避免对受害者账号做 blanket 锁定导致 DoS；
    高频爆破会被来源 IP 封禁，而正常用户不会因他人尝试被锁。
    """
    # 来源 IP 级限流（第一道防线，数据库共享计数）
    if is_rate_limited(db, client_ip, "login"):
        return None, "登录尝试过于频繁，请稍后再试"

    user = db.query(User).filter(User.employee_id == employee_id).first()
    if not user:
        record_rate_attempt(db, client_ip, "login")
        return None, "工号或密码错误"

    if not user.is_active:
        record_rate_attempt(db, client_ip, "login")
        # [调整 2026-09-17] 自助注册被驳回的账号同样处于禁用态，但应给出
        # 更明确的指引（可重新提交注册申请），而不是笼统的「账号已被禁用」
        if getattr(user, "review_status", None) == REVIEW_REJECTED:
            return None, "注册申请未通过审核，请联系管理员或重新提交注册申请"
        return None, "账号已被禁用"

    if not verify_password(password, user.password_hash):
        record_rate_attempt(db, client_ip, "login")
        # 仅记录失败次数用于审计，不再锁定受害者账号
        user.login_attempts = (user.login_attempts or 0) + 1
        db.commit()
        return None, "工号或密码错误"

    # 登录成功，重置失败计数
    user.login_attempts = 0
    user.locked_until = None
    reset_rate_limit(db, client_ip, "login")
    db.commit()
    return user, None


def change_password(db: Session, user: User, old_password: str, new_password: str) -> bool:
    if not verify_password(old_password, user.password_hash):
        return False
    user.password_hash = hash_password(new_password)
    user.must_change_password = False
    user.password_changed_at = utc_now()
    db.commit()
    return True


def get_default_password_template(db: Session) -> str:
    """返回**实际生效**的「默认口令模板」（未配置时回退内置默认）。

    [新增 2026-09-14] 从 get_default_password 中拆出：批量操作（如「一键重置全员密码」）
    需要按同一规则生成成百上千条口令，先读出模板可避免逐条查库，
    也保证整批口径完全一致（不会出现"重置到一半改了配置"的中间态）。
    """
    from app.services.system_config_service import (
        DEFAULT_PASSWORD_TEMPLATE_KEY,
        DEFAULT_PASSWORD_TEMPLATE_FALLBACK,
        get_config_value,
    )

    template = (get_config_value(db, DEFAULT_PASSWORD_TEMPLATE_KEY, "") or "").strip()
    return template or DEFAULT_PASSWORD_TEMPLATE_FALLBACK


def render_default_password(template: str, employee_id: str | None = None) -> str:
    """按模板渲染初始口令：替换 `{工号}` 占位符，结果不足 6 位时回退内置默认。

    与 get_default_password_template 配套使用（见 get_default_password）。
    """
    from app.services.system_config_service import DEFAULT_PASSWORD_TEMPLATE_FALLBACK

    password = (template or "").replace("{工号}", (employee_id or "").strip())
    if len(password) < 6:
        return DEFAULT_PASSWORD_TEMPLATE_FALLBACK
    return password


def get_default_password(db: Session, employee_id: str | None = None) -> str:
    """返回新建账号时使用的初始口令（由「账号设置」中的模板生成）。

    [调整 2026-09-10] 改为读取系统配置 `default_password_template`：
      - 支持 `{工号}` 占位符（替换为传入的员工工号），也可只填固定口令；
      - 未配置（为空）时回退内置默认 `MedPal@2026`；
      - 生成结果不足 6 位时同样回退，避免配置出弱口令。
    [调整 2026-09-14] 适用场景：后台新建用户 / 批量建号 / 导入人员建号 /
      **一键重置全员密码**（routers/account_settings.py）。
    上述场景一律置 `must_change_password=True`，使用者首次登录即被强制修改。
    注意：单个用户的「重置密码」（reset_password）自 2026-09-16 起同样统一
    采用本模板渲染，不再使用独立的硬编码规则，保证全场景口令口径一致。
    """
    return render_default_password(get_default_password_template(db), employee_id)


def reset_password(db: Session, user: User) -> str:
    """重置用户密码为「账号设置」中配置的默认口令模板渲染结果，并返回该明文口令供管理员转告使用者。

    [调整 2026-09-16] 移除独立的硬编码规则「固定前缀 + 工号」，统一采用账户设置
    中的默认口令模板（如 `MedPal@2026`，支持 `{工号}` 占位符）。这样「重置密码」
    与「新建账号 / 批量重置」使用同一套规则，保证重置后的口令与账户规则一致。
    并强制首次登录修改（must_change_password=True）。
    由于该口令可预期，调用方仍须把服务端返回的明文回显给管理员确认
    （见 users 路由的重置密码接口）。
    """
    new_password = get_default_password(db, user.employee_id)
    user.password_hash = hash_password(new_password)
    user.must_change_password = True
    user.login_attempts = 0
    # 更新密码修改时间，使所有之前签发的 token 失效
    user.password_changed_at = utc_now()
    db.commit()
    return new_password


def blacklist_token(db: Session, token: str, token_type: str, employee_id: str = None, reason: str = "logout") -> bool:
    """将单个 token 加入黑名单"""
    # 解析 token 获取过期时间
    payload = decode_token(token)
    if payload is None:
        return False
    
    expires_at = payload.get("exp")
    if expires_at:
        expires_at = datetime.fromtimestamp(expires_at, tz=timezone.utc)
    else:
        # 如果没有过期时间，设置为当前时间（理论上不应该发生）
        expires_at = utc_now()
    
    # 检查是否已在黑名单中
    existing = db.query(TokenBlacklist).filter(TokenBlacklist.token == token).first()
    if existing:
        return True  # 已经在黑名单中
    
    blacklist_entry = TokenBlacklist(
        token=token,
        token_type=token_type,
        employee_id=employee_id or payload.get("sub"),
        reason=reason,
        expires_at=expires_at,
    )
    # [修复 2026-10-17] 上面的「先查后插」存在竞态：并发刷新 / 多标签页会用同一个旧
    # refresh_token 同时进入本函数，两边都查不到记录，随后 INSERT 撞上
    # token_blacklist.token 的唯一约束，把 /api/auth/refresh 直接打成 500（轮换失败）。
    # is_token_revoked 已为 reason=rotated 的令牌留了 60 秒宽限期，说明「同一旧令牌被
    # 并发使用」是预期场景，因此写侧也必须幂等：用 SAVEPOINT 包住 INSERT，
    # 冲突时只回滚该保存点（不污染整个请求事务），并等价视为「已在黑名单」。
    try:
        with db.begin_nested():
            db.add(blacklist_entry)
            db.flush()
    except IntegrityError:
        # 幂等重复插入：属可预知的非正常分支，按 WARN 记录；
        # 不输出令牌内容，避免敏感凭据落盘。
        # 注：保存点回滚会把本次新增的对象一并还原出会话（无需再 expunge，
        # 手动 expunge 反而会抛 InvalidRequestError）。
        logger.warning(
            "黑名单并发插入冲突，按已存在处理: token_type=%s employee_id=%s reason=%s",
            token_type, employee_id or payload.get("sub"), reason,
        )
    return True








def is_token_blacklisted(db: Session, token: str) -> bool:
    """检查 token 是否在黑名单中"""
    return db.query(TokenBlacklist).filter(TokenBlacklist.token == token).first() is not None


def resolve_user_from_file_token(db: Session, ftoken: str) -> tuple[User | None, str]:
    """用 `?ftoken=` 短期文件令牌解析用户，并按 Bearer 路径的同等口径校验账号状态。

    [安全 2026-12-09] 原先三处 ftoken 消费点（静态文件中间件、导出包下载、孤儿文件
    预览/下载）都只校验 `is_active`，比 Bearer 路径少两项：
      · `must_change_password` —— 首登强制改密期间不应能读取人员照片等 PHI 文件；
      · 改密后 staleness —— 改密/重置前签发的 ftoken 应立即失效，而不是继续可用 1 小时。
    返回 `(用户, 拒绝原因)`；校验通过时原因为空字符串。
    """
    from app.utils import (
        FILE_ACCESS_TOKEN_TTL,
        decode_file_access_token_detail,
        is_token_stale_after_password_change,
    )

    employee_id, exp_ts = decode_file_access_token_detail(ftoken)
    if not employee_id or exp_ts is None:
        return None, "invalid"
    user = db.query(User).filter(User.employee_id == employee_id).first()
    if user is None or not user.is_active:
        return None, "inactive"
    if user.must_change_password:
        return None, "must_change_password"
    # ftoken 不内嵌改密时间，用「过期时间 - TTL」反推签发时刻做同等比对
    issued_at = exp_ts - FILE_ACCESS_TOKEN_TTL
    if is_token_stale_after_password_change(issued_at, user.password_changed_at):
        return None, "stale"
    return user, ""


# [修复/问题3] refresh_token 轮换宽限期（秒）。
# 刷新时旧令牌会立即进入黑名单，但同一浏览器可能因并发请求 / 多标签页在极短时间内
# 重复使用同一旧令牌（此时上一条响应的 Set-Cookie 尚未生效）。若直接判为「已吊销」
# 会导致误登出（本次现象）。故对「因轮换(rotated)进入黑名单」的令牌给出 60 秒宽限；
# 其他原因（logout / 改密 / 禁用）以及超过宽限期的轮换令牌，一律立即拒绝。
ROTATION_GRACE_SECONDS = 60


def is_token_revoked(db: Session, token: str) -> bool:
    """判断 token 是否处于「已吊销」状态（供刷新接口使用）。

    与 is_token_blacklisted 的区别：对 reason=rotated 且在宽限期内的条目返回 False，
    以容忍并发/多标签页刷新；超过宽限期或非轮换原因则返回 True。
    """
    entry = db.query(TokenBlacklist).filter(TokenBlacklist.token == token).first()
    if entry is None:
        return False
    if entry.reason == "rotated":
        created = entry.created_at or utc_now()
        if (utc_now() - created).total_seconds() <= ROTATION_GRACE_SECONDS:
            return False
    return True


# ==================== refresh token 重用检测（令牌家族）====================
# [新增 2026-11-30 / 安全]
# 原实现只做到「轮换 + 旧令牌入黑名单」：攻击者窃取 refresh token 后抢先刷新，
# 拿到新令牌继续使用；真实用户下一次刷新被拒、被迫重新登录，而**窃取者的会话
# 不受任何影响**，系统也毫无感知 —— 用户只会觉得"莫名掉线"。
#
# OAuth 2.0 Security BCP 要求：检测到「已轮换的令牌在宽限期外被再次使用」即判定
# 凭据泄漏，吊销**整个令牌家族**。本组函数实现该语义，复用 token_blacklist 表，
# 不新增表与列（DB-10 只增不删）：家族吊销记录以 family_id 作为 token 值、
# reason="family_revoked" 存储。
FAMILY_REVOKED_REASON = "family_revoked"


def is_token_family_revoked(db: Session, family_id: str) -> bool:
    """该 refresh 令牌家族是否已被吊销（泄漏确认后全家族失效）。"""
    if not family_id:
        return False
    return db.query(TokenBlacklist).filter(
        TokenBlacklist.token == family_id,
        TokenBlacklist.reason == FAMILY_REVOKED_REASON,
    ).first() is not None


def is_refresh_token_reused(db: Session, token: str) -> bool:
    """该 refresh token 是否构成「重用」：已因轮换入黑名单且超出宽限期。

    与 `is_token_revoked` 的区别：后者只回答"能不能用"，本函数回答
    "这次使用是不是泄漏信号"。宽限期内（多标签页并发刷新）不算重用。
    """
    entry = db.query(TokenBlacklist).filter(TokenBlacklist.token == token).first()
    if entry is None or entry.reason != "rotated":
        return False
    created = entry.created_at or utc_now()
    return (utc_now() - created).total_seconds() > ROTATION_GRACE_SECONDS


def revoke_token_family(db: Session, family_id: str, employee_id: str | None) -> None:
    """吊销整个 refresh token 家族。

    expires_at 取最长的「记住我」有效期：家族内可能同时存在普通与记住我两类
    令牌，取短的那个会让清理任务提前删掉吊销记录，使泄漏令牌重新变可用。
    """
    if not family_id:
        return
    existing = db.query(TokenBlacklist).filter(TokenBlacklist.token == family_id).first()
    if existing:
        return
    from app.config import settings
    db.add(TokenBlacklist(
        token=family_id,
        token_type="refresh",
        employee_id=employee_id,
        reason=FAMILY_REVOKED_REASON,
        expires_at=utc_now() + timedelta(days=settings.remember_me_refresh_token_expire_days),
    ))
    db.commit()


def cleanup_expired_blacklist(db: Session) -> int:
    """清理过期的黑名单条目"""
    now = utc_now()
    deleted = db.query(TokenBlacklist).filter(TokenBlacklist.expires_at < now).delete()
    # [修复/问题14] 顺带清理过期超过 1 天的限流记录，避免表无限增长
    # [修复 2026-12-09] 条件补上「封禁已结束」的记录：原条件要求 blocked_until IS NULL，
    # 被封禁后不再来访的 IP 会永久残留（封禁期内 blocked_until 非空）。
    db.query(RateLimitRecord).filter(
        RateLimitRecord.window_start < now - timedelta(days=1),
        or_(RateLimitRecord.blocked_until.is_(None), RateLimitRecord.blocked_until < now),
    ).delete(synchronize_session=False)
    db.commit()
    return deleted


def prune_rate_limits(db: Session) -> int:
    """清理超过保留期的限流记录（由定时任务调用）。

    [修复/问题14] 替代原先清理内存字典的 `prune_ip_failures`：
    限流状态已持久化到数据库，改为清理库中过期记录，避免表无限增长。
    """
    cutoff = utc_now() - timedelta(days=1)
    # [修复 2026-12-09] 同上：封禁已结束的记录也纳入清理，避免永久残留
    deleted = db.query(RateLimitRecord).filter(
        RateLimitRecord.window_start < cutoff,
        or_(RateLimitRecord.blocked_until.is_(None), RateLimitRecord.blocked_until < utc_now()),
    ).delete(synchronize_session=False)
    db.commit()
    return deleted
