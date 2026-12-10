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
EOF
  chmod 600 .env
  echo "env_created"
else
  echo "env_exists"
fi

docker rm -f medpal >/dev/null 2>&1 || true
# [修复 2026-12-10] 宿主端口 443 → 127.0.0.1:15000：
#   443 由 nginx（medpal-capture.conf）监听并反代到 upstream 127.0.0.1:15000，
#   容器若直接占用 443 会与 nginx 冲突（bind: address already in use）。
docker run -d --name medpal --restart unless-stopped \
  -p 127.0.0.1:15000:5000 \
  --env-file /opt/medpal/.env \
  -e DATA_ROOT=/app/data \
  -v /opt/medpal/data:/app/data \
  medpal:1.6.2-portal

sleep 15
docker ps --filter name=medpal --format '{{.Names}} {{.Status}} {{.Ports}}'
echo -n "health: "
curl -s http://127.0.0.1:443/api/health || true
echo
