# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

import logging
import logging.handlers
import os
import re
import sys
import uuid
import time as _time
# [新增 2026-09-21 / 代码质量审计 Q-13] lifespan 需要 asynccontextmanager
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.types import ASGIApp, Scope, Receive, Send

from app.config import settings, PROJECT_ROOT, DATA_ROOT
from app.routers import auth, staff, users, departments, audit, roles, data_io, uploads, staff_cards, notifications, messages, chunk_upload, system_config, regulations, user_department_scope, signages, floor_plans, signage_alerts, signage_export, signage_batch, campus, signage_categories, suppliers, signage_inspections, signage_repairs, branding, registration, account_settings, staff_change, feature_settings, notification_settings, design_files, file_taxonomy
# [新增 2026-09-30] 协作需求排期（品牌部协作需求）
from app.routers import tasks
# [移除 2026-11-30] MFRP 外网协作站同步（portal_sync）与标识采集包导入（signage_import）
# 两项能力已整体下线，对应路由/服务/模型文件已删除。
# [新增 2026-10-16] 自动运维（系统设置 → 自动运维：作业清单 + 手动执行）
from app.routers import ops
# [新增 2026-10-20] 系统公告（登录弹窗 / 历史查阅 / 超管维护）
from app.routers import announcements
# [新增 2026-10-21] 宣传物料（品牌协作 → 宣传物料：视频/折页/手册/Logo/PPT/照片）
from app.routers import promo_materials
# [新增 2026-09-14] 功能开关的接口层依赖（见下方 include_router 的 dependencies 参数）
from app.dependencies import require_feature_enabled
from app.utils import get_client_ip
# [新增 2026-11-03] 构建版本戳统一由 app/version.py 提供（GIT-08）
from app.version import APP_VERSION, BUILD_STAMP

# ── 运行日志（应用内部日志） ──────────────────────────────────────────
log_handlers = [logging.StreamHandler(sys.stdout)]

# [改进] 使用 DATA_ROOT 确保日志目录指向数据根目录的 data/logs，与 backend 完全隔离
log_file = os.path.join(str(DATA_ROOT), "logs", "hospital.log")
# [改进] 运行日志保留天数：当天 + (RETENTION_DAYS - 1) 个历史文件
LOG_RETENTION_DAYS = 7
try:
    os.makedirs(os.path.dirname(log_file), exist_ok=True)
    file_handler = logging.handlers.TimedRotatingFileHandler(
        log_file, when="midnight", interval=1,
        backupCount=LOG_RETENTION_DAYS - 1, encoding="utf-8", delay=True
    )
    log_handlers.append(file_handler)
except (PermissionError, OSError) as e:
    # [修复 2026-09-19] 禁用 print：符合「日志必须走日志框架」的规范。
    # 此刻 basicConfig 尚未执行，但 WARNING 级别会由 root logger 的 lastResort
    # 处理器输出到 stderr，因此该警告不会丢失；配置生效后同样会进日志文件。
    logging.getLogger("hospital").warning(
        "无法创建日志文件 %s，将只使用控制台输出: %s", log_file, e, exc_info=True
    )

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] %(name)s %(levelname)s: %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
    handlers=log_handlers
)

# 设置日志时间格式为北京时间
_original_converter = logging.Formatter.converter
def beijing_converter(*args):
    from datetime import datetime, timezone, timedelta
    dt = datetime.now(timezone(timedelta(hours=8)))
    return dt.timetuple()
logging.Formatter.converter = beijing_converter
logger = logging.getLogger("hospital")

# ── 访问日志（每条 HTTP 请求一条记录） ───────────────────────────────
access_logger = logging.getLogger("access")
access_logger.propagate = False
access_fh = logging.handlers.TimedRotatingFileHandler(
    os.path.join(str(DATA_ROOT), "logs", "access.log"),
    when="midnight", interval=1,
    backupCount=LOG_RETENTION_DAYS - 1, encoding="utf-8", delay=True
)
access_fh.setFormatter(logging.Formatter(
    '%(message)s'  # 中间件已拼好完整格式，不再重复加时间
))
access_logger.addHandler(access_fh)


# ── 访问日志脱敏（uvicorn.access） ─────────────────────────────────────
# [新增 2026-10-17 / 安全] /uploads 等受保护文件因 <img>/新窗口无法带 Authorization 头，
# 按设计改用 ?ftoken= 传递短期文件令牌。该令牌有效期 1 小时、可直接读取受保护文件
# （含人员照片等 PHI），但 uvicorn 的访问日志会把完整 URL（含查询串）原样写盘：
#   INFO: 127.0.0.1:52190 - "GET /uploads/admin/xxx.jpg?ftoken=OTA1...%3D%3D" 404 Not Found
# 任何能读日志的人都能在有效期内复用该令牌取文件，属于「日志泄露凭据」。
# 这里在记录格式化前就地替换参数值，保留 URL 结构与参数名便于排查，只抹掉值。
#
# 注意：过滤器挂在 logger 上而非 handler 上 —— uvicorn 启动时由 dictConfig 重建
# handler，但 logger 级 filter 在应用模块导入时（dictConfig 之后）附加，不会被清掉。
class _RedactSensitiveQuery(logging.Filter):
    """访问日志脱敏：把 URL 查询串中的凭据类参数值替换为 ***。"""

    _SENSITIVE_KEYS = ("ftoken", "token", "access_token", "refresh_token", "password", "pwd")

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003 (logging 约定名)
        # 脱敏失败绝不允许影响日志本身，更不允许抛异常阻断请求流程
        try:
            args = record.args
            # uvicorn.access 的参数形如 (client_addr, method, full_path, http_version, status)
            if not isinstance(args, tuple) or len(args) < 3:
                return True
            full_path = args[2]
            if not isinstance(full_path, str) or "?" not in full_path:
                return True
            base, query = full_path.split("?", 1)
            parts = []
            for item in query.split("&"):
                key = item.split("=", 1)[0]
                if key.lower() in self._SENSITIVE_KEYS:
                    parts.append(f"{key}=***")
                else:
                    parts.append(item)
            new_args = list(args)
            new_args[2] = f"{base}?{'&'.join(parts)}"
            record.args = tuple(new_args)
        except Exception:
            pass
        return True


logging.getLogger("uvicorn.access").addFilter(_RedactSensitiveQuery())


# ── URL → 业务操作分类 ──────────────────────────────────────────────
# [改进] 通过路径前缀将 HTTP 请求归类为业务操作，方便日志阅读和后续审计统计。
# 映射规则：前缀 → 操作标签；按长度降序匹配（最具体优先）。
OPERATION_MAP = [
    ("/api/auth/login",              "登录"),
    ("/api/auth/logout",             "登出"),
    ("/api/auth/refresh",            "刷新令牌"),
    ("/api/auth/change-password",    "修改密码"),
    ("/api/auth/me",                 "获取当前用户"),
    ("/api/auth/profile",            "获取当前用户"),
    ("/api/staff/",                  "人员管理"),
    ("/api/users/",                  "用户管理"),
    ("/api/departments/",            "科室管理"),
    ("/api/roles/",                  "角色管理"),
    ("/api/audit/",                  "审计日志"),
    ("/api/uploads/",                "文件上传"),
    ("/api/staff-cards/",            "工牌管理"),
    ("/api/notifications/",          "通知公告"),
    ("/api/chunk-upload/",           "分片上传"),
    ("/api/system-config/",          "系统配置"),
    ("/api/public/branding",         "品牌信息"),
    ("/api/branding/",               "品牌设置"),
    ("/api/public/registration",     "自助注册"),
    ("/api/registration-requests",   "账号审核"),
    ("/api/account-settings",        "账号设置"),
    # [新增 2026-09-14] 功能开关（公开特性读取 + 设置页汇总）
    ("/api/public/features",         "功能开关"),
    ("/api/feature-settings",        "功能开关"),
    ("/api/regulations/",            "制度管理"),
    ("/api/signages/",               "标识管理"),
    ("/api/floor-plans/",            "平面图管理"),
    ("/api/signage-alerts/",         "标识预警"),
    ("/api/signage-export/",         "标识导出"),
    ("/api/signage-batch/",          "标识批量操作"),
    ("/api/user-department-scope/",  "用户科室范围"),
    ("/api/data-io/",                "数据导入导出"),
    ("/api/health",                  "健康检查"),
]


