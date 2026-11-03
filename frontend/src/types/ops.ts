// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维类型定义（系统设置 → 自动运维）
 *
 * 四组能力：作业概览与手动执行、执行计划自定义、孤儿图片安全清理、运维台账。
 * 门禁权限为 system.backup（PERM_SYSTEM_BACKUP）。
 */

// ── 执行计划 ────────────────────────────────────────────────────────

export type ScheduleMode = 'daily' | 'weekly' | 'monthly' | 'interval';

/** 执行计划（时间均为北京时间） */
export interface OpsSchedule {
  mode: ScheduleMode;
  enabled: boolean;
  /** HH:mm，daily / weekly / monthly 使用 */
  time?: string;
  /** 1=周一 … 7=周日 */
  weekday?: number;
  /** 每月第几天（1–28） */
  day?: number;
  /** 每 N 小时（interval 使用） */
  hours?: number;
}

/** 单个运维作业（含运行状态与执行计划） */
export interface AutoOpsJob {
  id: string;
  name: string;
  category: string;
  category_label: string;
  description: string;
  /** 当前生效计划 */
  schedule: OpsSchedule;
  schedule_text: string;
  /** 注册表默认计划（用于「恢复默认」与对比） */
  default_schedule: OpsSchedule;
  default_schedule_text: string;
  is_customized: boolean;
  /** false 表示不允许停用（延迟删除机制的执行环节） */
  allow_disable: boolean;
  enabled: boolean;
  manual: boolean;
  confirm: string | null;
  effect: string;
  scheduled: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_success: boolean | null;
  last_message: string;
  last_duration_ms: number | null;
}

export interface AutoOpsOverview {
  jobs: AutoOpsJob[];
  scheduler_running: boolean;
  job_count: number;
  timezone_note: string;
}

export interface OpsHealth {
  db_size_mb: number;
  db_level: 'normal' | 'warning' | 'critical';
  db_level_label: string;
  wal_size_mb: number;
  wal_threshold_mb: number;
  disk_free_gb: number;
  disk_total_gb: number;
  disk_used_pct: number;
  disk_level: 'normal' | 'warning' | 'critical';
  disk_level_label: string;
  backup_count: number;
  backup_retention_days: number;
  last_backup_at: string | null;
  last_backup_file: string | null;
  scheduler_running: boolean;
  job_count: number;
  /** 孤儿清理待办（概览卡片） */
  orphan: { pending_review: number; marked: number; quarantined: number };
}

export interface OpsRunResult {
  job_id: string;
  name: string;
  success: boolean;
  message: string;
  duration_ms: number;
  effect: string;
  operator?: string | null;
}

export interface ScheduleSaveResult {
  job_id: string;
  schedule: OpsSchedule;
  schedule_text: string;
  applied: boolean;
  apply_message: string;
}

/** 执行计划列表项（GET /ops/schedules）：含默认值与「是否已自定义」 */
export interface OpsScheduleJob {
  id: string;
  name: string;
  category: string;
  category_label: string;
  description: string;
  /** false 表示不允许停用（延迟删除机制的执行环节，时间可改） */
  allow_disable: boolean;
  schedule: OpsSchedule;
  schedule_text: string;
  default_schedule: OpsSchedule;
  default_schedule_text: string;
  is_customized: boolean;
}

export interface OpsScheduleOverview {
  jobs: OpsScheduleJob[];
  timezone_note: string;
}

// ── 孤儿文件安全清理 ────────────────────────────────────────────────

export type BatchStatus = 'reviewing' | 'marked' | 'done' | 'partial' | 'cancelled';
export type ItemStatus = 'pending' | 'excluded' | 'marked' | 'quarantined' | 'purged' | 'restored';

export interface OrphanBatch {
  id: number;
  batch_no: string;
  status: BatchStatus;
  status_label: string;
  total_count: number;
  total_bytes: number;
  scanned_at: string | null;
  scanned_by: string | null;
  scan_source: string;
  referenced_count: number;
  skipped_by_age: number;
  suspicious_dirs: { dir: string; orphan: number; total: number }[];
  marked_count: number;
  marked_bytes: number;
  marked_at: string | null;
  marked_by: string | null;
  grace_days: number;
  mark_due_at: string | null;
  executed_at: string | null;
  executed_by: string | null;
  purged_count: number;
  purged_bytes: number;
  blocked_count: number;
  trash_days: number;
  purge_due_at: string | null;
  restored_count: number;
  notice_sent_at: string | null;
  remark: string | null;
  status_counts?: Record<string, number>;
  pending_review?: number;
  groups?: { group_dir: string; count: number; bytes: number }[];
}

export interface OrphanItem {
  id: number;
  rel_path: string;
  /** [新增 2026-10-21] 文件扩展名（.jpg / .pdf / .pptx …） */
  file_ext: string;
  /** 文件类型：image / video / pdf / ppt / other */
  file_type: 'image' | 'video' | 'pdf' | 'ppt' | 'other';
  file_type_label: string;
  /** 预览方式（与 file_type 一致；other 表示仅支持下载） */
  preview_mode: string;
  can_preview: boolean;
  can_download: boolean;
  group_dir: string;
  kind: string;
  kind_label: string;
  size_bytes: number;
  file_mtime: string | null;
  /** 命中目录级异常保护（默认不勾选，需人工确认） */
  suspicious: boolean;
  status: ItemStatus;
  status_label: string;
  remark: string | null;
  operated_by: string | null;
  marked_at: string | null;
  quarantined_at: string | null;
  purged_at: string | null;
  restored_at: string | null;
}

export interface OrphanIgnore {
  id: number;
  rel_path: string;
  reason: string | null;
  created_by: string | null;
  created_at: string | null;
}

export interface OrphanActionResult {
  marked?: number;
  bytes?: number;
  skipped_suspicious?: number;
  excluded?: number;
  ignored?: number;
  unmarked?: number;
  moved?: number;
  blocked?: number;
  failed?: number;
  restored?: number;
  unrecoverable?: number;
  conflicts?: number;
}

// ── 运维台账 ────────────────────────────────────────────────────────

export interface OpsHistoryRow {
  id: number;
  source: 'auto' | 'manual' | 'scan';
  source_label: string;
  action: string;
  job_id: string | null;
  batch_id: number | null;
  operator: string | null;
  success: boolean;
  summary: string;
  detail: Record<string, unknown> | null;
  duration_ms: number | null;
  created_at: string | null;
}

export interface OpsHistoryFilterOptions {
  sources: { value: string; label: string }[];
  jobs: { value: string; label: string }[];
}