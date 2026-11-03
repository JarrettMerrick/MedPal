# MedPal 本地 Docker 部署指南

> 适用版本：V1.2.8
> 适用读者：在自己电脑（Windows / macOS / Linux）或内网服务器上首次部署、验证、交付本系统的同事。

---

## 1. 部署架构

MedPal 采用 **单容器**交付：

```
浏览器
  │  http://localhost:443
  ▼
┌─────────────────────────────────────────────┐
│ Docker 容器 medpal                          │
│  ├─ 前端静态资源（React 构建产物，/ 托管）  │
│  ├─ 后端 FastAPI（/api/**，同源，无跨域）    │
│  └─ SQLite 数据库 + 上传文件 + 备份 + 日志   │
│         全部写入 /app/data（挂载自宿主机）   │
└─────────────────────────────────────────────┘
                │
          ./data（宿主机目录，可备份）
```

- 只暴露 **443** 一个端口（宿主机 → 容器 5000），不需要 Nginx、MySQL、Redis；
- 前端与接口同源，无跨域配置；
- 数据与代码完全分离：删除/重建容器不影响 `./data`。

---

## 2. 环境要求

| 项目 | 要求 |
| --- | --- |
| Docker | Docker Engine 20.10+，或 Docker Desktop（含 `docker compose` v2） |
| 内存 | ≥ 1 GB（构建阶段建议 2 GB） |
| 磁盘 | ≥ 3 GB（镜像 + 数据） |
| 网络 | 首次构建需联网拉取基础镜像与 npm / pip 依赖 |

检查环境：

```bash
docker --version
docker compose version
```

> 没有 Docker？请先安装 Docker Desktop（Windows/macOS）或 Docker Engine（Linux）。

---

## 3. 三步启动

在项目根目录（含 `Dockerfile`、`docker-compose.yml` 的目录）执行：

```bash
# ① 生成环境变量文件
#   Windows PowerShell: Copy-Item .env.example .env
cp .env.example .env

# ② 生成随机密钥并填入 .env 的 SECRET_KEY（必填，否则容器拒绝启动）
python -c "import secrets; print(secrets.token_urlsafe(64))"
#   也可用: openssl rand -base64 48

# ③ 构建并启动
docker compose up -d --build
```

首次构建约 3~10 分钟（取决于网络）。启动后：

| 检查项 | 地址 / 命令 |
| --- | --- |
| 页面 | http://localhost:443 |
| 健康检查 | http://localhost:443/api/health（返回 `{"status":"ok",...}`） |
| 启动日志 | `docker compose logs -f --tail=200` |

首次启动会自动建表、初始化角色权限并创建超级管理员，通常 10~30 秒完成。

---

## 4. 首次登录

| 角色 | 工号 | 初始密码 |
| --- | --- | --- |
| 超级管理员 | `admin` | `MedPal@admin` |

- 首次登录会**强制修改密码**；
- 修改后请立即在「系统设置 → 账号设置」确认口令模板、在「角色权限配置」中按需分配权限；
- 全新数据首次登录时不会弹出公告（尚无公告），可在「系统公告 → 发布公告」创建第一条。

---

## 5. 关键配置（`.env`）

| 变量 | 建议值 | 说明 |
| --- | --- | --- |
| `SECRET_KEY` | 随机字符串 | **必填**，JWT 签名密钥；仍是示例值时会拒绝启动 |
| `ENVIRONMENT` | `production` | 生产/交付演示环境使用；本地调试可留 `development` |
| `SQLITE_WAL_ENABLED` | Linux `true`；Windows/macOS 挂载目录 `false` | 共享目录挂载不支持 WAL |
| `BACKUP_ENABLED` | `true` | 每日 00:15 自动备份 |
| `BACKUP_MAX_COUNT` | `7` | 备份保留份数 |
| `LOG_LEVEL` | `INFO` | 排查问题时可临时设 `DEBUG` |

端口：默认 `443:5000`（宿主机 443 → 容器 5000），如被占用改 `docker-compose.yml` 左侧端口即可。

数据卷：`./data:/app/data`。Linux 服务器建议改绝对路径：

```yaml
volumes:
  - /opt/medpal/data:/app/data
```

> ⚠️ `.env` 含密钥，**不要提交到代码库、不要打进镜像**（`.dockerignore` 已排除）。

---

## 6. 数据与备份

`./data` 目录结构：

```
data/
├── medical.db        # SQLite 数据库
├── backups/          # 自动/手动备份（系统内「数据备份」也可操作）
├── uploads/          # 人员照片、工卡、标识图片、设计文件等
├── public/           # 单位 Logo 等公开资源
├── logs/             # 运行日志（按天轮转）
└── temp_exports/     # 临时导出文件（自动清理）
```

手工备份（推荐停容器后复制，或直接复制即可，SQLite WAL 会自愈）：

```bash
docker compose stop
cp -r ./data /path/to/backup/medpal-data-$(date +%Y%m%d)
docker compose start
```

恢复：停容器 → 用备份覆盖 `./data` → 启动容器。

> 系统内「数据备份」支持在线备份/恢复与回滚点，优先使用系统能力。

---

## 7. 升级与回滚

```bash
# 升级（保留 data/ 与 .env）
git pull                    # 或解压新版本源码覆盖
docker compose up -d --build
```

- 启动时自动补齐表结构与缺失权限点，无需手动迁移；
- 回滚：切回旧版本代码重新构建即可；
- 如果数据库已被新版本升级，回滚前建议先用旧版本能识别的备份恢复数据。

---

## 8. 离线部署（镜像包）