def classify_operation(path: str) -> str:
    """根据请求路径返回业务操作分类标签，未知路径返回"其他" """
    for prefix, label in OPERATION_MAP:
        if path.startswith(prefix):
            return label
    return "其他"


# ── 前端静态资源判定（用于跳过访问日志） ─────────────────────────────
# [新增 2026-09-22 / Docker] 单容器部署后，前端 JS/CSS/字体/图片与后端同源，
# 一次页面刷新就会产生数十条资源请求。这些请求没有业务上下文，全部写入 access
# 日志只会淹没真正的业务访问轨迹（人员查看、数据导出等），故不记录。
# 必须排除 /api、/uploads、/public：接口调用与业务文件访问（含 PHI 照片）是审计
# 对象，需逐条留痕，不能因为路径带文件后缀就被当成静态资源跳过。
_STATIC_ASSET_RE = re.compile(
    r"\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot)$", re.IGNORECASE
)


def is_static_asset_path(path: str) -> bool:
    """判断是否为前端构建产物请求（无业务含义，不记访问日志）。"""
    if path.startswith(("/api/", "/uploads/", "/public/")):
        return False
    return path.startswith("/assets/") or _STATIC_ASSET_RE.search(path) is not None


# ── HTTP 请求日志中间件 ──────────────────────────────────────────────
class RequestLogMiddleware:
    """
    记录每条 HTTP 请求的完整生命周期：
    时间 · 用户 · 方法 · 路径 · 分类 · 状态码 · 耗时 · 错误原因

    日志级别：2xx/3xx → INFO | 4xx → WARNING | 5xx → ERROR
    慢查询（> 1s）自动追加 [SLOW] 标记
    """

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # [新增 2026-09-22 / Docker] 前端静态资源直接放行、不记录访问日志（原因见上方）
        if is_static_asset_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return

        # [新增 2026-11-03] 请求号提到 16 位并回写响应头。
        # 原为 8 位且只进日志：跨天聚合时碰撞概率不可忽略，且用户报「保存失败」
        # 时手上没有任何可对齐的标识。
        request_id = uuid.uuid4().hex[:16]
        start = _time.time()
        method = scope.get("method", "?")
        path = scope.get("path", "?")

        # 尝试从请求头中提取用户信息（由 enforce_password_change 前置中间件已解码）
        # 这里不重复解码 JWT，只读取中间件可能设置的 request.state
        # 因 ASGI 层面无 request.state，后续在 send 中通过 headers 收集
        # 实际用户信息由 enforce_password_change 在前面处理，此处仅简单记录

        status_code = [0]
        error_reason = [""]
        error_exc = [None]
        user_info = [""]

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status_code[0] = message["status"]
                # [新增 2026-11-03] 回写 X-Request-Id：前端错误提示带上该值后，
                # 用户反馈可直接对齐到这一条访问日志（OBS-03 的最小闭环）。
                # 先剔除同名头，避免上游（或后续中间件）重复设置导致浏览器取到旧值。
                response_headers = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != b"x-request-id"
                ]
                response_headers.append((b"x-request-id", request_id.encode("ascii")))
                message["headers"] = response_headers
                # 尝试从响应头中获取用户标识（enforce_password_change 可注入）
                for name, value in response_headers:
                    if name == b"x-user-id":
                        user_info[0] = value.decode("utf-8", errors="replace")
                        break
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except HTTPException as exc:
            status_code[0] = exc.status_code
            error_reason[0] = str(exc.detail)
            raise
        except Exception as exc:
            status_code[0] = 500
            error_reason[0] = f"{type(exc).__name__}: {exc}"
            error_exc[0] = exc
            raise
        finally:
            duration = _time.time() - start
            op_label = classify_operation(path)
            sc = status_code[0]
            uid = user_info[0] or "-"
            err = f" | ERROR={error_reason[0]}" if error_reason[0] else ""
            slow = " | SLOW" if duration > 1.0 else ""
            level = logging.WARNING if 400 <= sc < 500 else (logging.ERROR if sc >= 500 else logging.INFO)

            parts = [
                f"[{request_id}]",
                f"[{uid}]",
                f"{method:7s}",
                f"{path:50s}",
                f"({op_label})",
                f"→ {sc}",
                f"in {duration*1000:.0f}ms{slow}",
                err,
            ]
            line = " ".join(p for p in parts if p)

            # [修正 2026-09-19] 职责分离，消除双写与重复告警。
            #
            # 原实现把**每一条**请求都同时写 access 与运行日志（两行内容完全相同），
            # 且 5xx 时两个 logger 各记一条 ERROR + 堆栈 —— 同一次异常产生两条告警，
            # 4xx（令牌过期、探测请求）也会持续污染运行日志。
            #
            # 现按职责划分：
            #   access 日志 = 访问审计，记录**全部请求**（保留完整轨迹）；
            #   运行日志   = 服务端诊断，只记「5xx 异常」与「慢请求」。
            #
            # 关于 5xx 的去重：未处理异常（error_exc 非空）已由全局异常处理器
            # _global_exception_handler 写入运行日志并归集到 SystemLog，此处不再重复；
            # 而**显式返回**的 5xx（如路由内直接返回 500 响应、HTTPException(5xx)）
            # 不经过全局处理器，因此这里补记一条，确保运行日志不出现盲区。
            # 二者互斥，故每次 5xx 在运行日志中恰好一条。
            if sc >= 500:
                access_logger.error(line, exc_info=error_exc[0])
                if error_exc[0] is None:
                    logger.error(line)
            elif duration > 1.0:
                # 慢请求：即使状态码正常也值得关注（可能预示数据库锁或外部依赖变慢）
                access_logger.log(level, line)
                logger.warning(f"{line} | 慢请求")
            else:
                access_logger.log(level, line)


# ── 应用实例 ─────────────────────────────────────────────────────────
# [新增 2026-09-21 / 代码质量审计 Q-13] 迁移到 lifespan。
#
# 原实现用 `@app.on_event("startup")` / `"shutdown")` 两个独立钩子，该 API 自
# FastAPI 0.115 起已弃用，官方推荐 lifespan 异步上下文管理器。风险不只是"未来
# 会报弃用警告"：on_event 的 shutdown 钩子在部分版本/部署方式（如多 worker、
# 异常退出路径）下可能不被触发 —— 而本项目 shutdown 的职责是**关闭 APScheduler
# 调度器**，漏掉会让定时任务在进程退出后留下悬挂状态。
#
# 迁移策略（保持行为完全不变，只换挂载方式）：
#   - startup / shutdown 两个函数的**函数体一行未改**，仅去掉装饰器；
#   - lifespan 按顺序调用它们，语义与原来逐字对应；
#   - 二者定义在文件后部，lifespan 通过函数名引用 —— 由于 Python 在**运行时**
#     解析函数体内的全局名，而 lifespan 真正执行是在应用启动时（届时模块已
#     完全加载），因此引用安全，无需把两个大函数上移。
#
# 注意：startup 抛异常时异常会从 lifespan 传出，导致应用启动失败 ——
# 这与原 on_event 行为一致（原实现也是 `raise`，故意不让应用带病启动）。
@asynccontextmanager
async def lifespan(_app: FastAPI):
    """应用生命周期：启动初始化 → 运行 → 关闭清理。"""
    startup()
    try:
        yield
    finally:
        shutdown()


# ── 安全响应头中间件 ────────────────────────────────────────────────
# [新增 2026-11-30 / 安全] 原实现没有任何安全响应头：`Content-Security-Policy`、
# `X-Content-Type-Options`、`X-Frame-Options`、`Strict-Transport-Security` 全仓 0 命中。
#
# 为什么必须补：access_token 已改为内存存储（frontend/src/utils/tokenStore.ts），
# 这能防「XSS 读走 localStorage 里的长期凭据」，但**防不了**「XSS 在页面上下文里
# 直接以受害者身份发请求」—— 攻击代码与业务代码同源同上下文，不需要读 token。
# 收敛这条路径只能靠 CSP。
#
# 各项配置的依据（改错任一项都会白屏，务必对照前端实际用到的能力）：
#   script-src 'self'           index.html 无内联脚本，Vite 产物为外链 module
#   style-src  'unsafe-inline'  antd 5 运行时注入 <style>；SignageDetail 还会
#                               通过 scopeCss 注入样式块，必须放开内联样式
#   img-src    data: blob:      favicon 为 data URI（index.html:8）、上传预览用 blob:
#   media-src  blob:            视频预览
#   worker-src blob:            分片上传/二维码可能起 worker
#   object-src 'none'           不依赖 <object>/<embed>
#   frame-ancestors 'none'      与 X-Frame-Options: DENY 双保险，防点击劫持
_CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "media-src 'self' blob:; "
    "connect-src 'self'; "
    "worker-src 'self' blob:; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)

