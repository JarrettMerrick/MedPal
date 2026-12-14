
export interface RegulationCategory {
  id: number;
  name: string;
  code?: string;  
  sort_order: number;
  created_at?: string;
}

export interface RegulationHistory {
  id: number;
  regulation_id: number;
  version?: string;  
  content?: string;  
  edited_by?: string;
  edited_at?: string;
  change_summary?: string;
}

export interface RegulationFile {
  id: number;
  file_id: number;
  note?: string | null;
  name?: string | null;
  file_ext?: string | null;
  file_size?: number | null;
  is_deleted?: boolean | null;
}

export type RegulationReviewStatus = 'pending' | 'approved' | 'rejected';

export interface Regulation {
  id: number;
  name: string;
  category_id?: number;
  category_name?: string;
  version?: string;
  content?: string;
  created_by?: string;
  updated_by?: string;
  created_at?: string;
  updated_at?: string;
  history?: RegulationHistory[];
  files?: RegulationFile[];
  file_ids?: number[];
  creator_id?: string | null;
  source_user_id?: string | null;
  source_name?: string | null;
  review_status?: RegulationReviewStatus | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_comment?: string | null;
}

export interface RegulationSourceOption {
  employee_id: string;
  name: string;
  department?: string;
}

export interface RegulationListResponse {
  items: Regulation[];
  total: number;
}
