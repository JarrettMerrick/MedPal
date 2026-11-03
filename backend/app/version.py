# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""构建版本信息（`GIT-08` 的唯一事实源）。

约定：
  - 包清单 `frontend/package.json` 存**纯 semver**（如 `1.4.3`），必须是合法 semver，
    否则 `npm version` / `npm ci` 会直接报错；
  - 本文件存**完整版本戳** `大版本号:MMDDHHMM`（如 `1.4.3:11031056`），
    供运行时暴露与线上排查使用；
  - 运行时经 `/api/health` 的 `buildStamp` 字段暴露，运维可直接确认
    「这台机器跑的是哪个构建」；
  - 每次改完代码刷新 `_BUILD_TIME` 为当前 `MMDDHHMM`；**大版本号仅在用户明确
    指令时变更**，常规改动不得自行升级；
  - `APP_VERSION` 必须与 `frontend/package.json` 的 `version` 保持一致
    （README 顶部版本号同样对齐这三处）。
"""

# 纯 semver，必须与 frontend/package.json 的 version 一致
APP_VERSION = "1.4.3"

# 构建时间戳 MMDDHHMM（月日时分），每次交付前刷新
_BUILD_TIME = "11031135"

# 完整版本戳：大版本号:MMDDHHMM
BUILD_STAMP = f"{APP_VERSION}:{_BUILD_TIME}"