# [调整 2026-12-11 / 安全] 灰度观察完成（Report-Only 运行至今无违规、无白屏），
# 按计划切换为**强制**：违规资源由浏览器实际拦截，不再只是控制台提示。
# 如线上出现疑似 CSP 导致的加载异常，可临时把头名改回
# "Content-Security-Policy-Report-Only" 重新灰度定位后再强制。
_CSP_HEADER_NAME = "Content-Security-Policy"

_SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "strict-origin-when-cross-origin"),
    ("Permissions-Policy", "geolocation=(), microphone=(), camera=()"),
    (_CSP_HEADER_NAME, _CSP_POLICY),
)


def _scope_header(scope: Scope, name: bytes) -> str:
    """读取 ASGI scope 中的请求头（ASGI 规定头名一律小写），缺失时返回空串。"""
    for key, value in scope.get("headers", []):
        if key.lower() == name:
            return value.decode("latin-1").strip().lower()
    return ""


class SecurityHeadersMiddleware:
    """为所有 HTTP 响应注入安全响应头。

    采用纯 ASGI 实现而非 BaseHTTPMiddleware：后者会包装响应体，
    对 /api/data-io 的导出下载与 /uploads 的 FileResponse 有额外开销与已知兼容问题，
    与本项目 RequestLogMiddleware 的实现风格保持一致。

    HSTS 只在「实际为 HTTPS」时下发（含反向代理透传的 `X-Forwarded-Proto: https`）
    —— 容器自身只跑 HTTP，对外 443 由宿主机 nginx 终止 TLS 并透传该头；
    若代理未透传，则视为 HTTP 不下发 HSTS，避免浏览器在 max-age 内被强制升级
    https 而打不开站点。
    """

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        is_https = (
            scope.get("scheme") == "https"
            or _scope_header(scope, b"x-forwarded-proto") == "https"
        )

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {name.decode("latin-1").lower() for name, _ in headers}
                extra = list(_SECURITY_HEADERS)
                if is_https:
                    extra.append((
                        "Strict-Transport-Security",
                        "max-age=31536000; includeSubDomains",
                    ))
                for name, value in extra:
                    if name.lower() not in existing:
                        headers.append((name.encode("latin-1"), value.encode("latin-1")))
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_wrapper)


# [安全修复 2026-11-30] 生产环境关闭交互式 API 文档与 OpenAPI 描述文件。
# 原实现始终开放 /docs、/redoc、/openapi.json，且 enforce_password_change 中间件的
# PUBLIC_PATHS 还显式放行了这三条路径 —— 等于把 40 个 router、300+ 个端点的
# 完整参数与响应结构公开给任何能访问该端口的人，为攻击者提供精准攻击地图。
# 本地开发仍需文档，因此仅在 production 关闭。
_IS_PRODUCTION = settings.environment == "production"

app = FastAPI(
    title=settings.app_name,
    version=APP_VERSION,
    lifespan=lifespan,
    docs_url=None if _IS_PRODUCTION else "/docs",
    redoc_url=None if _IS_PRODUCTION else "/redoc",
    openapi_url=None if _IS_PRODUCTION else "/openapi.json",
)

# 中间件注册顺序：后注册的在外层（先执行）。RequestLogMiddleware 放在最外以捕获所有请求。
app.add_middleware(RequestLogMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Origin", "X-Requested-With"],
    # [新增 2026-11-03] 跨域部署时浏览器默认只能读到简单响应头，
    # 必须显式暴露，否则前端取不到 X-Request-Id（同源部署无此限制）。
    expose_headers=["X-Request-Id"],
)

# [新增 2026-11-30 / 安全] 安全响应头放在最外层（最后注册）：即使内层中间件
# 提前返回（鉴权 401/403、限流 429）或全局异常处理器产出 500，安全头也不会丢失。
app.add_middleware(SecurityHeadersMiddleware)


# [新增 2026-09-17] 待审核账号（User.review_status == "pending"）的接口白名单。
# 背景：自助注册成功即可登录系统查看/修改个人资料，审核通过后才获得角色的完整权限。
# 待审核期间仅放行以下接口，其余一律 403（由 enforce_password_change 中间件统一拦截）：
#   - 认证类：读取本人信息 / 提交资料 / 修改密码 / 登出 / 刷新令牌
#   - 本人资料：读取本人人员档案、我的变更记录与撤回、科室下拉（资料表单需要）
#   - 本人文件：形象照/工卡上传、分片上传、文件存在性检查（服务端另有本人或权限校验）
_PENDING_REVIEW_EXACT_PATHS = frozenset({
    "/api/auth/me",
    "/api/auth/profile",
    "/api/auth/change-password",
    "/api/auth/logout",
    "/api/auth/refresh",
    "/api/users/profile/me",
    "/api/staff-changes/mine",
    "/api/uploads/check",
    "/api/departments/all",
})

# 前缀白名单（命中即放行；服务端在各接口内另有归属/权限校验）
_PENDING_REVIEW_PATH_PREFIXES = (
    "/api/uploads/photo/",   # 本人形象照上传/删除
    "/api/upload/",          # 分片上传：init/status/chunk/complete/cancel
)
_PENDING_REVIEW_CHANGE_CANCEL_RE = re.compile(r"^/api/staff-changes/[^/]+/cancel$")
_PENDING_REVIEW_SELF_STAFF_RE = re.compile(r"^/api/staff/([^/]+)$")


def _pending_review_allowed(request: Request, employee_id: str) -> bool:
    """待审核账号是否可访问该请求（白名单判定，说明见上方常量）。"""
    path = request.url.path
    if path in _PENDING_REVIEW_EXACT_PATHS:
        return True
    # 人员档案：仅允许 GET 本人的档案（供「个人信息」页回填资料）
    match = _PENDING_REVIEW_SELF_STAFF_RE.match(path)
    if match:
        return request.method == "GET" and match.group(1) == employee_id
    if _PENDING_REVIEW_CHANGE_CANCEL_RE.match(path):
        return True
    return path.startswith(_PENDING_REVIEW_PATH_PREFIXES)


