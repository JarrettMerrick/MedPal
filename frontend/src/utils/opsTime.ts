
import { toUtcDate } from './time';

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

export function fmtUtcToBeijingShort(iso?: string | null): string {
  const full = fmtUtcToBeijing(iso);
  return full === '—' ? full : full.slice(0, 16);
}

export function fmtGiven(value?: string | null): string {
  return value ? value.slice(0, 16) : '—';
}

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

export function fmtDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}
