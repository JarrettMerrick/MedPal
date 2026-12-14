

export const FLOOR_NUMBER_PATTERN = /^[BF][1-9]\d{0,2}$/;

export const FLOOR_NUMBER_HINT =
  '地上用 F+层数（如 F3＝三层），地下用 B+深度（如 B1＝地下一层）';

export function normalizeFloorNumber(raw?: string | number | null): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return null;

  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    if (n === 0) return null;
    if (Math.abs(n) > 999) return null;
    return `${n < 0 ? 'B' : 'F'}${Math.abs(n)}`;
  }

  const m = /^([BF])0*(\d+)$/.exec(s);
  if (m) {
    const n = Number(m[2]);
    if (n <= 0 || n > 999) return null;
    return `${m[1]}${n}`;
  }
  return null;
}

export function floorSortValue(floorNumber?: string | null): number {
  const m = /^([BF])(\d+)$/.exec((floorNumber || '').trim().toUpperCase());
  if (!m) return 0;
  const n = Number(m[2]);
  return m[1] === 'B' ? -n : n;
}

export function compareFloorNumber(
  a?: string | null,
  b?: string | null,
): number {
  return floorSortValue(a) - floorSortValue(b);
}

export function floorLabel(
  floor?: { floor_number?: string | null; floor_name?: string | null } | null,
): string {
  if (!floor) return '';
  const num = (floor.floor_number || '').trim();
  const name = (floor.floor_name || '').trim();
  if (num && name) return `${num}-${name}`;
  return num || name;
}