def _can_access_upload_path(db, user, rel_path: str) -> bool:
    """判断用户是否有权访问该具体上传文件（对应审计问题 2）。

    背景：/uploads 目录整体挂载为静态文件服务，原中间件只校验「令牌有效且未登出」，
    不校验请求者是否有权查看该文件，导致任意已认证用户只要知道 URL 就能
    跨科室下载他人的人脸照 / 侧面照 / 工牌照等 PHI。

    实现：上传文件命名规范为 {工号}_{类型}_{时间戳}_{随机}.ext，
    因此可从文件名首段解析出归属工号。若能解析出归属人员，
    则按该人员科室走与 staff/users 路由一致的数据范围校验；
    无法归属时（制度附件、标识照片、平面图等）维持原「已认证即可访问」的行为。
    """
    import os as _os

    # [新增 2026-09-30] 任务附件（uploads/tasks/<任务ID>/…）：按任务可见性管控。
    # 必须放在"按文件名首段解析工号"之前：任务附件的文件名不含工号，
    # 若走到后面的兜底分支会被判为"无法归属 → 已认证即可访问"，
    # 导致任意登录账号只要知道 URL 就能下载他人任务的附件（同为 PHI 敏感材料）。
    if (rel_path or "").startswith("tasks/"):
        parts = (rel_path or "").split("/")
        try:
            task_id = int(parts[1]) if len(parts) > 2 else 0
        except (IndexError, ValueError):
            return False
        from app.models.task import DesignTask
        from app.services.task_service import can_view_task
        task = db.query(DesignTask).filter(DesignTask.id == task_id).first()
        if task is None:
            return False
        try:
            return can_view_task(db, user, task)
        except Exception as task_err:
            logger.warning(f"任务附件权限校验异常，按拒绝处理: {task_err}", exc_info=True)
            return False

    # [新增 2026-10-21] 宣传物料直链（uploads/promo/…）：
    # 未过期且未隐藏的物料本就全员可查看，允许已认证账号直读 —— 前端据此用
    # <img>/<video>/<iframe> 原生加载，支持 Range 流式播放与浏览器缓存（预览秒开）。
    # 过期 / 隐藏物料必须走 /api/promo-materials 的鉴权接口，直链一律拒绝，
    # 避免拿到 URL 就绕过水印与可见性限制。
    if (rel_path or "").startswith("promo/"):
        from app.models.promo_material import PromoMaterial
        from app.services.promo_material_service import PROMO_EXTENSIONS

        promo_stem = _os.path.splitext(_os.path.basename(rel_path or ""))[0]
        # 注意：必须包含全部派生文件前缀（thumb_ 缩略图 / prev_ 预览图 /
        # cover_ 封面 / wm_ 过期水印），否则派生文件无法反查主记录 → 直链一律 403。
        for _prefix in ("prev_", "thumb_", "cover_", "wm_"):
            if promo_stem.startswith(_prefix):
                promo_stem = promo_stem[len(_prefix):]
                break
        # 用精确文件名匹配（不用 LIKE：文件名里的下划线是 LIKE 通配符）
        candidates = [f"promo/{promo_stem}{ext}" for ext in PROMO_EXTENSIONS]
        promo = (
            db.query(PromoMaterial)
            .filter(PromoMaterial.stored_path.in_(candidates))
            .first()
        )
        if promo is None:
            return False
        return (not promo.is_expired) and (not promo.is_hidden)

    fname = _os.path.basename(rel_path or "")
    stem = _os.path.splitext(fname)[0]
    # [安全修复 2026-11-30] 安全判定一律 fail-closed：
    # 无法从文件名解析出归属时，不再"默认放行"，而是拒绝。否则任何命名异常的
    # 文件都会对全部已认证账号（含最低权限的职员）开放下载。
    if not stem:
        return False
    emp_id = stem.split("_")[0]
    if not emp_id:
        return False

    # 访问本人自己的文件始终允许
    if getattr(user, "employee_id", None) == emp_id:
        return True

    from app.models.staff import Staff
    staff = db.query(Staff).filter(Staff.employee_id == emp_id).first()
    if staff is None:
        # [新增 2026-09-17] 文件库（uploads/files/）：设计源文件按 file.view 权限管控。
        # [安全修复 2026-11-30] 原实现只对 files/ 做了权限校验，其余非人员目录
        # （标识照片 / 巡检 / 维修 / 设计源文件）一律 return True，任意已认证账号
        # 只要猜到 URL 就能下载，完全绕开 RBAC。现按目录映射到对应模块的只读权限点。
        try:
            from app.dependencies import (
                has_permission,
                PERM_FILE_VIEW,
                PERM_SIGNAGE_VIEW,
            )

            scope = (rel_path or "").split("/", 1)[0]
            if scope == "files":
                return has_permission(user, PERM_FILE_VIEW)
            if scope == "signage":
                # 该目录同时承载标识现场照片与历史设计源文件，两者任一权限即可
                return has_permission(user, PERM_FILE_VIEW) or has_permission(
                    user, PERM_SIGNAGE_VIEW
                )
            if scope in ("inspection", "repair"):
                return has_permission(user, PERM_SIGNAGE_VIEW)
        except Exception as _perm_err:
            logger.error(
                "上传文件权限校验异常，按拒绝处理: %s: %s",
                type(_perm_err).__name__,
                _perm_err,
                exc_info=True,
            )
            return False
        # 其余共享目录（richtext 富文本图 / departments 科室合照 / regulations 制度图等）
        # 属全单位可见内容，维持「已认证即可读」。如需按模块收紧，在上方追加映射即可。
        return True

    try:
        from app.dependencies import has_department_access
        return has_department_access(user, staff.department, db)
    except Exception as _e:
        # [安全修复 2026-11-30] 原实现异常时 return True（放行），等于任意一次校验
        # 异常就把全院员工照片对所有人开放。改为 fail-closed。
        logger.error(
            "上传文件归属校验异常，按拒绝处理: %s: %s",
            type(_e).__name__,
            _e,
            exc_info=True,
        )
        return False


# 首次登录强制改密中间件（防止绕过前端直接调用API）
@app.middleware("http")
async def enforce_password_change(request, call_next):
    """如果 must_change_password 为 True，仅允许改密和公共接口"""
    from fastapi.responses import JSONResponse
    from app.utils import decode_token

    path = request.url.path
    # 无需校验的公开端点
    # [安全修复 2026-11-30] 移除 /docs、/redoc、/openapi.json：
    # 生产环境已不注册这三条路由（见 app = FastAPI(...) 处），此处同时移除白名单，
    # 避免日后有人恢复路由时被本中间件无意放行。
    PUBLIC_PATHS = {
        "/api/auth/login", "/api/auth/refresh", "/api/auth/logout",
        "/api/health", "/",
        # [新增 2026-09-10] 品牌公开只读接口：登录页与强制改密用户均需读取
        "/api/public/branding",
        # [新增 2026-09-10] 登录页自助注册：选项读取与申请提交均免登录
        "/api/public/registration/options",
        "/api/public/registration",
        # [新增 2026-09-14] 功能开关公开读取：登录页/首屏即需据此决定入口显隐
        "/api/public/features",
    }
    if path in PUBLIC_PATHS:
        return await call_next(request)

    # 上传目录（含人员照片/卡片/科室合照等 PHI）受保护：
    # 必须携带有效 Bearer 令牌或短期文件访问令牌（?ftoken=），杜绝未登录下载
    if path.startswith("/uploads"):
        rel_path = path[len("/uploads/"):] if path.startswith("/uploads/") else ""
        if "/_chunks/" in path or path.endswith("/_chunks"):
            return JSONResponse(status_code=404, content={"detail": "资源不存在"})

        from app.database import SessionLocal
        from app.models.user import User

        auth_header = request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            from app.utils import decode_token
            from app.services.auth_service import is_token_blacklisted
            token = auth_header[7:]
            payload = decode_token(token)
            if payload:
                _db = SessionLocal()
                try:
                    employee_id = payload.get("sub")
                    user = (
                        _db.query(User).filter(User.employee_id == employee_id).first()
                        if employee_id else None
                    )
                    # [修复/问题13] 与 get_current_user 口径保持一致：
                    # 原实现只验签 + 查黑名单，不校验 is_active / must_change_password，
                    # 已被禁用或强制改密但令牌未过期的账号仍可下载 PHI 文件。
                    if user is None or not user.is_active or user.must_change_password:
                        return JSONResponse(status_code=403, content={"detail": "未授权访问文件"})
                    # [改进/F4] 登出黑名单校验：令已登出/被踢下线的 token 立即失效
                    if is_token_blacklisted(_db, token):
                        return JSONResponse(status_code=403, content={"detail": "未授权访问文件"})
                    # [修复] 与 get_current_user 口径一致：改密/重置后旧 token 立即失效。
                    # 原实现缺失该校验，导致改密前签发的 access token 仍可继续下载
                    # /uploads 下的 PHI 文件（人脸照/工牌照等），直至令牌自然过期。
                    from app.utils import is_token_stale_after_password_change
                    if is_token_stale_after_password_change(payload.get("pwd_changed_at"), user.password_changed_at):
                        return JSONResponse(status_code=401, content={"detail": "密码已修改，请重新登录"})
                    # [修复/问题2] 按文件归属做数据范围校验，防止跨科室越权读取
                    if not _can_access_upload_path(_db, user, rel_path):
                        return JSONResponse(status_code=403, content={"detail": "无权访问该文件"})
                finally:
                    _db.close()
                return await call_next(request)

        ftoken = request.query_params.get("ftoken")
        if ftoken:
            from app.services.auth_service import resolve_user_from_file_token
            _db = SessionLocal()
            try:
                # [安全 2026-12-09] 与 Bearer 分支对齐：除 is_active 外，补上
                # must_change_password 与「改密前签发的令牌立即失效」两项校验。
                user, deny_reason = resolve_user_from_file_token(_db, ftoken)
                if user is None:
                    status_code = 401 if deny_reason == "stale" else 403
                    return JSONResponse(status_code=status_code, content={"detail": "未授权访问文件"})
                # [修复/问题2] 与 Bearer 路径一致的文件归属校验
                if not _can_access_upload_path(_db, user, rel_path):
                    return JSONResponse(status_code=403, content={"detail": "无权访问该文件"})
            finally:
                _db.close()
            return await call_next(request)
        return JSONResponse(status_code=403, content={"detail": "未授权访问文件"})

    # [新增 2026-09-10] 公开品牌静态资源（/public 下的 Logo）：无需鉴权，直接放行
    if path.startswith("/public"):
        return await call_next(request)

    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        token = auth_header[7:]
        payload = decode_token(token)
        if payload:
            employee_id = payload.get("sub")
            if employee_id:
                from app.database import SessionLocal
                from app.models.user import User
                db = SessionLocal()
                try:
                    user = db.query(User).filter(User.employee_id == employee_id).first()
                    if user and user.must_change_password:
                        # [安全 2026-12-09] 仅放行「改密」与「只读自身信息」。
                        # 原白名单按路径判断且包含 /api/auth/profile（PUT），导致首登
                        # 强制改密期间仍可改个人资料并触发变更审核，与「改密前只应能改密」
                        # 的意图矛盾；现按「方法 + 路径」精确放行，profile 不再豁免。
                        allowed = (
                            (request.method == "POST" and path == "/api/auth/change-password")
                            or (request.method == "GET" and path == "/api/auth/me")
                        )
                        if not allowed:
                            return JSONResponse(
                                status_code=403,
                                content={"detail": "首次登录必须修改密码后，才能使用其他功能"}
                            )
                    # [新增 2026-09-17] 待审核账号（自助注册后尚未通过审核）：
                    # 可正常登录，但仅放行认证与本人资料相关接口，其余一律 403；
                    # 前端据此精简菜单并把用户引导至「个人信息」页完善资料、等待审核。
                    elif user is not None and getattr(user, "review_status", "approved") == "pending":
                        if not _pending_review_allowed(request, employee_id):
                            return JSONResponse(
                                status_code=403,
                                content={"detail": "账号正在审核中，审核通过前仅可查看与修改个人信息"}
                            )
                finally:
                    db.close()

    return await call_next(request)


