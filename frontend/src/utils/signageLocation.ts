// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 标识位置文案（院区 / 楼栋 / 楼层）
 *
 * [新增 2026-10-26] 背景：现场采集已支持「院区级」标识——如院区楼栋导视、总平面图等，
 * 本身不属于任何楼栋，入库后 campus 有值、building/floor 为空。
 * 此前列表/详情直接拼接三者，这类记录只剩一个院区名（甚至空白），
 * 看台账的人会误以为漏填了楼栋，因此统一在此标注「院区级」。
 *
 * 规则：有楼栋 → 院区 / 楼栋 / 楼层；无楼栋 → 院区 / 院区级。
 * 列表、详情、巡检、采集进度等所有展示位置的地方都应走这里，避免口径不一致。
 */

/** 院区级标识的展示名 */
export const CAMPUS_LEVEL_LABEL = '院区级';

/** 位置文案：如「东院区 / 3号楼 / F5」或「东院区 / 院区级」 */
export function signageLocation(
  campus?: string | null,
  building?: string | null,
  floor?: string | null,
): string {
  const parts = building ? [campus, building, floor] : [campus, CAMPUS_LEVEL_LABEL];
  return parts.filter(Boolean).join(' / ');
}
