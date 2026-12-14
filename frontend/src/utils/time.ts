

const USER_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

function hasTimezone(s: string): boolean {
  return /([Zz]|[+-]\d{2}:?\d{2})$/.test(s);
}

function normalizeUtc(dateStr: string): string {
  let s = dateStr.trim();
  if (!hasTimezone(s)) s += 'Z';
  if (s.length > 10 && s[10] === ' ') s = `${s.slice(0, 10)}T${s.slice(11)}`;
  s = s.replace(/(\.\d{3})\d+/, '$1');
  return s;
}

export function toUtcDate(dateStr: string | null | undefined): Date | null {
  if (!dateStr) return null;
  const d = new Date(normalizeUtc(dateStr));
  return isNaN(d.getTime()) ? null : d;
}

function formatWithTimezone(date: Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: USER_TIMEZONE, ...options }).format(date);
}

export function formatDateTime(dateStr: string | null | undefined): string {
  const d = toUtcDate(dateStr);
  if (!d) return '-';
  return formatWithTimezone(d, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDateTimeWithSeconds(dateStr: string | null | undefined): string {
  const d = toUtcDate(dateStr);
  if (!d) return '-';
  return formatWithTimezone(d, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatDateTimeStandard(dateStr: string | null | undefined): string {
  const d = toUtcDate(dateStr);
  if (!d) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

export function formatDate(dateStr: string | null | undefined): string {
  const d = toUtcDate(dateStr);
  if (!d) return '-';
  return formatWithTimezone(d, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
}

export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '-';
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : String(value);
}

export function timeAgo(dateStr: string | null | undefined): string {
  const d = toUtcDate(dateStr);
  if (!d) return '';
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}小时前`;
  if (hours < 48) return '昨天';
  return formatDate(dateStr);
}