# 注册路由
#
# [新增 2026-09-14] 功能开关（系统设置 → 功能开关）的接口层强制：
# 功能被管理员关闭后，该模块**所有**接口统一返回 403，避免仅靠前端隐藏菜单而被绕过。
# 用 include_router(dependencies=...) 集中声明而非逐个接口挂载 —— 新增接口自动受控、不会漏挂。
_FEATURE_MESSAGES_DEPS = [Depends(require_feature_enabled("messages"))]
_FEATURE_SIGNAGE_DEPS = [Depends(require_feature_enabled("signage"))]
# [新增 2026-09-14] 制度牌（制度管理）
_FEATURE_REGULATION_DEPS = [Depends(require_feature_enabled("regulation"))]
# [新增 2026-09-30] 协作需求排期（品牌部协作需求）
_FEATURE_TASKS_DEPS = [Depends(require_feature_enabled("tasks"))]
# [新增 2026-10-17] 文件管理：由「标识平面」类目迁出，改为独立开关控制，
# 关闭文件管理不再影响标识平面相关接口，反之亦然。
_FEATURE_FILE_DEPS = [Depends(require_feature_enabled("file"))]
# [新增 2026-10-21] 系统公告：单位可整体停用公告能力（关闭后不再弹窗、菜单隐藏）。
# [调整 2026-11-30] 未配置时按功能默认值停用（见 FEATURE_DEFAULT_ENABLED）。
_FEATURE_ANNOUNCEMENT_DEPS = [Depends(require_feature_enabled("announcement"))]
# [新增 2026-10-21] 宣传物料：单位可整体停用该模块（关闭后菜单隐藏、接口 403）。
_FEATURE_PROMO_DEPS = [Depends(require_feature_enabled("promo"))]
# [移除 2026-11-30] _FEATURE_MFRP_DEPS（MFRP服务开关）：功能已整体下线。

app.include_router(auth.router)
# [安全修复 2026-11-30] 「测试账号快捷登录」（/api/auth/demo-accounts、/demo-login）
# 仅在本地开发且显式开启时注册。生产环境这两个路径**不存在**（404），
# 而不是仅靠运行时判断返回空列表 —— 避免漏配 ENVIRONMENT 就把免密登录超管的后门
# 暴露到公网。白名单账号本身也由 services/demo_accounts.py 二次校验。
if settings.environment == "development" and settings.demo_login_enabled:
    app.include_router(auth.demo_router)
    logger.warning("已启用测试账号快捷登录（仅限本地开发环境使用）")
app.include_router(staff.router)
app.include_router(users.router)
app.include_router(departments.router)
app.include_router(audit.router)
app.include_router(roles.router)
app.include_router(data_io.router)
app.include_router(uploads.router)
app.include_router(staff_cards.router)
app.include_router(notifications.router)
# [新增 2026-09-11] 站内信（统一消息中心：系统通知 + 群发/私发 + 标注）
# [调整 2026-09-14] 受功能开关 feature_messages_enabled 控制
app.include_router(messages.router, dependencies=_FEATURE_MESSAGES_DEPS)
app.include_router(chunk_upload.router)
app.include_router(system_config.router)
# [新增 2026-09-10] 品牌设置路由（公开品牌读取 + Logo 上传/重置）
app.include_router(branding.router)
# [新增 2026-09-10] 账号设置汇总 + 自助注册/审核
app.include_router(account_settings.router)
app.include_router(registration.router)
# [新增 2026-09-11] 人员信息变更审核（立即生效 + 追认/回滚；站内信「去审核」跳转）
app.include_router(staff_change.router)
# [调整 2026-09-14] 制度牌（制度管理）受功能开关 feature_regulation_enabled 控制
app.include_router(regulations.router, dependencies=_FEATURE_REGULATION_DEPS)
# [新增 2026-09-14] 功能开关：公开特性读取 + 设置页汇总（自身不受开关控制）
app.include_router(feature_settings.router)
# [新增 2026-09-15] 通知设置（系统设置 → 通知设置：事件级开关 / 文案模板 / 收件人规则）
# 自身不受功能开关控制；权限为独立权限点 feature.notification（「系统设置」分类下的「通知设置」项）
app.include_router(notification_settings.router)
# ── 以下均属「标识平面」或「标识设置」，统一受 feature_signage_enabled 单一开关控制 ──
# （对应需求：将标识平面与标识设置合并为单一开关）
app.include_router(signages.router, dependencies=_FEATURE_SIGNAGE_DEPS)
app.include_router(floor_plans.router, dependencies=_FEATURE_SIGNAGE_DEPS)
app.include_router(signage_alerts.router, dependencies=_FEATURE_SIGNAGE_DEPS)
app.include_router(signage_export.router, dependencies=_FEATURE_SIGNAGE_DEPS)
app.include_router(signage_batch.router, dependencies=_FEATURE_SIGNAGE_DEPS)
# [移除 2026-11-30] signage_import.router（标识采集包导入）：MFRP 采集站已下线，无采集包来源。
# 注意：user_department_scope 属「用户/角色」范畴（角色管理的数据范围配置），不随标识开关关闭
app.include_router(user_department_scope.router)
# [修复 2026-09-03] 注册院区管理路由
app.include_router(campus.router, dependencies=_FEATURE_SIGNAGE_DEPS)
# [修复 2026-09-04] 注册标识分类和供应商路由
app.include_router(signage_categories.router, dependencies=_FEATURE_SIGNAGE_DEPS)
app.include_router(suppliers.router, dependencies=_FEATURE_SIGNAGE_DEPS)
# [新增 2026-09-05] 注册标识巡检路由（移动端巡检打卡与历史查询）
app.include_router(signage_inspections.router, dependencies=_FEATURE_SIGNAGE_DEPS)
# [新增 2026-09-09] 标识维修记录（查看全部维修记录并按条件导出，权限 signage.repair）
app.include_router(signage_repairs.router, dependencies=_FEATURE_SIGNAGE_DEPS)
# [新增 2026-09-17] 文件库（设计文件集中管理：分类 / 标签 / 版本 / 回收站 / 标准设计文件）
# [调整 2026-10-17] 由「标识平面」类目迁出：改为受独立的功能开关 feature_file_enabled 控制，
# 与标识平面开关解耦（关闭标识功能不再影响文件库，反之亦然）。
app.include_router(design_files.router, dependencies=_FEATURE_FILE_DEPS)
app.include_router(file_taxonomy.category_router, dependencies=_FEATURE_FILE_DEPS)
app.include_router(file_taxonomy.tag_router, dependencies=_FEATURE_FILE_DEPS)
# [新增 2026-09-30] 协作需求排期（品牌部协作需求）
# 受「系统设置 → 功能开关 → 协作需求」控制；权限点为分类「协作需求」下的 task.*
app.include_router(tasks.router, dependencies=_FEATURE_TASKS_DEPS)
# [移除 2026-11-30] portal_sync.router（外网协作站同步）：MFRP 功能已整体下线。
# [新增 2026-10-16] 自动运维：作业清单、手动执行、健康快照。
# 权限点为 system.backup（「数据备份」，默认仅超管），在各接口内聚；不受功能开关约束
app.include_router(ops.router)
# [新增 2026-10-20] 系统公告：所有登录用户可读，超管可在接口内部校验后维护。
# [调整 2026-10-21] 受「系统设置 → 功能开关 → 系统公告」控制：
# 单位停用公告后，菜单入口隐藏、不再弹出公告，接口统一 403。
app.include_router(announcements.router, dependencies=_FEATURE_ANNOUNCEMENT_DEPS)
# [新增 2026-10-21] 宣传物料：受「系统设置 → 功能开关 → 宣传物料」控制；
# 权限点为分类「宣传物料」下的 promo.view（默认全员）/ promo.manage（品牌部 + 超管）。
app.include_router(promo_materials.router, dependencies=_FEATURE_PROMO_DEPS)


