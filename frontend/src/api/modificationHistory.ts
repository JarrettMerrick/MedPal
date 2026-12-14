
import client from './client';

export interface ModificationFieldDiff {
  label: string;
  before: string;
  after: string;
}

export interface ModificationHistoryItem {
  id: number;
  modified_at: string | null;
  modified_by: string | null;
  modified_by_name: string | null;
  fields: ModificationFieldDiff[];
  notes: string[];
  summary: string;
}

export interface ModificationHistoryResult {
  items: ModificationHistoryItem[];
  total: number;
  limit: number;
}

export const MODIFICATION_HISTORY_LIMIT = 3;

export async function getModificationHistory(
  entityType: 'staff' | 'department',
  entityId: string | number,
  limit: number = MODIFICATION_HISTORY_LIMIT,
): Promise<ModificationHistoryResult> {
  const res = await client.get(`/audit/history/${entityType}/${entityId}`, {
    params: { limit },
  });
  return res.data;
}
