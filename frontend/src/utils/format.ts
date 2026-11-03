export function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * [统一 2026-11-03] 错误文案实现已收敛到 `api/client.ts`。
 *
 * 此前本文件另有一份简化实现（`error.response?.data?.detail || fallback`），
 * 与 client.ts 的版本行为不一致：
 *   - 不含 422 数组 detail 的归一化（旧实现会显示 [object Object]）；
 *   - 不含超时/网络/401/403/404 的语义化文案；
 *   - 不含请求号（X-Request-Id），用户报错时无法对齐服务端日志。
 * 同一个错误经不同入口调用会得到不同文案，属于典型的隐性分叉。
 *
 * 这里只做再导出，保留既有 `utils/format` 的 import 路径不变。
 */
export { getErrorMessage } from '../api/client';
