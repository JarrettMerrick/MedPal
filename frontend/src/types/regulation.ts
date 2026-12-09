// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

export interface RegulationCategory {
  id: number;
  name: string;
  code?: string;  // [新增] 类别代码（3位大写英文字母），旧数据可能为空
  sort_order: number;
  created_at?: string;
}

export interface RegulationHistory {
  id: number;
  regulation_id: number;
  version?: string;  // [新增] 版本号（如 V01_BSM_260807）
  content?: string;  // [新增] 该版本制度内容快照（列表页可能为空，详情用单独接口获取）
  edited_by?: string;
  edited_at?: string;
  change_summary?: string;
}

/** [新增 2026-11-04] 制度关联的文件库文件（引用式，不复制） */
export interface RegulationFile {
  id: number;
  file_id: number;
  note?: string | null;
  /** 文件库侧信息（文件被删时为 null） */
  name?: string | null;
  file_ext?: string | null;
  file_size?: number | null;
  is_deleted?: boolean | null;
}

/** [新增 2026-11-05] 制度审核状态：新增后待来源人确认，通过后才发布、才可修改 */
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
  /** [新增 2026-11-04] 关联的制度设计文件 */
  files?: RegulationFile[];
  /** [新增 2026-11-04] 提交时传：覆盖式同步关联文件；不传表示不改动 */
  file_ids?: number[];
  /** [新增 2026-11-05] 创建人工号（created_by 存姓名） */
  creator_id?: string | null;
  /** [新增 2026-11-05] 制度来源人（审核责任人），新增/修改必填 */
  source_user_id?: string | null;
  source_name?: string | null;
  review_status?: RegulationReviewStatus | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_comment?: string | null;
}

/** [新增 2026-11-05] 制度来源人下拉选项 */
export interface RegulationSourceOption {
  employee_id: string;
  name: string;
  department?: string;
}

export interface RegulationListResponse {
  items: Regulation[];
  total: number;
}
