

export function formatPersonLabel(
  name?: string | null,
  employeeId?: string | null,
  fallback = '-',
): string {
  const trimmedName = (name || '').trim();
  const trimmedId = (employeeId || '').trim();
  if (trimmedName && trimmedId) return `${trimmedName}（${trimmedId}）`;
  return trimmedName || trimmedId || fallback;
}
