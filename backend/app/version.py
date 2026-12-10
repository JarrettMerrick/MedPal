# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""构建版本信息（`GIT-08` 的唯一事实源）。

约定：
  - 包清单 `frontend/package.json` 存**纯 semver**（如 `1.6.0`），必须是合法 semver，
    否则 `npm version` / `npm ci` 会直接报错；
  - 本文件存**完整版本戳** `大版本号:MMDDHHMM`（如 `1.6.0:11301405`），
    供运行时暴露与线上排查使用；
  - 运行时经 `/api/health` 的 `buildStamp` 字段暴露，运维可直接确认
    「这台机器跑的是哪个构建」；
  - 每次改完代码刷新 `_BUILD_TIME` 为当前 `MMDDHHMM`；**大版本号仅在用户明确
    指令时变更**，常规改动不得自行升级；
  - `APP_VERSION` 必须与 `frontend/package.json` 的 `version` 保持一致
    （README 顶部版本号同样对齐这三处）。
"""

# 纯 semver，必须与 frontend/package.json 的 version 一致
# [升级 2026-12-10] 1.6.1 → 1.6.2：文件管理内可直接维护分类（标识设置开关关闭时仍可用）
#                   + 开关未选中态可读性修复 + 表格操作列宽度修正
# [历史] [升级 2026-12-10] 1.6.0 → 1.6.1：安全加固（令牌家族吊销覆盖 access token、
#                   ftoken 消费点统一解析、上传归属按 entity_type 过滤）
#                   + 批量重置僵尸任务判定改为「心跳 + 排队兜底」
# [历史] [升级 2026-11-30] 1.5.0 → 1.6.0：MFRP 外网协作站与标识采集包导入整体下线（功能移除）
#                   + 安全加固（随机超管初始口令、生产关闭接口文档与免密快捷登录、
#                   限流不再采信可伪造的 X-Forwarded-For、上传归属校验 fail-closed）
# [历史] [升级 2026-11-04] 1.4.3 → 1.5.0：协作需求流程重构（逐份审核）+ 制度关联文件 + 文件查看权限细分
APP_VERSION = "1.6.2"

# 构建时间戳 MMDDHHMM（月日时分），每次交付前刷新
# [刷新 2026-12-10 14:53] 修复：功能开关关闭后的残留入口与无效请求——
#   制度牌关闭 → 隐藏「制度审核」Tab、待审角标与菜单入口；站内信关闭 → 隐藏顶栏铃铛；
#   两者均停止轮询已 403 的接口，并在开关数据加载完成后再判定（避免首屏多发一次 403）。
# [历史] [刷新 2026-12-10 14:36] 修复：站点根路径 "/" 补充重定向到 /dashboard，
#   避免已登录（含刷新令牌自动恢复会话）时打开根地址直接落到 404 页。
# [历史] [刷新 2026-12-10 11:45] 1.6.2 发布：文件管理内可直接维护分类（/api/file-categories
#   补充写接口，挂 file 开关，标识平面与标识设置关闭时仍可用）；
#   开关未选中态轨道改为中灰，修复「已关闭」等内嵌白字无法辨认；
#   表格操作列按实测按钮宽度修正，并以全局换行规则兜底避免溢出。
# [历史] [刷新 2026-12-10 10:39] 1.6.1 发布：令牌家族吊销覆盖 access token、三处 ftoken
#   消费点统一走 resolve_user_from_file_token、上传归属按 entity_type 过滤；
#   批量重置僵尸任务判定改为「心跳 + 排队兜底」，长任务不再误判超时；
#   备份恢复审计留痕写入点后移；前端清除 MFRP 下线残留死引用并补齐 message 依赖。
# [历史] [刷新 2026-12-09 15:52] 表单校验错误态样式修复：一个控件只画一圈红框
#   （外层 affix 容器与内层 input 不再各画一圈「双红框」；同时补回被基础规则
#   权重压掉的 Select / DatePicker / InputNumber 错误描边）。
# [历史] [刷新 2026-12-09 10:02] 菜单文案调整：「制度查询」更名为「上墙制度」
#   （菜单入口、页面标题、表单说明、README 菜单结构同步；路由 /regulations、
#   权限点 regulation.view 与功能开关 regulation 均未变动，仅改展示文案）。
# [历史] [刷新 2026-11-30 14:46] 登录体验优化：
#   - index.html 内联启动画面（品牌青蓝底 + 心搏圆环 + ECG 循环光带），
#     覆盖海外服务器跨洋拉取主包期间的白屏；8 秒未就绪自动浮出网络提示；
#   - 登录 / 注册页入场分段上浮（staggered reveal），尊重
#     prefers-reduced-motion；登录按钮等待态显示「正在进入…」。
# [历史] [刷新 2026-11-30 14:32] 令牌安全加固：
#   - 新增 SecurityHeadersMiddleware：CSP（先以 Report-Only 灰度）、nosniff、
#     X-Frame-Options、Referrer-Policy、Permissions-Policy，HTTPS 下追加 HSTS；
#   - refresh token 引入令牌家族（`fam` 声明）+ 重用检测：检测到已轮换令牌在
#     宽限期外被再次使用时吊销整个家族，并写入 token_reuse_detected 审计。
# [历史] [刷新 2026-11-30] 1.6.0 发布：MFRP 外网协作站同步与标识采集包导入整体下线
# （后端路由/服务/模型、前端页面与接口、7 张表、功能开关 mfrp、外网账号映射与
# 外网可见标记入口）；安全加固（随机超管初始口令、生产关闭接口文档与免密快捷登录、
# 限流不再采信可伪造的 X-Forwarded-For、上传归属校验 fail-closed、容器非 root、
# 日志轮转）；新增 404 页面；移除前端接口失败时的模拟数据兜底。
_BUILD_TIME = "12101453"

# 完整版本戳：大版本号:MMDDHHMM
BUILD_STAMP = f"{APP_VERSION}:{_BUILD_TIME}"
