import React, { useRef, useState, useMemo, useEffect, useCallback } from 'react';
import { downloadBlob } from '../utils/fileUtils';
import { Modal, Button, Progress, Alert, Typography, Image, Space, Tag, Popconfirm, theme } from 'antd';
import { InboxOutlined, DownloadOutlined, EyeOutlined, SwapOutlined, DeleteOutlined } from '@ant-design/icons';
import { uploadApi } from '../api/client';
import { getThumbnailUrl, getOriginalUrl, getOriginalPreferredCandidates } from '../utils/imageUtils';
import SafeImage from './SafeImage';
import { setFileToken } from '../utils/tokenStore';
import PhotoCropper from './PhotoCropper';

const { Text } = Typography;
const { useToken } = theme;


const CHUNK_SIZE = 2 * 1024 * 1024;
const MAX_RETRIES = 3;
const LS_KEY_PREFIX = 'chunk_upload_';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RECORDS = 100;


function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function getErrMsg(e: { code?: string; message?: string; response?: { status?: number; data?: { detail?: unknown } } }): string {
  const msg = e.response?.data?.detail;
  if (msg) {
    if (Array.isArray(msg)) return msg.map((m) => (m as { msg?: string }).msg || JSON.stringify(m)).join('; ');
    return String(msg);
  }
  if (e.code === 'ECONNABORTED') return '连接超时，请检查网络';
  if (!e.response) return '网络连接失败，请检查服务器状态';
  if (e.response.status === 413) return '文件过大，服务器拒绝';
  if (e.response.status === 500) return '服务器内部错误';
  return e.message || '上传失败';
}


function cleanupStaleUploadRecords(): void {
  const records: { key: string; timestamp: number }[] = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(LS_KEY_PREFIX)) {
      try {
        const data = JSON.parse(localStorage.getItem(key) || '');
        records.push({ key, timestamp: data.timestamp || 0 });
      } catch {
        localStorage.removeItem(key);
      }
    }
  }

  records.sort((a, b) => a.timestamp - b.timestamp);
  const now = Date.now();

  records.forEach((record, index) => {
    const isStale = now - record.timestamp > MAX_AGE_MS;
    const isOverflow = index < records.length - MAX_RECORDS;
    if (isStale || isOverflow) {
      localStorage.removeItem(record.key);
    }
  });
}

if (typeof window !== 'undefined') {
  cleanupStaleUploadRecords();
}


interface UploadProgressModalProps {
  file: File;
  originalFile?: File | null;
  entityType: 'doctor' | 'nurse' | 'technician' | 'admin' | 'specialty' | 'equipment';
  entityId: string;
  photoType: 'front' | 'side' | 'card' | 'image';
  onCancel: () => void;
  onComplete: (filePath: string) => void;
}

