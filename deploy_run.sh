#!/usr/bin/env bash
# 服务器端最简启动脚本（由本地 scp 后执行）
set -euo pipefail

mkdir -p /opt/medpal/data
cd /opt/medpal

if [ ! -f .env ]; then
  SECRET="$(python3 -c 'import secrets;print(secrets.token_urlsafe(64))')"
  cat > .env <<EOF
SECRET_KEY=$SECRET
ENVIRONMENT=production
DEMO_LOGIN_ENABLED=false
SQLITE_WAL_ENABLED=true
BACKUP_ENABLED=true
BACKUP_MAX_COUNT=7
LOG_LEVEL=INFO
TZ=Asia/Shanghai
# 前面是单层宿主机 nginx（443 终止 TLS → 127.0.0.1:15000）：
# 让限流与审计按真实客户端 IP 记录（详见 README「HTTPS 与反向代理」）
TRUSTED_PROXY_COUNT=1
EOF
  chmod 600 .env
  echo "env_created"
else
  echo "env_exists"
fi

docker rm -f medpal >/dev/null 2>&1 || true
# [调整 2026-12-10] 对外入口改为 443：宿主机 nginx 在 443 终止 TLS，
#   反代到 upstream 127.0.0.1:15000。容器只监听本机 15000，既不占 443
#   （否则与 nginx 冲突 bind: address already in use），也不直接暴露公网。
docker run -d --name medpal --restart unless-stopped \
  -p 127.0.0.1:15000:5000 \
  --env-file /opt/medpal/.env \
  -e DATA_ROOT=/app/data \
  -v /opt/medpal/data:/app/data \
  medpal:1.6.2-portal

sleep 15
docker ps --filter name=medpal --format '{{.Names}} {{.Status}} {{.Ports}}'
echo -n "health(direct): "
curl -s --max-time 5 http://127.0.0.1:15000/api/health || true
echo
echo -n "health(via nginx 443): "
curl -sk --max-time 5 https://127.0.0.1/api/health || true
echo
