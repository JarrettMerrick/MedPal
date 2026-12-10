// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 全局上传进度弹窗
 *
 * [新增 2026-11-04] 需求：所有附件上传的进度统一以弹窗呈现，不再分散在页面内联卡片上。
 *
 * 设计：
 *   - `trackUpload(name, run)` 包裹一次上传任务，run 收到 onProgress 回调。
 *   - 多个文件同时上传时，弹窗内按条目并列展示，互不覆盖（如验收时多项目批量传图）。
 *   - 全部完成后自动延时关闭；出现失败则保留弹窗并标红，由用户手动关闭。
 *
 * 与逐组件自绘进度的取舍：
 *   上传是"页面级临时状态"，内联卡片会挤占页面布局且在弹窗（Modal）内上传时无处安放；
 *   统一到全局单例弹窗后，任务详情、录入页、退回修改弹窗等入口行为一致。
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Flex, Modal, Progress, Typography } from 'antd';

const { Text } = Typography;

export type UploadStatus = 'uploading' | 'done' | 'error';

export interface UploadEntry {
  id: string;
  name: string;
  percent: number;
  status: UploadStatus;
  error?: string;
}

interface UploadProgressContextValue {
  /** 包裹一次上传任务：自动开弹窗、更新进度、结束收尾 */
  trackUpload: <T>(
    name: string,
    run: (onProgress: (percent: number) => void) => Promise<T>,
  ) => Promise<T>;
}

const UploadProgressContext = createContext<UploadProgressContextValue | null>(null);

/** 全部完成后自动关闭的延时（ms）：留一点时间让用户看到 100% */
const AUTO_CLOSE_DELAY = 900;

export const UploadProgressProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const [open, setOpen] = useState(false);
  const seqRef = useRef(0);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateEntry = useCallback((id: string, patch: Partial<UploadEntry>) => {
    setEntries((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const trackUpload = useCallback(async <T,>(
    name: string,
    run: (onProgress: (percent: number) => void) => Promise<T>,
  ): Promise<T> => {
    seqRef.current += 1;
    const id = `upload-${seqRef.current}`;
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setEntries((prev) => [...prev, { id, name, percent: 0, status: 'uploading' }]);
    setOpen(true);
    try {
      const result = await run((percent) => {
        // 完成前最多显示 99%，避免进度条先满再等待服务端合并
        updateEntry(id, { percent: Math.min(Math.round(percent), 99) });
      });
      updateEntry(id, { percent: 100, status: 'done' });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      updateEntry(id, { status: 'error', error: message });
      throw err;
    }
  }, [updateEntry]);

  // 全部完成（无失败）后自动关闭
  useEffect(() => {
    if (!open || entries.length === 0) return;
    const allDone = entries.every((item) => item.status === 'done');
    if (!allDone) return;
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
      setEntries([]);
    }, AUTO_CLOSE_DELAY);
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, [entries, open]);

  const hasActive = entries.some((item) => item.status === 'uploading');
  // [新增 2026-12-09] 失败项计数：原标题只看「是否仍在上传」，
  // 全部失败时也会显示「上传完成」，用户会误以为上传成功
  const failedCount = entries.filter((item) => item.status === 'error').length;
  const modalTitle = (() => {
    if (hasActive) return '正在上传附件';
    if (failedCount > 0) return `上传结束：${failedCount} 项失败`;
    return '上传完成';
  })();

  const handleClose = () => {
    if (hasActive) return; // 上传中禁止关闭，避免用户误以为已取消
    setOpen(false);
    setEntries([]);
  };

  const value = useMemo(() => ({ trackUpload }), [trackUpload]);

  return (
    <UploadProgressContext.Provider value={value}>
      {children}
      <Modal
        open={open}
        title={modalTitle}
        onCancel={handleClose}
        footer={null}
        closable={!hasActive}
        maskClosable={false}
        keyboard={false}
        width={520}
        destroyOnHidden
      >
        <Flex vertical gap={14} style={{ paddingTop: 8 }}>
          {entries.map((item) => (
            <div key={item.id}>
              <Flex justify="space-between" align="center" gap={8} style={{ marginBottom: 4 }}>
                <Text ellipsis={{ tooltip: item.name }} style={{ flex: 1, minWidth: 0 }}>
                  {item.name}
                </Text>
                <Text
                  type={item.status === 'error' ? 'danger' : 'secondary'}
                  style={{ fontSize: 12, whiteSpace: 'nowrap' }}
                >
                  {item.status === 'error' ? '上传失败' : item.status === 'done' ? '已完成' : `${item.percent}%`}
                </Text>
              </Flex>
              <Progress
                percent={item.percent}
                size="small"
                status={item.status === 'error' ? 'exception' : item.status === 'done' ? 'success' : 'active'}
                style={{ marginBottom: 0 }}
              />
              {item.status === 'error' && item.error && (
                <Text type="danger" style={{ fontSize: 12 }}>{item.error}</Text>
              )}
            </div>
          ))}
          {hasActive && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              已启用分片上传：断网或刷新页面后可从断点继续，无需重新上传。
            </Text>
          )}
        </Flex>
      </Modal>
    </UploadProgressContext.Provider>
  );
};

/** 获取全局上传进度 API（未包裹 Provider 时降级为直接执行） */
export const useUploadProgress = (): UploadProgressContextValue => {
  const ctx = useContext(UploadProgressContext);
  if (ctx) return ctx;
  return {
    trackUpload: async (name, run) => run(() => {
      // 无 Provider 时静默降级：不展示进度，但上传本身照常完成
      void name;
    }),
  };
};