# ── 全局未处理异常处理器 ────────────────────────────────────────────
# [改进 2026-09-09] 将未捕获的服务端异常（5xx）归集到系统日志（SystemLog 错误分类），
# 保证前端「数据管理-系统日志」可查询到服务端异常留痕；HTTPException 仍走默认处理。
from app.database import SessionLocal as _AuditSessionLocal
from app.models.system_log import SystemLog as _SystemLog


# [新增 2026-09-22] 识别"库结构与代码不匹配"类错误所用的模式。
# SQLAlchemy 的 OperationalError 会把底层 sqlite3 的原始信息保留在字符串里，
# 因此可以直接匹配（不依赖异常类型，因为包装层级可能随版本变化）。
_SCHEMA_ERROR_PATTERNS = (
    (re.compile(r"no such table:\s*([\w.]+)"), "数据表"),
    (re.compile(r"no such column:\s*([\w.]+)"), "数据字段"),
)


def _diagnose_schema_error(exc: Exception) -> str | None:
    """识别结构类错误，返回可照做的中文指引；不属于此类则返回 None。

    为什么要单独处理这一类：它的**现象**（500 服务器内部错误）与**解法**
    （重启应用自动补齐结构）之间没有任何提示关系，使用者只能靠经验或逐层翻日志
    才能从前者推到后者。这类"有明确解法却不告知"的错误，排查成本远高于它的
    实际复杂度，值得为它单独写一条文案。

    典型触发场景：恢复了一份较旧版本的备份（那次是 24 张表 vs 当前 50 张），
    而应用未重启，于是查询新表时直接报 no such table。
    """
    msg = str(exc)
    for pattern, kind in _SCHEMA_ERROR_PATTERNS:
        match = pattern.search(msg)
        if match:
            missing = match.group(1)
            return (
                f"数据库结构不完整（缺少{kind} {missing}）。"
                "常见原因是恢复了一份较早版本的备份，且应用未重启以升级表结构。"
                "请重启应用（启动时会自动补齐缺失的表与字段）后重试；"
                "若重启后仍出现该提示，请将本提示与本时间点的系统日志一并反馈给管理员。"
            )
    return None


@app.exception_handler(Exception)
async def _global_exception_handler(request: Request, exc: Exception):
    if isinstance(exc, HTTPException):
        raise exc
    logger.error(f"未处理异常: {request.method} {request.url.path}", exc_info=exc)
    _db = None
    try:
        _db = _AuditSessionLocal()
        _ip = get_client_ip(request)
        _db.add(_SystemLog(
            level="ERROR",
            category="error",
            operator=None,
            content=f"未处理异常: {request.method} {request.url.path}: {type(exc).__name__}: {exc}",
            ip_address=_ip,
            details=None,
        ))
        _db.commit()
    except Exception:
        # [修复 2026-09-19] 原为静默 pass：异常被完全吞掉会让问题无从定位。
        # 此处保持「旁路失败不影响主流程」的语义不变，但降级为 warning 并带堆栈留痕。
        logger.warning(
            "旁路操作失败（已忽略，不影响主流程）", exc_info=True
        )
    finally:
        # [修复/问题8] 原实现在 finally 里直接 _db.close()；若 _AuditSessionLocal()
        # 自身抛异常，_db 从未绑定，此处会抛 NameError 使异常处理器崩溃，
        # 导致本应返回的统一 JSON 500 响应根本发不出去，且掩盖真实异常。
        if _db is not None:
            try:
                _db.close()
            except Exception:
                # [修复 2026-09-19] 原为静默 pass：异常被完全吞掉会让问题无从定位。
                # 此处保持「旁路失败不影响主流程」的语义不变，但降级为 warning 并带堆栈留痕。
                logger.warning(
                    "旁路操作失败（已忽略，不影响主流程）", exc_info=True
                )
    from fastapi.responses import JSONResponse

    # ── [新增 2026-09-22] 结构类错误给出可照做的提示 ──
    # 起因：恢复旧版本备份后，库里缺少 RateLimitRecord 等表，登录时抛
    # `OperationalError: no such table: rate_limit_records`，被这里统一包装成
    # 「服务器内部错误」。用户看到的是"应用损坏了"，管理员在日志里也要翻一阵
    # 才能定位到根因 —— 而根因其实有**明确且简单的解法**（重启以升级结构）。
    #
    # 这类"有解法但不告诉使用者"的错误是排查成本最高的，因此单独识别并给出指引。
    # 注意状态码仍保持 500（前端已有统一的错误处理路径），只把 detail 换成可操作的文案。
    _guidance = _diagnose_schema_error(exc)
    if _guidance:
        return JSONResponse(status_code=500, content={"detail": _guidance})

    return JSONResponse(status_code=500, content={"detail": "服务器内部错误"})


@app.get("/api/health")
def health_check():
    # [调整 2026-09-10] 健康检查文案改为引用 settings.app_name，避免品牌名硬编码
    # [新增 2026-11-03] 暴露版本与构建戳（GIT-08）：线上排查可直接确认
    # 「这台机器跑的是哪个构建」，无需登录或翻镜像 tag。
    return {
        "status": "ok",
        "message": f"{settings.app_name}运行中",
        "version": APP_VERSION,
        "buildStamp": BUILD_STAMP,
    }


# [改进] 使用 DATA_ROOT 确保上传目录指向数据根目录的 data/uploads，与 backend 完全隔离
uploads_dir = os.path.join(str(DATA_ROOT), "uploads")
os.makedirs(uploads_dir, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=uploads_dir), name="uploads")

# [新增 2026-09-10] 公开品牌资源目录：data/public → /public
# 登录页（未认证）需加载单位 Logo，不能复用受鉴权保护的 /uploads。
# 该目录仅存放由品牌接口生成的文件（文件名服务端生成），StaticFiles 不列目录。
from app.services.branding_service import ensure_brand_dir as _ensure_brand_dir
public_dir = os.path.join(str(DATA_ROOT), "public")
_ensure_brand_dir()
app.mount("/public", StaticFiles(directory=public_dir), name="public")


# ── 前端页面托管（Docker 单容器部署） ────────────────────────────────
# [新增 2026-09-22 / Docker] 镜像中前端构建产物位于 <项目根>/frontend/dist，
# 与后端同源提供，好处是：
#   - 同源 → 前端请求 /api、/uploads、/public 不涉及跨域，无需配置 CORS；
#   - 单端口 → 只需暴露 5000，无需额外部署 Nginx 等静态服务器。
# 未提供 dist 时（本地开发用 Vite 起前端、或纯后端部署）行为与改造前一致：
# 根路径重定向到健康检查接口，故对既有部署方式零影响。
#
# 注册顺序要求：本挂载点必须放在所有 API 路由与 /uploads、/public 挂载之后，
# 否则 "/" 会抢先匹配，导致接口与业务文件无法访问。
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"


