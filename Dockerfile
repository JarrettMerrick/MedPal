# ============================================================================
# MedPal 医院宣传信息管理系统 —— 单镜像构建（前端构建 + 后端运行）
# ----------------------------------------------------------------------------
# 构建：docker build -t medpal:1.6.2-portal .
# 运行：见 README「Docker 部署」（必须注入 SECRET_KEY，并挂载 /app/data）
#
# 镜像内布局：
#   /app/backend/       后端源码与启动入口 run.py
#   /app/frontend/dist  前端构建产物，由后端同源托管（无需额外部署 Nginx）
#   /app/data           数据根目录（数据库 / 上传 / 备份 / 日志），运行时挂载卷
#
# 说明：前端与后端同处一个镜像，同源提供页面与接口，因此不涉及跨域；
#       容器内固定监听 5000；对外 443 由宿主机 nginx 终止 TLS 后反代到 127.0.0.1:15000
#       （证书与 nginx 配置见 README「🔒 HTTPS 与反向代理（443）」）。
#
# 国内网络环境拉取依赖较慢时，可通过构建参数切换镜像源，例如：
#   docker build \
#     --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
#     --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple \
#     --build-arg APT_MIRROR=mirrors.tuna.tsinghua.edu.cn \
#     -t medpal:1.6.2-portal .
# ============================================================================

# 可覆盖的镜像源（默认官方源，海外构建不受影响）
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG APT_MIRROR=

# ---------- 阶段 1：构建前端静态资源 ----------
FROM node:20-alpine AS frontend-builder
ARG NPM_REGISTRY
WORKDIR /build/frontend

# 先只拷贝依赖清单：源码变更时可复用本层缓存，无需每次构建都重装依赖
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund --registry="${NPM_REGISTRY}"

# 拷贝前端源码并构建（vite 默认输出 dist/）
COPY frontend/ ./
RUN npm run build

# ---------- 阶段 2：后端运行环境 ----------
FROM python:3.11-slim
ARG PIP_INDEX_URL
ARG APT_MIRROR

# 不生成 .pyc；日志实时输出到 stdout，便于 docker logs 观察
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# 可选：替换 Debian 软件源（国内服务器 apt 很慢时用 APT_MIRROR=mirrors.tuna.tsinghua.edu.cn）
RUN if [ -n "$APT_MIRROR" ]; then \
        sed -i "s#deb.debian.org#$APT_MIRROR#g; s#security.debian.org#$APT_MIRROR#g" \
            /etc/apt/sources.list.d/debian.sources 2>/dev/null \
        || sed -i "s#deb.debian.org#$APT_MIRROR#g; s#security.debian.org#$APT_MIRROR#g" \
            /etc/apt/sources.list 2>/dev/null || true; \
    fi

# 中文字体：slim 镜像默认没有任何 CJK 字体，缺失会导致
#   - PPT 首页近似渲染只出背景与图片、标题文字缺失；
#   - 过期物料图片水印退化为英文 EXPIRED。
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk tzdata \
    && rm -rf /var/lib/apt/lists/*

# 容器默认时区：定时任务（备份 / 扫描 / 提醒）与日志按东八区运行
ENV TZ=Asia/Shanghai

# 后端依赖单独成层：仅 requirements.txt 变化时才重新安装
COPY requirements.txt ./
RUN pip install --timeout 120 --retries 5 -i "${PIP_INDEX_URL}" -r requirements.txt

# 后端代码：保持与源码一致的 backend/ 目录结构，config.py 据此推算数据根目录
COPY backend/ ./backend/

# 前端构建产物：由后端在根路径 / 下托管（含 BrowserRouter 子路由回退）
COPY --from=frontend-builder /build/frontend/dist ./frontend/dist

# 数据目录（数据库 / 上传附件 / 备份 / 日志）；
# 运行时必须挂载卷，否则删除容器即丢数据 —— docker-compose 已挂载 ./data → /app/data
RUN mkdir -p /app/data

# [安全修复 2026-11-30] 以非 root 用户运行容器进程。
# 原镜像无 USER 指令，进程以 root 运行：一旦应用层被 RCE，攻击者直接拿到容器内 root，
# 而 /app/data 下就是全院员工个人信息与数据库文件。
# 固定 UID/GID 为 1000，便于挂载目录授权（见下方说明）。
RUN groupadd -g 1000 medpal \
    && useradd -u 1000 -g 1000 -d /app -s /usr/sbin/nologin medpal \
    && chown -R medpal:medpal /app

# ⚠ 升级提示：宿主机的 ./data 目录属主必须是 UID 1000，否则 SQLite 无法写入
#   （表现为启动即报 disk I/O error / permission denied）。首次升级执行一次：
#       sudo chown -R 1000:1000 ./data
USER medpal

EXPOSE 5000

# 健康检查：调用免认证的 /api/health，避免仅凭进程存活造成误判
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5000/api/health', timeout=3)"

# 启动入口：run.py 固定监听 0.0.0.0:5000，生产模式不启用热重载
WORKDIR /app/backend
CMD ["python", "run.py"]
