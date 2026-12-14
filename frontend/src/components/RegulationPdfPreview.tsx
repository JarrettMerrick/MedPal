

import React, { useEffect, useState } from 'react';
import { Alert, Modal, Spin } from 'antd';

import { previewRegulationFile } from '../api/regulations';

interface RegulationPdfPreviewProps {
  open: boolean;
  regulationId?: number;
  fileId?: number;
  fileName?: string;
  onClose: () => void;
}

const RegulationPdfPreview: React.FC<RegulationPdfPreviewProps> = ({
  open, regulationId, fileId, fileName, onClose,
}) => {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || !regulationId || !fileId) return undefined;
    let objectUrl: string | null = null;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setUrl(null);
    previewRegulationFile(regulationId, fileId)
      .then((next) => {
        if (cancelled) {
          URL.revokeObjectURL(next);
          return;
        }
        objectUrl = next;
        setUrl(next);
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, regulationId, fileId]);

  return (
    <Modal
      open={open}
      title={fileName ? `在线预览：${fileName}` : '制度文件在线预览'}
      footer={null}
      width={960}
      onCancel={onClose}
      destroyOnHidden
    >
      {loading && (
        <div style={{ textAlign: 'center', padding: 48 }}><Spin size="large" /></div>
      )}
      {!loading && failed && (
        <Alert
          type="warning"
          showIcon
          message="PDF 预览加载失败"
          description="文件可能仍在生成新版本、已移入回收站或当前浏览器不支持内嵌 PDF，请稍后重试或下载后查看。"
        />
      )}
      {!loading && !failed && url && (
        <iframe
          title={fileName || '制度 PDF'}
          src={url}
          style={{ width: '100%', height: '72vh', border: 'none', borderRadius: 6 }}
        />
      )}
    </Modal>
  );
};

export default RegulationPdfPreview;