class SPAStaticFiles(StaticFiles):
    """静态文件优先，未命中时回退到 index.html。

    前端使用 BrowserRouter（history 模式），直接访问或刷新 /staff/list 这类子路由时
    服务器上并不存在同名文件，必须回退 index.html 交由前端路由处理，否则刷新即 404。
    """

    async def get_response(self, path, scope):
        # lookup_path 未命中时返回 (None, None)，据此判断是否需要回退，
        # 避免依赖 Starlette 内部抛出的 404 异常类型（跨版本更稳）
        _full_path, stat_result = self.lookup_path(path)
        if stat_result is None:
            # 接口与静态资源请求不做回退：若把「接口不存在」也返回 index.html，
            # 调用方会拿到 200 + HTML，无法与正常业务响应区分。
            if path.startswith("api/") or "." in path.rsplit("/", 1)[-1]:
                from fastapi.responses import JSONResponse
                return JSONResponse(status_code=404, content={"detail": "Not Found"})
            response = await super().get_response("index.html", scope)
            return self._with_cache_control(response, "index.html")
        response = await super().get_response(path, scope)
        return self._with_cache_control(response, path)

    @staticmethod
    def _with_cache_control(response, path: str):
        """按资源类型补充 Cache-Control。

        [新增 2026-10-17 / 首屏优化] StaticFiles 默认只输出 ETag / Last-Modified，
        不发 Cache-Control，浏览器只能按启发式策略判断新鲜度，实际表现是每次开页
        都要对每个 chunk 回源协商一次。改造成本极低、收益直接：
          - /assets/*：文件名内含构建 hash，内容一变必然改名，可安全 immutable 一年，
            二次访问与站内跳转不再产生任何静态资源请求；
          - 其余（index.html、SPA 路由回退）：no-cache，保证发版立即生效。
            注意 no-cache 不是「不缓存」，而是每次使用前必须回源校验，
            配合 ETag 命中时只返回 304、不重传 body。
        """
        if path.startswith("assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["Cache-Control"] = "no-cache"
        return response


if FRONTEND_DIST.is_dir():
    app.mount("/", SPAStaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
    logger.info(f"前端静态资源已挂载: {FRONTEND_DIST}")
else:
    # 无前端构建产物：保持原有行为（根路径跳转健康检查），" / " 路由在此注册
    # 仍位于所有接口之后，不影响接口匹配
    @app.get("/")
    def root():
        from fastapi.responses import RedirectResponse
        return RedirectResponse(url="/api/health")








# [改造 2026-09-21 / Q-13] 原为 @app.on_event("startup")（已弃用），
# 现由上方 lifespan 调用。函数体保持不变。
def startup():
    """应用启动时初始化数据库"""
    try:
        from app.database import engine, SessionLocal, Base, init_database
        from app.services.role_initializer import init_default_roles
        from app.services.system_config_service import init_default_configs
        from app.services.admin_initializer import init_default_admin
        from app.services.backup_service import start_scheduler

        Base.metadata.create_all(bind=engine)
        # [修复 2026-08-28] 通用自动补列：扫描所有模型字段，与已有库表比对，
        # 缺失的列自动 ALTER TABLE ADD（幂等、仅新增不删改，绝不破坏存量数据）。
        # 这样以后任何版本只要在模型新增字段，部署重启即自动补齐，无需手工登记补列清单。
        from sqlalchemy import inspect as sa_inspect, text as sa_text
        # 确保全部模型已注册到 Base.metadata（app.models.__init__ 聚合了所有模型）
        from app import models as _all_models  # noqa: F401
        insp = sa_inspect(engine)
        _SQLITE_TYPE_MAP = {
            "VARCHAR": "VARCHAR(255)",
            "CHAR": "VARCHAR(255)",
            "TEXT": "TEXT",
            "INTEGER": "INTEGER",
            "BIGINT": "INTEGER",
            "SMALLINT": "INTEGER",
            "BOOLEAN": "BOOLEAN",
            "FLOAT": "FLOAT",
            "NUMERIC": "FLOAT",
            "DATETIME": "DATETIME",
            "DATE": "DATE",
            "JSON": "TEXT",
        }

        def _map_type(col):
            # 优先使用 server_default / 模型声明的类型字符串
            raw = str(col.type)
            base = raw.split("(")[0].upper()
            return _SQLITE_TYPE_MAP.get(base, "VARCHAR(255)")

        def _render_default(col):
            """[修复 2026-09-05] 将模型列默认值渲染为 SQL 字面量，供 ALTER ADD COLUMN 的 DEFAULT 子句使用。"""
            d = col.default
            if d is not None and getattr(d, "arg", None) is not None:
                val = d.arg
                if callable(val):
                    return None
                if isinstance(val, bool):
                    return "1" if val else "0"
                if isinstance(val, (int, float)):
                    return str(val)
                return "'" + str(val).replace("'", "''") + "'"
            sd = col.server_default
            if sd is not None and getattr(sd, "arg", None) is not None:
                return str(sd.arg)
            return None

        for table_name, table in Base.metadata.tables.items():
            if not insp.has_table(table_name):
                continue  # 新表由 create_all 已创建
            existing_cols = {c["name"] for c in insp.get_columns(table_name)}
            for col in table.columns:
                if col.name in existing_cols:
                    continue  # 列已存在则跳过（幂等）
                sql_type = _map_type(col)
                # SQLite 仅支持 ADD COLUMN，且对 NOT NULL 无默认值的列在表非空时会失败。
                # [修复 2026-09-05] 模型列带默认值时一并写入 DEFAULT 子句，
                # 使 NOT NULL 列也能在已有数据的表上成功添加（如 floor_plans.category）。
                not_null = ""
                default_clause = ""
                if not col.nullable and (col.default is not None or col.server_default is not None):
                    not_null = " NOT NULL"
                    dv = _render_default(col)
                    if dv is not None:
                        default_clause = f" DEFAULT {dv}"
                try:
                    with engine.connect() as mig_conn:
                        mig_conn.execute(sa_text(
                            f"ALTER TABLE {table_name} ADD COLUMN {col.name} {sql_type}{not_null}{default_clause}"
                        ))
                        mig_conn.commit()
                    logger.info(f"自动迁移: {table_name} 表已添加 {col.name} 列 ({sql_type}{not_null}{default_clause})")
                except Exception as mig_err:
                    logger.warning(
                        f"自动迁移跳过: {table_name}.{col.name} 添加失败（可能该列需默认值或表非空），"
                        f"请人工处理。错误: {mig_err}",
                        exc_info=True,
                    )
            # [修复 2026-09-05] 遗留列诊断：模型中已删除、但旧库仍存在的列，
            # 若带 NOT NULL 且无默认值，会使该表 INSERT 直接失败（表现为 500）。
            # 此处只告警不做破坏性删除，由人工确认后再 DROP COLUMN。
            model_cols = {c.name for c in table.columns}
            for db_col in insp.get_columns(table_name):
                if db_col["name"] in model_cols:
                    continue
                if db_col.get("nullable") or db_col.get("default") is not None:
                    continue
                # [复核 2026-09-19] 此处**保留 ERROR**，未按「启动期诊断降为 WARN」处理。
                # 理由：该分支的触发条件极为精确（列已从模型删除 + 库中仍为 NOT NULL +
                # 无默认值），一旦命中就意味着该表**当前已无法写入**（表现为接口 500），
                # 属「需立即人工介入」的严重问题；且每次启动最多输出一条，不构成告警噪音。
                # 降级反而会让值班人员忽略它，导致故障持续。
                logger.error(
                    f"自动迁移告警: {table_name}.{db_col['name']} 是模型已删除的遗留列，"
                    f"但库中仍为 NOT NULL 且无默认值，将导致该表 INSERT 失败（500）。"
                    f"请执行 ALTER TABLE {table_name} DROP COLUMN {db_col['name']} 后重启。"
                )
        # [改进] 使用 init_database 替代 set_sqlite_pragma，
        # PRAGMA 通过 connect 事件监听器自动应用到所有连接
        init_database()
        db = SessionLocal()
        try:
            init_default_roles(db)
            init_default_configs(db)
            # [新增 2026-09-10] 确保系统始终存在至少一个超级管理员：
            # 首次部署自动创建 admin（初始口令来自 INIT_ADMIN_PASSWORD 环境变量，
            # 未提供则随机生成并写入 data/initial_admin_password.txt，首登强制改密）；
            # 已存在超级管理员则跳过，不改动任何既有账号。
            init_default_admin(db)
            db.commit()  # 提交角色/权限等初始数据到数据库
            # [新增 2026-11-05] 通知配置固化：把当前默认值写入规则行（仅补缺失）。
            # 之后生效配置以库为准，升级调整默认文案/开关不再影响线上已有事件。
            try:
                from app.services import notification_center
                created_rules = notification_center.materialize_defaults(db)
                db.commit()
                if created_rules:
                    logger.info(
                        "已固化 %d 个通知事件的默认配置（后续升级不再变更）", created_rules,
                    )
            except Exception as notify_err:
                db.rollback()
                logger.warning(f"通知配置固化失败（不影响启动）: {notify_err}", exc_info=True)
            # [新增 2026-10-20] 排队号回填：为历史任务补「YYMM+当月序号」并初始化月度计数器。
            # 幂等：已分配号码的任务不再改动；新库无任务时不产生写入。
            try:
                from app.services.queue_number_service import backfill_queue_numbers
                queue_stat = backfill_queue_numbers(db)
                db.commit()
                if queue_stat.get("assigned"):
                    logger.info(f"排队号回填：{queue_stat}")
            except Exception as queue_err:
                db.rollback()
                logger.warning(f"排队号回填失败（不影响启动）: {queue_err}", exc_info=True)
            # [新增 2026-11-04] 设计文件逐份审核回填：存量设计文件视为「已通过」，
            # 并反查文件库来源任务，避免升级后历史文件从文件管理消失（幂等）。
            try:
                from app.services.design_file_review_migrator import backfill_design_file_reviews
                review_stat = backfill_design_file_reviews(db)
                if any(review_stat.values()):
                    logger.info(f"设计文件审核状态回填：{review_stat}")
            except Exception as review_err:
                db.rollback()
                logger.warning(f"设计文件审核状态回填失败（不影响启动）: {review_err}", exc_info=True)
            # [新增 2026-10-21] 宣传物料封面回填：为历史 PDF / PPTX 物料补生成封面（幂等）。
            # 视频封面由前端截帧，服务端无法补；无封面时前端回退格式图标。
            try:
                from app.services.promo_material_service import backfill_covers
                if backfill_covers(db):
                    logger.info("宣传物料封面回填完成")
            except Exception as cover_err:
                db.rollback()
                logger.warning(f"宣传物料封面回填失败（不影响启动）: {cover_err}", exc_info=True)
            # [新增 2026-10-21] 公告版本号字段下线：删除存量库 announcements.version 列。
            # 该列在建表时为 NOT NULL，仅改模型而不删列会导致发布公告报 NOT NULL。
            # 幂等：列不存在时不产生写入；失败只记日志，不影响启动。
            try:
                from app.services.announcement_migrator import drop_legacy_announcement_version
                if drop_legacy_announcement_version(db):
                    logger.info("公告迁移：已移除 announcements.version 列（版本号字段下线）")
            except Exception as ann_migrate_err:
                db.rollback()
                logger.warning(f"公告版本字段迁移失败（不影响启动）: {ann_migrate_err}", exc_info=True)
            # [新增 2026-09-17] 楼层号格式迁移：楼层号由纯数字改为字母编号
            # （F1 = 三层、B1 = 地下一层），启动时把存量数据就地转换，
            # 并同步标识 / 平面图的楼层展示文本。幂等：无旧格式数据时不产生任何写入。
            try:
                from app.services.floor_number_migrator import migrate_floor_number_format
                migrate_result = migrate_floor_number_format(db)
                if any(migrate_result.get(key) for key in (
                    "floors", "signage_floor", "plan_floor", "plan_floor_code",
                )):
                    logger.info(f"楼层号格式迁移：{migrate_result}")
            except Exception as migrate_err:
                db.rollback()
                logger.warning(f"楼层号格式迁移失败（不影响启动）: {migrate_err}", exc_info=True)
            # [新增 2026-09-17] 存量设计文件纳入文件库：把现有 signages.design_photo 与
            # uploads/signage 下的历史设计文件登记为文件库记录并回填引用。
            # 幂等：已登记的文件不会重复创建；无存量数据时不产生任何写入。
            try:
                from app.services.design_file_migrator import (
                    migrate_design_files, cleanup_orphan_category_refs,
                    migrate_category_foreign_key,
                )
                # [新增 2026-09-17] 先修正 design_files 的外键指向（file_categories →
                # signage_categories）：SQLite 表结构在建表时固化，旧库外键仍指向已废弃的
                # 空表，会导致设置分类时报 IntegrityError。必须早于下面两步（它们都会写 category_id）。
                if migrate_category_foreign_key(db):
                    logger.info("design_files 外键迁移：file_categories → signage_categories")
                file_migrate_result = migrate_design_files(db)
                if any(file_migrate_result.get(key) for key in (
                    "linked_signages", "files_created", "orphans_added",
                )):
                    logger.info(f"存量设计文件迁移：{file_migrate_result}")
                # [新增 2026-09-17] 文件分类统一为「标识分类」后，清理指向旧自建分类的
                # 悬空引用（幂等：无悬空引用时不产生写入）
                cleared = cleanup_orphan_category_refs(db)
                if cleared:
                    logger.info(f"清理悬空文件分类引用：{cleared} 条")
            except Exception as file_migrate_err:
                db.rollback()
                logger.warning(f"存量设计文件迁移失败（不影响启动）: {file_migrate_err}", exc_info=True)
            # [新增 2026-09-17] 补齐缺失的缩略图：维修 / 巡检照片上传接口早期未生成
            # thumb_ 缩略图，而前端统一按 thumb_ 路径请求（先 404 再回退原图）。
            # 幂等：已有缩略图的主图只做一次存在性判断，不重复生成、无写入。
            try:
                from app.services.upload_service import ensure_missing_thumbnails
                thumb_result = ensure_missing_thumbnails()
                if thumb_result.get("generated") or thumb_result.get("failed"):
                    logger.info(f"补齐缺失缩略图：{thumb_result}")
            except Exception as thumb_err:
                logger.warning(f"补齐缩略图失败（不影响启动）: {thumb_err}", exc_info=True)
            # [调整 2026-09-15] 按需求**取消**「旧通知并入站内信」的一次性迁移：
            # 历史 notifications 表数据保持原样（不再写入 messages），启动时也不再执行迁移。
            # （迁移函数仍保留在 services/message_service.migrate_notifications_to_messages，
            #   如后续确需导入历史通知，可在运维时手动调用。）
            # [新增 2026-09-11] 人员信息变更审核：启动时扫描一次超时未审的变更
            # （24h 提醒审核人 / 72h 升级超管；日常由列表接口惰性触发）
            try:
                from app.services.staff_change_service import sweep_overdue
                result = sweep_overdue(db)
                if result.get("reminded") or result.get("escalated"):
                    logger.info(
                        f"变更审核超时扫描：提醒 {result['reminded']} 条，"
                        f"升级 {result['escalated']} 条"
                    )
            except Exception as sweep_err:
                db.rollback()
                logger.warning(f"变更审核超时扫描失败（不影响启动）: {sweep_err}", exc_info=True)
        finally:
            db.close()

        # [移除 2026-11-30] 恢复中断的外网回传导入批次：MFRP 功能已整体下线。

        # 启动定时备份
        start_scheduler()

        # [改进/1.0.9] 启动时清理上次运行残留的临时导出文件
        # 正常情况下 BackgroundTasks 会在响应发送后删除临时文件，
        # 但服务器崩溃/重启时可能导致残留，此处统一清理
        try:
            # [重构 2026-09-21 / Q-2] 原为 `from app.routers.data_io import ...` ——
            # 启动流程（应用层）去导入路由层的函数，属反向依赖。该逻辑已抽到
            # services/temp_export_service.py，依赖方向恢复为 app → service。
            from app.services.temp_export_service import cleanup_stale_temp_files
            cleanup_stale_temp_files()
        except Exception as cleanup_err:
            logger.warning(f"启动时清理残留临时文件失败（非致命）: {cleanup_err}", exc_info=True)

        logger.info("应用启动完成")
    except Exception as e:
        logger.error(f"应用启动失败: {e}", exc_info=True)
        raise


# [改造 2026-09-21 / Q-13] 原为 @app.on_event("shutdown")（已弃用），
# 现由 lifespan 的 finally 分支调用（保证异常退出时也能执行）。
def shutdown():
    from app.services.backup_service import stop_scheduler
    stop_scheduler()
    logger.info("应用已关闭")
