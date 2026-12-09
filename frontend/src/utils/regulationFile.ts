// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * [新增 2026-11-05] 制度「以 PDF 为准」的判定口径
 *
 * 规则：制度关联了 PDF 文件时，详情页只展示 PDF（富文本不再展示，也不要求填写）；
 * 未关联 PDF 时才要求并展示富文本。列表、详情、表单三处必须用同一口径，
 * 否则会出现「列表说有 PDF、详情却按富文本渲染」这类不一致。
 */

import type { RegulationFile } from '../types/regulation';

/** 扩展名是否为 PDF（大小写、含点/不含点都兼容） */
export function isPdfExt(ext?: string | null): boolean {
  if (!ext) return false;
  const normalized = ext.startsWith('.') ? ext : `.${ext}`;
  return normalized.toLowerCase() === '.pdf';
}

/** 取制度下第一个可用的 PDF 文件（回收站文件不参与） */
export function pickRegulationPdf(files?: RegulationFile[] | null): RegulationFile | null {
  return (files || []).find((item) => isPdfExt(item.file_ext) && !item.is_deleted) || null;
}