const UploadProgressModal: React.FC<UploadProgressModalProps> = ({
  file, originalFile, entityType, entityId, photoType, onCancel, onComplete,
}) => {
  const [progress, setProgress] = useState(0);
  const [uploaded, setUploaded] = useState(0);
  const [speed, setSpeed] = useState('--');
  const [status, setStatus] = useState<'uploading' | 'success' | 'error'>('uploading');
  const [errorMsg, setErrorMsg] = useState('');
  const [phase, setPhase] = useState<'preparing' | 'uploading' | 'merging'>('preparing');
  const cancelRef = useRef(false);
  const uploadIdRef = useRef<string | null>(null);
  const lastLoaded = useRef(0);
  const lastTime = useRef(Date.now());
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const generationRef = useRef(0);

  const totalSize = useMemo(() => formatSize(file.size), [file.size]);
  const useChunked = file.size > CHUNK_SIZE;
  const totalChunks = useChunked ? Math.ceil(file.size / CHUNK_SIZE) : 1;

  const calcSpeed = (loaded: number) => {
    const now = Date.now();
    const elapsed = (now - lastTime.current) / 1000;
    if (elapsed > 0.3) {
      const bytesPerSec = (loaded - lastLoaded.current) / elapsed;
      setSpeed(bytesPerSec > 1024 * 1024
        ? (bytesPerSec / 1024 / 1024).toFixed(1) + ' MB/s'
        : (bytesPerSec / 1024).toFixed(1) + ' KB/s');
      lastLoaded.current = loaded;
      lastTime.current = now;
    }
  };

  const initUpload = async () => {
    const formData = new FormData();
    formData.append('entity_type', entityType);
    formData.append('entity_id', entityId);
    formData.append('photo_type', photoType);
    formData.append('file_name', file.name);
    formData.append('file_size', String(file.size));
    const initResp = await uploadApi.post('/upload/init', formData);
    return initResp.data.upload_id;
  };


  const startUpload = useCallback(async (gen?: number) => {
    cancelRef.current = false;
    const isStale = () => gen !== undefined && gen !== generationRef.current;

    if (!useChunked) {
      setPhase('uploading');
      const formData = new FormData();
      formData.append('file', file);
      if (originalFile) formData.append('original', originalFile);

      if (entityType === 'specialty' || entityType === 'equipment') {
        try {
          const initFormData = new FormData();
          initFormData.append('entity_type', entityType);
          initFormData.append('entity_id', entityId);
          initFormData.append('photo_type', photoType);
          initFormData.append('file_name', file.name);
          initFormData.append('file_size', String(file.size));
          const initResp = await uploadApi.post('/upload/init', initFormData);
          const uploadId: string = initResp.data.upload_id;
          const chunkTotal: number = initResp.data.total_chunks;
          const cs: number = initResp.data.chunk_size;

          for (let i = 0; i < chunkTotal; i++) {
            const start = i * cs;
            const end = Math.min(start + cs, file.size);
            const chunk = file.slice(start, end);
            const cf = new FormData();
            cf.append('file', chunk, `chunk_${i}`);
            await uploadApi.post(`/upload/${uploadId}/chunk/${i}`, cf);
          }
          const completeResp = await uploadApi.post(`/upload/${uploadId}/complete`);
          const data = completeResp.data;
          const fp = data.image_url || data.file_path;
          setProgress(100);
          setUploaded(file.size);
          setStatus('success');
          setTimeout(() => onCompleteRef.current(fp), 800);
        } catch (err: unknown) {
          const e = err as { code?: string; message?: string; response?: { status?: number; data?: { detail?: unknown } } };
          if (e.code === 'ERR_CANCELED' || e.code === 'ERR_ABORTED') return;
          setStatus('error');
          setErrorMsg(getErrMsg(e));
        }
        return;
      }

      const url = photoType === 'card'
        ? `/cards?entity_type=${entityType}&entity_id=${entityId}`
        : `/uploads/photo/${entityType}/${entityId}?photo_type=${photoType}`;

      try {
        const resp = await uploadApi.post(url, formData, {
          onUploadProgress: (e) => {
            if (!e.total) return;
            const pct = Math.round((e.loaded / e.total) * 100);
            setProgress(pct);
            setUploaded(e.loaded);
            calcSpeed(e.loaded);
          },
        });
        const data = resp.data;
        const fp = data.card_photo || data.file_path;
        setProgress(100);
        setUploaded(file.size);
        setStatus('success');
        setTimeout(() => onCompleteRef.current(fp), 800);
      } catch (err: unknown) {
        const e = err as { code?: string; message?: string; response?: { status?: number; data?: { detail?: unknown } } };
        if (e.code === 'ERR_CANCELED' || e.code === 'ERR_ABORTED') return;
        setStatus('error');
        setErrorMsg(getErrMsg(e));
      }
      return;
    }

    try {
      const lsKey = LS_KEY_PREFIX + `${entityType}_${entityId}_${photoType}`;
      const saved = localStorage.getItem(lsKey);
      let uploadId: string;
      let receivedChunks: number[] = [];

      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed.file_name === file.name && parsed.file_size === file.size) {
            uploadId = parsed.upload_id;
            setPhase('preparing');
            const statusResp = await uploadApi.get(`/upload/${uploadId}`);
            receivedChunks = statusResp.data.received_chunks || [];
          } else {
            localStorage.removeItem(lsKey);
            uploadId = await initUpload();
          }
        } catch {
          localStorage.removeItem(lsKey);
          uploadId = await initUpload();
        }
      } else {
        uploadId = await initUpload();
      }

      if (isStale()) return;
      uploadIdRef.current = uploadId;

      localStorage.setItem(lsKey, JSON.stringify({
        upload_id: uploadId, file_name: file.name, file_size: file.size,
        entity_type: entityType, entity_id: entityId, photo_type: photoType, timestamp: Date.now(),
      }));

      const total = totalChunks;
      let completed = receivedChunks.length;
      setPhase('uploading');

      for (let i = 0; i < total; i++) {
        if (cancelRef.current || isStale()) break;
        if (receivedChunks.includes(i)) {
          completed++;
          setProgress(Math.round((completed / total) * 100));
          setUploaded(Math.round((completed / total) * file.size));
          continue;
        }

        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, file.size);
        const chunk = file.slice(start, end);
        let ok = false;

        for (let retry = 0; retry <= MAX_RETRIES; retry++) {
          if (cancelRef.current || isStale()) break;
          try {
            const cf = new FormData();
            cf.append('file', chunk, `chunk_${i}`);
            await uploadApi.post(`/upload/${uploadId}/chunk/${i}`, cf, { timeout: 30000 });
            ok = true;
            completed++;
            const pct = Math.round((completed / total) * 100);
            setProgress(pct);
            setUploaded(Math.round((completed / total) * file.size));
            calcSpeed((completed / total) * file.size);
            break;
          } catch (err: unknown) {
            if (cancelRef.current || isStale()) break;
            if (retry < MAX_RETRIES) {
              await new Promise((r) => setTimeout(r, 1000 * (retry + 1)));
            } else {
              setErrorMsg(`分片 ${i + 1}/${total} 上传失败: ${getErrMsg(err as never)}`);
              setStatus('error');
              return;
            }
          }
        }
        if (!ok && !cancelRef.current && !isStale()) { setStatus('error'); return; }
      }

      if (cancelRef.current || isStale()) return;

      setPhase('merging');
      setProgress(99);
      const completeResp = await uploadApi.post(`/upload/${uploadId}/complete`);
      const data = completeResp.data;
      const fp = data.card_photo || data.file_path;
      if (data.file_token) setFileToken(data.file_token);
      localStorage.removeItem(lsKey);
      setProgress(100);
      setUploaded(file.size);
      setStatus('success');
      setTimeout(() => onCompleteRef.current(fp), 800);
    } catch (err: unknown) {
      setStatus('error');
      setErrorMsg(getErrMsg(err as never));
    }
  }, [file, originalFile, entityType, entityId, photoType, useChunked, totalChunks]);

  useEffect(() => {
    generationRef.current++;
    const myGeneration = generationRef.current;
    startUpload(myGeneration).catch((err) => {
      setStatus('error');
      setErrorMsg(getErrMsg(err as never));
    });
    return () => {
      cancelRef.current = true;
      generationRef.current++;
    };
  }, [startUpload]);

  const handleCancelAction = () => {
    cancelRef.current = true;
    if (uploadIdRef.current) {
      uploadApi.delete(`/upload/${uploadIdRef.current}`).catch(() => {});
      localStorage.removeItem(LS_KEY_PREFIX + `${entityType}_${entityId}_${photoType}`);
    }
    onCancel();
  };

  const handleRetry = () => {
    setStatus('uploading');
    setErrorMsg('');
    cancelRef.current = false;
    startUpload();
  };

  const phaseLabel = phase === 'preparing' ? '准备中...'
    : phase === 'merging' ? '合并文件中...'
    : status === 'error' ? '上传失败'
    : status === 'success' ? '上传完成'
    : `上传分片 ${Math.min(Math.round(progress / 100 * totalChunks) + 1, totalChunks)}/${totalChunks}`;

  return (
    <Modal
      open
      onCancel={status === 'uploading' || status === 'success' ? undefined : handleCancelAction}
      footer={null}
      closable={status !== 'uploading'}
      maskClosable={false}
      centered
      width={400}
      title={
        <span>
          {useChunked ? '分片上传' : '上传照片'}
          {useChunked && <Tag style={{ marginLeft: 8, fontSize: 12 }}>断点续传</Tag>}
        </span>
      }
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
          <Text style={{ fontSize: 13, maxWidth: 240 }} ellipsis={{ tooltip: file.name }}>
            {file.name}
          </Text>
          <Text type="secondary" style={{ fontSize: 13 }}>
            {formatSize(uploaded)} / {totalSize}
          </Text>
        </div>
        <Progress
          percent={progress}
          status={status === 'error' ? 'exception' : status === 'success' ? 'success' : 'active'}
          strokeColor={status === 'error' ? 'var(--danger)' : 'var(--accent)'}
          showInfo={false}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>{phaseLabel}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>{status === 'uploading' ? speed : ''}</Text>
        </div>
      </div>

      {errorMsg && (
        <Alert
          message="上传失败"
          description={errorMsg}
          type="error"
          showIcon
          style={{ marginBottom: 12, fontSize: 12 }}
        />
      )}

      {useChunked && status === 'uploading' && (
        <Alert
          message="大文件分片上传中，网络中断后可自动续传"
          type="info"
          showIcon
          style={{ marginBottom: 12, fontSize: 12 }}
        />
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        {status === 'success' ? (
          <Button type="primary" onClick={() => onCompleteRef.current('')}>完成</Button>
        ) : status === 'error' ? (
          <>
            <Button onClick={handleCancelAction}>取消</Button>
            <Button type="primary" danger onClick={handleRetry}>重试</Button>
          </>
        ) : (
          <Button onClick={handleCancelAction}>取消</Button>
        )}
      </div>
    </Modal>
  );
};


interface PhotoUploadProps {
  type: 'doctor' | 'nurse' | 'technician' | 'admin';
  employeeId: string;
  photoType: 'front' | 'side' | 'card';
  currentPhoto?: string | null;
  onUploadSuccess: (photoUrl: string) => void;
  onDeleteSuccess?: () => void;
  disabled?: boolean;
  canDelete?: boolean;
  disabledHint?: string;
  label?: string;
  cropAspect?: number;
}

const PhotoUpload: React.FC<PhotoUploadProps> = ({
  type, employeeId, photoType, currentPhoto, onUploadSuccess, onDeleteSuccess,
  disabled = false, canDelete, disabledHint, label, cropAspect,
}) => {
  const canDeletePhoto = canDelete ?? !disabled;
  const { token } = useToken();
  const [preview, setPreview] = useState<string | null>(currentPhoto || null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [cropperFile, setCropperFile] = useState<File | null>(null);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [viewSrc, setViewSrc] = useState('');
  const origCandidatesRef = useRef<string[]>([]);
  const origIndexRef = useRef(0);

  useEffect(() => {
    setPreview(currentPhoto || null);
  }, [currentPhoto]);

  const thumbUrl = getThumbnailUrl(preview);
  const originalUrl = getOriginalUrl(preview);

  useEffect(() => {
    if (showOriginal) {
      origCandidatesRef.current = getOriginalPreferredCandidates(preview);
      origIndexRef.current = 0;
      setViewSrc(origCandidatesRef.current[0] || originalUrl || '');
    }
  }, [showOriginal, preview, originalUrl]);

  const validateFile = (file: File): string | null => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) return '仅支持 JPG/PNG/WebP 格式的图片';
    const maxSize = 20 * 1024 * 1024;
    if (file.size > maxSize) return `文件大小 ${(file.size / 1024 / 1024).toFixed(2)}MB 超过限制，最大允许 20MB`;
    return null;
  };

  const validateResolution = (file: File): Promise<string | null> => {
    return new Promise((resolve) => {
      const img = document.createElement('img');
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const minW = 700, minH = 700;
        if (img.width < minW || img.height < minH) {
          resolve(`分辨率 ${img.width}x${img.height} 不满足要求，最小需要 ${minW}x${minH}`);
        } else resolve(null);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  };

  const handleFileSelected = async (file: File) => {
    if (disabled) return false;
    setError(null);
    const v = validateFile(file);
    if (v) { setError(v); return false; }
    if (photoType !== 'card') {
      const r = await validateResolution(file);
      if (r) { setError(r); return false; }
    }
    if (cropAspect && photoType !== 'card') {
      setCropperFile(file);
      return false;
    }
    setUploadFile(file);
    setShowModal(true);
    return false; 
  };

  const handleCropConfirm = (blob: Blob) => {
    const src = cropperFile;
    if (!src) return;
    const cropped = new File([blob], `cropped_${src.name}`, { type: 'image/jpeg' });
    setOriginalFile(src);
    setCropperFile(null);
    setUploadFile(cropped);
    setShowModal(true);
  };

  const handleCropCancel = () => {
    const src = cropperFile;
    setCropperFile(null);
    setUploadFile(src);
    setShowModal(true);
  };

  const handleModalComplete = (filePath: string) => {
    setShowModal(false);
    setUploadFile(null);
    setOriginalFile(null);
    setPreview(filePath);
    onUploadSuccess(filePath);
  };

  const handleCancel = () => {
    setShowModal(false);
    setUploadFile(null);
    setOriginalFile(null);
  };

  const handleDelete = async () => {
    if (!preview || !onDeleteSuccess) return;
    try {
      if (photoType === 'card') {
        await onDeleteSuccess();
      } else {
        await uploadApi.delete(`/uploads/photo/${type}/${employeeId}/${photoType}`);
        setPreview(null);
        onDeleteSuccess();
      }
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { detail?: string } } };
      setError(axiosErr.response?.data?.detail || '删除失败');
    }
  };

  const downloadPhoto = async () => {
    const url = originalUrl;
    if (!url) return;
    const realExt = preview ? (preview.slice(preview.lastIndexOf('.')) || '.jpg') : '.jpg';
    const baseName = `${type}_${employeeId}_${photoType}`;
    let downloadUrl = url;
    for (const cand of getOriginalPreferredCandidates(preview)) {
      try {
        const probe = await fetch(cand, { method: 'HEAD' });
        if (probe.ok) {
          downloadUrl = cand;
          break;
        }
      } catch {  }
    }
    try {
      const resp = await fetch(downloadUrl);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const mimeExt: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
      const downloadExt = mimeExt[blob.type] || realExt;
      downloadBlob(blob, `${baseName}${downloadExt}`);
    } catch {  }
  };

  const getLabel = (): string => {
    if (label) return label;
    switch (photoType) {
      case 'front': return '正面形象照';
      case 'side': return '侧面形象照';
      case 'card': return '卡片照片';
      default: return '照片';
    }
  };

  return (
    <div>
      <div style={{ border: `1px solid ${token.colorBorder}`, borderRadius: token.borderRadius, padding: token.paddingMD }}>
        { }
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: token.marginMD }}>
          <Text strong style={{ fontSize: token.fontSize }}>{getLabel()}</Text>
          { }
          {thumbUrl && onDeleteSuccess && canDeletePhoto && (
            <Popconfirm
              title={`确认删除${getLabel()}？`}
              description="删除后无法恢复，需要重新上传。"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={handleDelete}
            >
              <Button type="link" danger size="small" icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          )}
        </div>

        { }
        {disabled ? (
          <Alert
            message={disabledHint || '当前无上传权限，仅可查看/下载现有照片'}
            type="warning"
            showIcon
            style={{ marginBottom: token.marginMD, fontSize: token.fontSizeSM }}
          />
        ) : (
          <Alert
            message={`照片不大于20MB${photoType !== 'card' ? '，分辨率不小于700x700' : ''}，支持断点续传`}
            type="info"
            showIcon
            style={{ marginBottom: token.marginMD, fontSize: token.fontSizeSM }}
          />
        )}

        { }
        {thumbUrl ? (
          <div style={{ position: 'relative', marginBottom: token.marginMD }}>
            <SafeImage
              src={preview}
              alt={getLabel()}
              style={{ width: '100%', maxHeight: 500, objectFit: 'contain', borderRadius: token.borderRadius }}
            />
            <div
              style={{
                position: 'absolute',
                bottom: 0, left: 0, right: 0,
                background: 'linear-gradient(to top, rgba(0,0,0,0.6), transparent)',
                borderRadius: `0 0 ${token.borderRadius}px ${token.borderRadius}px`,
                display: 'flex',
                justifyContent: 'center',
                gap: 8,
                padding: '12px 8px 16px',
                opacity: 0,
                transition: 'opacity 0.3s',
              }}
              className="photo-upload-hover-actions"
            >
              { }
              <Button size="small" icon={<DownloadOutlined />} onClick={downloadPhoto} ghost>
                下载
              </Button>
              <Button size="small" icon={<EyeOutlined />} onClick={() => setShowOriginal(true)} ghost>
                查看原图
              </Button>
              { }
              {!disabled && (
                <Button
                  size="small"
                  icon={<SwapOutlined />}
                  ghost
                  onClick={() => {
                    const hiddenInput = document.querySelector<HTMLInputElement>(
                      `#photo-upload-input-${type}-${photoType}`
                    );
                    hiddenInput?.click();
                  }}
                >
                  更换照片
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div
            style={{
              border: `2px dashed ${token.colorBorder}`,
              borderRadius: token.borderRadius,
              padding: '40px 16px',
              textAlign: 'center',
              cursor: disabled ? 'not-allowed' : 'pointer',
              transition: 'border-color 0.3s',
            }}
            className="photo-upload-dragger"
            onClick={() => {
              if (!disabled) {
                const hiddenInput = document.querySelector<HTMLInputElement>(
                  `#photo-upload-input-${type}-${photoType}`
                );
                hiddenInput?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!disabled) e.currentTarget.style.borderColor = 'var(--accent)';
            }}
            onDragLeave={(e) => { e.currentTarget.style.borderColor = 'var(--line-soft)'; }}
            onDrop={(e) => {
              e.preventDefault();
              e.currentTarget.style.borderColor = 'var(--line-soft)';
              if (disabled) return;
              const files = e.dataTransfer.files;
              if (files.length > 0) handleFileSelected(files[0]);
            }}
          >
            <InboxOutlined style={{ fontSize: 36, color: 'var(--text-3)' }} />
            { }
            <p style={{ marginTop: 8, color: 'var(--text-3)' }}>
              {disabled ? '暂无可上传权限' : '点击或拖拽上传照片'}
            </p>
            <p style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
              {disabled ? '如需上传请联系管理员授权' : '支持 JPG/PNG/WebP 格式'}
            </p>
          </div>
        )}

        { }
        {error && (
          <Alert
            message={`${getLabel()}操作失败`}
            description={error}
            type="error"
            showIcon
            closable
            onClose={() => setError(null)}
            style={{ marginTop: 12 }}
          />
        )}

        { }
        <input
          id={`photo-upload-input-${type}-${photoType}`}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFileSelected(file);
            e.target.value = '';
          }}
          style={{ display: 'none' }}
          disabled={disabled}
        />
      </div>

      { }
      {showModal && uploadFile && (
        <UploadProgressModal
          file={uploadFile}
          originalFile={originalFile}
          entityType={type}
          entityId={employeeId}
          photoType={photoType}
          onCancel={handleCancel}
          onComplete={handleModalComplete}
        />
      )}

      { }
      {cropperFile && cropAspect && (
        <PhotoCropper
          file={cropperFile}
          aspect={cropAspect}
          onConfirm={handleCropConfirm}
          onCancel={handleCropCancel}
        />
      )}

      { }
      <Modal
        open={showOriginal && !!originalUrl}
        onCancel={() => setShowOriginal(false)}
        footer={null}
        centered
        width="90vw"
        styles={{ body: { padding: 8, display: 'flex', justifyContent: 'center' } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <Image
            src={viewSrc || ''}
            alt={getLabel()}
            style={{ maxWidth: '100%', maxHeight: '80vh', objectFit: 'contain' }}
            preview={false}
            onError={() => {
              const cands = origCandidatesRef.current;
              const next = origIndexRef.current + 1;
              if (next < cands.length) {
                origIndexRef.current = next;
                setViewSrc(cands[next]);
              } else {
                setViewSrc(originalUrl || '');
              }
            }}
          />
          <Space style={{ marginTop: 12 }}>
            <Button icon={<DownloadOutlined />} onClick={downloadPhoto}>下载原图</Button>
            <Button onClick={() => setShowOriginal(false)}>关闭</Button>
          </Space>
        </div>
      </Modal>

      { }
      <style>{`
        .photo-upload-hover-actions:hover { opacity: 1 !important; }
        .photo-upload-dragger:hover { border-color: var(--accent) !important; }
      `}</style>
    </div>
  );
};

export default PhotoUpload;
