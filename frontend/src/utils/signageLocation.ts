

export const CAMPUS_LEVEL_LABEL = '院区级';

export function signageLocation(
  campus?: string | null,
  building?: string | null,
  floor?: string | null,
): string {
  const parts = building ? [campus, building, floor] : [campus, CAMPUS_LEVEL_LABEL];
  return parts.filter(Boolean).join(' / ');
}
