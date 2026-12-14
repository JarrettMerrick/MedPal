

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
  trackUpload: <T>(
    name: string,
    run: (onProgress: (percent: number) => void) => Promise<T>,
  ) => Promise<T>;
}

const UploadProgressContext = createContext<UploadProgressContextValue | null>(null);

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
  const failedCount = entries.filter((item) => item.status === 'error').length;
  const modalTitle = (() => {
    if (hasActive) return '正在上传附件';
    if (failedCount > 0) return `上传结束：${failedCount} 项失败`;
    return '上传完成';
  })();

  const handleClose = () => {
    if (hasActive) return; 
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

export const useUploadProgress = (): UploadProgressContextValue => {
  const ctx = useContext(UploadProgressContext);
  if (ctx) return ctx;
  return {
    trackUpload: async (name, run) => run(() => {
      void name;
    }),
  };
};