仓库根目录附带 `medpal-1.2.8.tar`（`docker save` 导出的完整镜像），适用于无源码 / 无外网的目标机器：

```bash
docker load -i medpal-1.2.8.tar

docker run -d --name medpal --restart unless-stopped -p 443:5000 \
  -e SECRET_KEY="<随机密钥>" \
  -e ENVIRONMENT=production \
  -e DATA_ROOT=/app/data \
  -v /opt/medpal/data:/app/data \
  medpal:1.2.8
```

> 离线包不包含源码与 `.env`；数据卷必须挂载，否则删容器即丢数据。

---

## 9. 常用运维命令

| 操作 | 命令 |
| --- | --- |
| 查看日志 | `docker compose logs -f --tail=200` |
| 查看状态 | `docker compose ps`（`healthy` 为正常） |
| 重启 | `docker compose restart` |
| 停止并删除容器（数据保留） | `docker compose down` |
| 进入容器 | `docker compose exec medpal bash` |
| 查看数据占用 | `docker compose exec medpal du -sh /app/data/*` |
| 彻底重置（清空所有业务数据） | `docker compose down && rm -rf ./data/* && docker compose up -d` |

---

## 10. 故障排查

| 现象 | 排查与处理 |
| --- | --- |
| 容器启动后立即退出 | 多为 `SECRET_KEY` 未设置/仍为示例值：`docker compose logs --tail=100` 查看 |
| 页面 502 / 无法访问 | `docker compose ps` 看容器是否 Up；直接访问 `/api/health` 判断服务是否起来 |
| 端口被占用 | 改 `docker-compose.yml` 左侧端口，或停止占用 443 的进程 |
| Windows/macOS 报 `disk I/O error` | `.env` 设 `SQLITE_WAL_ENABLED=false`，`docker compose up -d` 重建容器 |
| 构建卡在 npm / pip | 按 `Dockerfile` 注释切换国内镜像源后重试 |
| 数据"消失" | 检查是否换了工作目录（`./data` 是相对路径），或误删挂载目录 |
| 登录后又跳回登录页 | 检查浏览器是否禁用 Cookie（刷新令牌使用 HttpOnly Cookie） |
| 菜单看不到 | 先看「功能开关」，再看「角色权限配置」 |

---

## 11. 服务器 部署（443 端口）

前提：服务器 已安装 Docker 与 compose 插件（`docker --version`、`docker compose version`）。

```bash
# ① 安全组放行：服务器 控制台 → 实例 → 安全组 → 入方向 → 添加
#    端口范围 443/443，授权对象 0.0.0.0/0（或公司出口 IP），协议 TCP

# ② 获取代码（二选一）
git clone https://github.com/JarrettMerrick/MedPal.git /opt/medpal
# 或本地 rsync/scp 上传项目目录（不要带 data/ 与 .env）

# ③ 配置环境变量
cd /opt/medpal
cp .env.example .env
python3 -c "import secrets; print(secrets.token_urlsafe(64))"   # 写入 SECRET_KEY
# 建议：ENVIRONMENT=production、DEMO_LOGIN_ENABLED=false、SQLITE_WAL_ENABLED=true

# ④ 构建并启动（首次 3~10 分钟）
docker compose up -d --build
docker compose ps
docker compose logs -f --tail=100

# ⑤ 本机验证
curl http://127.0.0.1:443/api/health
# 浏览器访问 http://<服务器 公网 IP>:443

# ⑥ 升级
git pull && docker compose up -d --build
```

补充说明：

1. **端口**：容器内固定 5000，宿主机映射 443（`docker-compose.yml` 的 `"443:5000"`）；未放行安全组时页面打不开但 `curl 127.0.0.1:443` 正常。
2. **数据**：`./data` 内含 SQLite、上传附件、备份与日志，重建容器不丢；建议改为绝对路径（如 `/opt/medpal/data:/app/data`）并纳入云盘快照。
3. **时区**：compose 已设 `TZ=Asia/Shanghai`，备份/扫描等定时任务按北京时间执行。
4. **构建加速**：若拉取基础镜像或 pip/npm 依赖缓慢，可配置 Docker 镜像加速器，并按 `Dockerfile` 注释切换 pip、npm 国内源。
5. **公网暴露**：443 直连 HTTP 无加密，正式对外建议加 Nginx/Caddy + HTTPS 并透传客户端 IP（见下一节）；使用域名还需完成备案。

---

## 12. 对外提供服务时的建议

1. **反向代理 + HTTPS**：Nginx / Caddy 终止 TLS，代理到 `127.0.0.1:5000`；
2. **必须透传客户端 IP**：

   ```nginx
   proxy_set_header X-Real-IP $remote_addr;
   proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   proxy_set_header Host $host;
   ```

   缺失时登录限流会把所有请求算作代理 IP，可能误伤全体用户，审计日志也无法溯源；
3. 定期备份 `./data`（或依赖系统每日备份）；
4. 交付/换机前清空业务数据：见下方「交付前清空数据」。

---

## 13. 交付前清空数据（可选）

如需把代码交给同事、从全新环境开始：

```bash
docker compose down
rm -rf ./data/*          # Windows: 删除 data 目录下所有内容（保留 data 文件夹）
docker compose up -d
```

或本地源码运行前直接删除项目根 `data/` 下的 `medical.db`、`uploads/`、`backups/`、`logs/`、`temp_exports/`、`public/` 内容；应用下次启动会自动建表并初始化 `admin` 账号。

> 注意：`data/` 清空后**不可恢复**，操作前请确认已完成备份。
