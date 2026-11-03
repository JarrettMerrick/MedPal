// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维的时间展示helper。
 *
 * 后端有两种时间格式，必须区分处理（混用会差 8 小时）：
 * - `last_run_at` / `created_at` / 各类 `*_at`：**UTC 串**（数据库写入统一用 UTC），
 *   经 utils/time 的 `toUtcDate` 归一化后再转北京时间 —— 后端部分字段输出的是
 *   不带时区标记的 ISO 串（如 `2026-10-23T04:00:00`），直接 `new Date()` 会被浏览器
 *   按本地时区解释，导致北京时间多算 8 小时；
 * - `next_run_at` / `last_backup_at`：后端已转好的**北京时间为准的字符串**。
 */
import { toUtcDate } from './time';

/** UTC 串 → 北京时间「YYYY-MM-DD HH:mm:ss」 */
export function fmtUtcToBeijing(iso?: string | null): string {
  const date = toUtcDate(iso);
  if (!date) return '—';
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

/** UTC ISO 串 → 北京时间「YYYY-MM-DD HH:mm」（列表用，省掉秒） */
export function fmtUtcToBeijingShort(iso?: string | null): string {
  const full = fmtUtcToBeijing(iso);
  return full === '—' ? full : full.slice(0, 16);
}

/** 后端已按北京时间格式化好的串 → 截断到分钟 */
export function fmtGiven(value?: string | null): string {
  return value ? value.slice(0, 16) : '—';
}

/** 距今剩余时间的可读描述（用于延迟期/回收站倒计时） */
export function describeRemaining(targetIso?: string | null): string {
  const target = toUtcDate(targetIso);
  if (!target) return '—';
  const ms = target.getTime() - Date.now();
  const abs = Math.abs(ms);
  const days = Math.floor(abs / 86400000);
  const hours = Math.floor((abs % 86400000) / 3600000);
  const text = days > 0 ? `${days} 天 ${hours} 小时` : `${hours} 小时`;
  return ms >= 0 ? `还剩 ${text}` : `已超期 ${text}`;
}

/** 毫秒耗时 → 可读文案 */
export function fmtDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}
