
import React, { useEffect, useRef, useState } from 'react';
import {
  App, Button, Card, Checkbox, Col, Drawer, Empty, Form, Input, Modal, Pagination, Progress,
  Row, Segmented, Select, Space, Spin, Tag, Timeline, Tooltip, Typography, Upload, theme,
} from 'antd';
import type { UploadFile } from 'antd';
import {
  DeleteOutlined, DownloadOutlined, EditOutlined, EyeInvisibleOutlined, EyeOutlined,
  FileOutlined, FilePdfOutlined, FilePptOutlined, HistoryOutlined, PictureOutlined,
  PlusOutlined, StopOutlined, UndoOutlined, VideoCameraOutlined,
} from '@ant-design/icons';

import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission, PERM_FILE_VIEW, PERM_PROMO_MANAGE } from '../../utils/permissions';
import { useFeatures } from '../../contexts/FeaturesContext';
import { listDesignFiles } from '../../api/designFiles';
import { getErrorMessage } from '../../utils/format';
import { formatDateTime } from '../../utils/time';
import { downloadBlob, formatFileSize } from '../../utils/fileUtils';
import { resumableDownload } from '../../utils/resumableDownload';
import type { DownloadProgress } from '../../utils/resumableDownload';
import { captureVideoFrame } from '../../utils/videoCover';
import { getOriginalUrl } from '../../utils/imageUtils';
import {
  createPromoMaterial, createPromoMaterialFromLibrary, deletePromoMaterial,
  fetchPromoPreviewUrl, fetchPromoThumbnailUrl, getPromoMaterialHistory, listPromoMaterials,
  setPromoMaterialExpired, setPromoMaterialHidden, updatePromoMaterial, uploadPromoCover,
} from '../../api/promoMaterials';
import type {
  PromoCategory, PromoCategoryOption, PromoMaterialHistoryItem, PromoMaterialItem,
} from '../../api/promoMaterials';

const { Text } = Typography;
const { useToken } = theme;

const ACCEPT_EXTENSIONS = [
  '.jpg', '.jpeg', '.png', '.webp', '.mp4', '.mov', '.webm', '.pdf', '.ppt', '.pptx',
  '.doc', '.docx', '.xls', '.xlsx', '.ai', '.psd', '.cdr', '.eps', '.zip',
].join(',');

const PAGE_SIZE = 24;

const FORMAT_TAG_COLORS: Record<string, string> = {
  image: 'cyan',
  video: 'purple',
  pdf: 'red',
  ppt: 'orange',
  word: 'blue',
  excel: 'green',
  ai: 'geekblue',
  psd: 'geekblue',
  cdr: 'geekblue',
  eps: 'geekblue',
  zip: 'default',
};

function categoryIcon(item: PromoMaterialItem): React.ReactNode {
  if (item.preview_type === 'video') return <VideoCameraOutlined />;
  if (item.preview_type === 'pdf') return <FilePdfOutlined />;
  if (item.file_ext === '.ppt' || item.file_ext === '.pptx') return <FilePptOutlined />;
  if (item.has_thumbnail) return <PictureOutlined />;
  return <FileOutlined />;
}

const THUMB_CACHE_LIMIT = 40;
const thumbUrlCache = new Map<number, string>();

function rememberThumbUrl(id: number, url: string) {
  thumbUrlCache.set(id, url);
  while (thumbUrlCache.size > THUMB_CACHE_LIMIT) {
    const oldest = thumbUrlCache.entries().next().value as [number, string] | undefined;
    if (!oldest) break;
    thumbUrlCache.delete(oldest[0]);
    URL.revokeObjectURL(oldest[1]);
  }
}

const PromoThumb: React.FC<{ item: PromoMaterialItem }> = ({ item }) => {
  const { token } = useToken();
  const holderRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [blobUrl, setBlobUrl] = useState(() => thumbUrlCache.get(item.id) || '');
  const [failed, setFailed] = useState(false);
  const [preferBlob, setPreferBlob] = useState(!item.static_thumb_path);

  useEffect(() => {
    if (item.static_thumb_path && !preferBlob) return; 
    const node = holderRef.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [item.static_thumb_path, preferBlob, item.id]);

  useEffect(() => {
    if (!item.has_thumbnail || !preferBlob || blobUrl || failed) return;
    if (!visible && !item.static_thumb_path) return;
    let alive = true;
    fetchPromoThumbnailUrl(item.id)
      .then((next) => {
        if (!alive) {
          URL.revokeObjectURL(next);
          return;
        }
        setBlobUrl(next);
        rememberThumbUrl(item.id, next);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [item.id, item.has_thumbnail, item.is_expired, preferBlob, visible, blobUrl, failed, item.static_thumb_path]);

  const directUrl = item.static_thumb_path ? getOriginalUrl(item.static_thumb_path) : null;
  const src = preferBlob ? blobUrl : directUrl;

  return (
    <div
      ref={holderRef}
      style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      {item.has_thumbnail && src && !failed ? (
        <img
          src={src}
          alt={item.title}
          loading="lazy"
          decoding="async"
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          onError={() => {
            if (!preferBlob && item.static_thumb_path) setPreferBlob(true);
            else setFailed(true);
          }}
        />
      ) : (
        <div style={{ color: token.colorTextTertiary, fontSize: 42 }}>
          {categoryIcon(item)}
        </div>
      )}
    </div>
  );
};

const PREVIEW_CACHE_LIMIT = 6;
const previewUrlCache = new Map<number, string>();

const PromoPreview: React.FC<{ item: PromoMaterialItem | null }> = ({ item }) => {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [preferBlob, setPreferBlob] = useState(false);
  const objectUrlRef = useRef('');

  useEffect(() => {
    if (!item || item.preview_type === 'none') return;

    if (item.static_preview_path && !preferBlob) {
      setUrl(getOriginalUrl(item.static_preview_path) || '');
      setLoading(false);
      setFailed(false);
      return;
    }

    const cached = item.preview_type === 'image' ? previewUrlCache.get(item.id) : undefined;
    if (cached) {
      setUrl(cached);
      setLoading(false);
      setFailed(false);
      return;
    }

    let alive = true;
    setLoading(true);
    setUrl('');
    setFailed(false);
    fetchPromoPreviewUrl(item.id)
      .then((next) => {
        if (!alive) {
          URL.revokeObjectURL(next);
          return;
        }
        setUrl(next);
        if (item.preview_type === 'image') {
          previewUrlCache.set(item.id, next);
          while (previewUrlCache.size > PREVIEW_CACHE_LIMIT) {
            const oldest = previewUrlCache.entries().next().value as [number, string] | undefined;
            if (!oldest) break;
            previewUrlCache.delete(oldest[0]);
            URL.revokeObjectURL(oldest[1]);
          }
        } else {
          objectUrlRef.current = next;
        }
      })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });

    return () => {
      alive = false;
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = '';
      }
    };
  }, [item?.id, preferBlob]);

  if (!item) return null;
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (failed) return <Empty description="预览加载失败，请尝试下载后查看" />;

  if (item.preview_type === 'image') {
    return (
      <img
        src={url}
        alt={item.title}
        decoding="async"
        onError={() => { if (item.static_preview_path && !preferBlob) setPreferBlob(true); }}
        style={{ maxWidth: '100%', display: 'block', margin: '0 auto' }}
      />
    );
  }
  if (item.preview_type === 'video') {
    return (
      <video
        src={url}
        controls
        preload={item.static_preview_path ? 'metadata' : 'auto'}
        style={{ width: '100%', maxHeight: '70vh' }}
        onError={() => { if (item.static_preview_path && !preferBlob) setPreferBlob(true); }}
      />
    );
  }
  if (item.preview_type === 'pdf') {
    return (
      <iframe
        src={url}
        title={item.title}
        style={{ width: '100%', height: '70vh', border: 0 }}
        onError={() => { if (item.static_preview_path && !preferBlob) setPreferBlob(true); }}
      />
    );
  }
  return <Empty description="该类型不支持在线预览，请下载后查看" />;
};

const PromoMaterialList: React.FC = () => {
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { token } = useToken();
  const { isEnabled } = useFeatures();

  const canManage = hasPermission(user, PERM_PROMO_MANAGE);
  const canUseLibrary = isEnabled('file') && hasPermission(user, PERM_FILE_VIEW);

  const [items, setItems] = useState<PromoMaterialItem[]>([]);
  const [categories, setCategories] = useState<PromoCategoryOption[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<string>('all');
  const [keyword, setKeyword] = useState('');
  const [includeExpired, setIncludeExpired] = useState(true);
  const [page, setPage] = useState(1);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [uploadForm] = Form.useForm();
  const [uploadProgress, setUploadProgress] = useState<
    { percent: number; loaded: number; total: number; speed: number } | null
  >(null);
  const uploadStatRef = useRef({
    lastLoaded: 0, lastTime: 0, speed: 0, lastPercent: -1, lastRender: 0,
  });
  const [uploadMode, setUploadMode] = useState<'local' | 'library'>('local');
  const [libraryOptions, setLibraryOptions] = useState<
    Array<{ label: string; value: number; name: string }>
  >([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const librarySearchTimer = useRef<number | null>(null);

  const [editing, setEditing] = useState<PromoMaterialItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [editForm] = Form.useForm();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<PromoMaterialHistoryItem[]>([]);

  const [previewItem, setPreviewItem] = useState<PromoMaterialItem | null>(null);

  const [downloadTarget, setDownloadTarget] = useState<PromoMaterialItem | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const downloadAbortRef = useRef<AbortController | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await listPromoMaterials({
        category: category === 'all' ? undefined : category,
        keyword: keyword || undefined,
        include_expired: includeExpired,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(data.items);
      setTotal(data.total);
      if (data.categories?.length) setCategories(data.categories);
    } catch (error) {
      message.error(getErrorMessage(error, '获取宣传物料失败'));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [category, keyword, includeExpired, page]);

  const loadLibraryFiles = async (searchText?: string) => {
    if (!canUseLibrary) return;
    setLibraryLoading(true);
    try {
      const res = await listDesignFiles({
        keyword: searchText?.trim() || undefined,
        page: 1,
        page_size: 30,
      });
      setLibraryOptions((res.items || []).map((file) => ({
        value: file.id,
        name: file.name || `文件 ${file.id}`,
        label: `${file.name || `文件 ${file.id}`}${file.file_ext || ''}`
          + `${file.is_standard ? '（标准设计文件）' : ''}`,
      })));
    } catch (error) {
      message.error(getErrorMessage(error, '读取文件管理失败'));
    } finally {
      setLibraryLoading(false);
    }
  };

  const openUpload = () => {
    uploadForm.resetFields();
    uploadForm.setFieldsValue({ category: 'photo' });
    setFileList([]);
    setUploadMode('local');
    setUploadProgress(null);
    uploadStatRef.current = {
      lastLoaded: 0, lastTime: 0, speed: 0, lastPercent: -1, lastRender: 0,
    };
    setUploadOpen(true);
    if (canUseLibrary && libraryOptions.length === 0) loadLibraryFiles();
  };

  const handleModeChange = (mode: 'local' | 'library') => {
    setUploadMode(mode);
    uploadForm.setFieldsValue({ library_file_id: undefined });
    setUploadProgress(null);
    if (mode === 'library' && libraryOptions.length === 0) loadLibraryFiles();
  };

  const handleUploadProgress = (loaded: number, total: number) => {
    const now = Date.now();
    const stat = uploadStatRef.current;
    if (!stat.lastTime) {
      stat.lastTime = now;
      stat.lastLoaded = loaded;
      stat.lastRender = now;
    }
    const elapsed = (now - stat.lastTime) / 1000;
    if (elapsed >= 0.3) {
      const delta = loaded - stat.lastLoaded;
      if (delta > 0) stat.speed = delta / elapsed;
      stat.lastLoaded = loaded;
      stat.lastTime = now;
    }
    const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
    if (percent === stat.lastPercent && now - stat.lastRender < 200) return;
    stat.lastPercent = percent;
    stat.lastRender = now;
    setUploadProgress({
      percent,
      loaded,
      total,
      speed: stat.speed,
    });
  };

  const ensureVideoCover = async (item: PromoMaterialItem, file?: File): Promise<boolean> => {
    if (item.file_format !== 'video' || item.has_cover) return false;
    const source: File | string | null = file
      || (item.static_preview_path ? getOriginalUrl(item.static_preview_path) : null);
    if (!source) return false;
    try {
      const blob = await captureVideoFrame({ source });
      await uploadPromoCover(item.id, blob);
      return true;
    } catch {
      return false;
    }
  };

  const handleUpload = async () => {
    try {
      const values = await uploadForm.validateFields();

      if (uploadMode === 'library') {
        setUploading(true);
        const created = await createPromoMaterialFromLibrary({
          file_id: values.library_file_id as number,
          title: values.title,
          category: values.category as PromoCategory,
          description: values.description,
        });
        message.success('已从文件管理添加宣传物料');
        setUploadOpen(false);
        setPage(1);
        load();
        void ensureVideoCover(created).then((ok) => { if (ok) load(); });
        return;
      }

      const file = fileList[0]?.originFileObj as File | undefined;
      if (!file) {
        message.warning('请选择要上传的文件');
        return;
      }
      setUploading(true);
      uploadStatRef.current = {
        lastLoaded: 0, lastTime: 0, speed: 0, lastPercent: -1, lastRender: 0,
      };
      setUploadProgress({ percent: 0, loaded: 0, total: file.size, speed: 0 });
      const created = await createPromoMaterial(
        {
          file,
          title: values.title,
          category: values.category as PromoCategory,
          description: values.description,
        },
        handleUploadProgress,
      );
      setUploadProgress((prev) => (prev ? { ...prev, percent: 100 } : prev));
      message.success('物料已上传');
      setUploadOpen(false);
      setPage(1);
      load();
      void ensureVideoCover(created, file).then((ok) => { if (ok) load(); });
    } catch (error) {
      if (error && typeof error === 'object' && 'errorFields' in error) return; 
      message.error(getErrorMessage(error, '上传失败'));
    } finally {
      setUploading(false);
    }
  };

  const openEdit = (item: PromoMaterialItem) => {
    setEditing(item);
    editForm.setFieldsValue({
      title: item.title, category: item.category, description: item.description || '',
    });
  };

  const openHistory = async (item: PromoMaterialItem) => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      setHistoryItems(await getPromoMaterialHistory(item.id));
    } catch (error) {
      message.error(getErrorMessage(error, '读取修改历史失败'));
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    try {
      const values = await editForm.validateFields();
      setSaving(true);
      await updatePromoMaterial(editing.id, {
        title: values.title,
        category: values.category as PromoCategory,
        description: values.description,
      });
      message.success('物料已更新');
      setEditing(null);
      load();
    } catch (error) {
      if (error && typeof error === 'object' && 'errorFields' in error) return;
      message.error(getErrorMessage(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleExpired = (item: PromoMaterialItem) => {
    const next = !item.is_expired;
    modal.confirm({
      title: next ? '标记为过期物料' : '取消过期标记',
      content: next
        ? '标记后该物料显示「不可使用」，图片将自动添加水印；此后仅品牌部员工与超级管理员可下载（无水印原图）。'
        : '取消后该物料恢复为正常可用状态，图片水印将移除，所有人员均可下载。',
      okText: next ? '标记过期' : '取消过期',
      okButtonProps: next ? { danger: true } : undefined,
      onOk: async () => {
        try {
          await setPromoMaterialExpired(item.id, next);
          message.success(next ? '已标记为过期物料' : '已取消过期标记');
          load();
        } catch (error) {
          message.error(getErrorMessage(error, '操作失败'));
        }
      },
    });
  };

  const handleToggleHidden = (item: PromoMaterialItem) => {
    const next = !item.is_hidden;
    modal.confirm({
      title: next ? '隐藏宣传物料' : '取消隐藏',
      content: next
        ? '隐藏后该物料仅品牌部员工与超级管理员可见，其他人员在列表中看不到，也无法通过链接访问。'
        : '取消隐藏后该物料恢复为全员可见。',
      okText: next ? '隐藏' : '取消隐藏',
      onOk: async () => {
        try {
          await setPromoMaterialHidden(item.id, next);
          message.success(next ? '物料已隐藏' : '已取消隐藏');
          load();
        } catch (error) {
          message.error(getErrorMessage(error, '操作失败'));
        }
      },
    });
  };

  const handleDelete = (item: PromoMaterialItem) => {
    modal.confirm({
      title: '删除宣传物料',
      content: `确定删除「${item.title}」？删除后文件与相关记录一并移除，且不可恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deletePromoMaterial(item.id);
          message.success('物料已删除');
          load();
        } catch (error) {
          message.error(getErrorMessage(error, '删除失败'));
        }
      },
    });
  };

  const handleDownload = async (item: PromoMaterialItem) => {
    if (!item.can_download) {
      message.warning('过期物料仅品牌部员工与超级管理员可下载');
      return;
    }
    if (downloadAbortRef.current) {
      message.info('已有下载任务进行中，请稍候');
      return;
    }
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setDownloadTarget(item);
    setDownloadError('');
    setDownloadProgress({
      received: 0, total: item.file_size || 0, percent: 0, speed: 0, resumedFrom: 0,
    });
    try {
      const { blob, meta } = await resumableDownload({
        url: `/promo-materials/${item.id}/download`,
        metaUrl: `/promo-materials/${item.id}/download-meta`,
        fileKey: `promo-${item.id}`,
        signal: controller.signal,
        onProgress: setDownloadProgress,
      });
      downloadBlob(blob, meta.filename || item.title);
      message.success('下载完成');
      setDownloadTarget(null);
      setDownloadProgress(null);
    } catch (error) {
      if (controller.signal.aborted) {
        message.info('已取消下载；再次点击下载会从中断处继续');
        setDownloadTarget(null);
        setDownloadProgress(null);
      } else {
        setDownloadError(getErrorMessage(error, '下载中断，可点击「继续下载」重试'));
      }
    } finally {
      downloadAbortRef.current = null;
    }
  };

  const renderCard = (item: PromoMaterialItem) => (
    <Card
      key={item.id}
      size="small"
      hoverable
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        opacity: item.is_hidden ? 0.72 : 1,
      }}
      styles={{
        body: {
          padding: token.paddingSM,
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          gap: token.marginXS,
        },
      }}
      cover={(
        <div
          style={{
            height: 132,
            background: token.colorFillTertiary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            position: 'relative',
            padding: token.paddingXXS,
            boxSizing: 'border-box',
            cursor: item.preview_type === 'none' ? 'default' : 'pointer',
          }}
          onClick={() => { if (item.preview_type !== 'none') setPreviewItem(item); }}
        >
          <PromoThumb item={item} />
          {item.is_expired && (
            <Tag
              color="red"
              style={{
                position: 'absolute', top: 6, left: 6, margin: 0,
                fontSize: 11, lineHeight: '16px', paddingInline: 6,
              }}
            >
              过期物料 · 不可使用
            </Tag>
          )}
          { }
          {item.is_hidden && (
            <Tag
              color="gold"
              style={{
                position: 'absolute', top: 6, right: 6, margin: 0,
                fontSize: 11, lineHeight: '16px', paddingInline: 6,
              }}
            >
              已隐藏
            </Tag>
          )}
        </div>
      )}
    >
      { }
      <Text
        strong
        style={{
          fontSize: 14,
          lineHeight: 1.45,
          minHeight: 40,
          display: 'block',
          wordBreak: 'break-word',
        }}
      >
        {item.title}
      </Text>

      { }
      <Space size={4} wrap>
        <Tag
          color="blue"
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px', paddingInline: 6 }}
        >
          {item.category_label}
        </Tag>
        <Tooltip title={`${item.file_format_label || '其他格式'}（上传时自动识别）`}>
          <Tag
            color={FORMAT_TAG_COLORS[item.file_format || 'other'] || 'default'}
            style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px', paddingInline: 6 }}
          >
            {item.file_ext_label || (item.file_ext || '').replace('.', '').toUpperCase() || '文件'}
          </Tag>
        </Tooltip>
      </Space>

      { }
      <div style={{ fontSize: 12, lineHeight: '18px', color: token.colorTextSecondary }}>
        <div>{item.uploader_name || item.uploader_id || '未知'} · {formatFileSize(item.file_size)}</div>
        <div>{formatDateTime(item.created_at)} · 下载 {item.download_count} 次</div>
      </div>

      { }
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
          marginTop: 'auto',
          paddingTop: token.paddingXXS,
          borderTop: `1px solid ${token.colorSplit}`,
        }}
      >
        <Space size={0}>
          <Tooltip title={item.preview_type === 'none' ? '该类型不支持在线预览' : '预览'}>
            <Button
              type="text"
              size="small"
              icon={<EyeOutlined />}
              disabled={item.preview_type === 'none'}
              onClick={() => setPreviewItem(item)}
            />
          </Tooltip>
          <Tooltip title={item.can_download ? '下载' : '过期物料仅品牌部员工与超级管理员可下载'}>
            <Button
              type="text"
              size="small"
              icon={<DownloadOutlined />}
              disabled={!item.can_download}
              onClick={() => handleDownload(item)}
            />
          </Tooltip>
        </Space>
        {canManage && (
          <Space size={0}>
            <Tooltip title="编辑">
              <Button
                type="text"
                size="small"
                icon={<EditOutlined />}
                onClick={() => openEdit(item)}
              />
            </Tooltip>
            <Tooltip title={item.is_expired ? '取消过期标记' : '标记为过期物料'}>
              <Button
                type="text"
                size="small"
                danger={!item.is_expired}
                icon={item.is_expired ? <UndoOutlined /> : <StopOutlined />}
                onClick={() => handleToggleExpired(item)}
              />
            </Tooltip>
            { }
            <Tooltip title={item.is_hidden ? '取消隐藏' : '隐藏（仅品牌部与超管可见）'}>
              <Button
                type="text"
                size="small"
                icon={item.is_hidden ? <EyeOutlined /> : <EyeInvisibleOutlined />}
                onClick={() => handleToggleHidden(item)}
              />
            </Tooltip>
            <Tooltip title="删除">
              <Button
                type="text"
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => handleDelete(item)}
              />
            </Tooltip>
          </Space>
        )}
      </div>
    </Card>
  );

  const categoryOptions = [
    { label: '全部', value: 'all' },
    ...categories.map((c) => ({ label: c.label, value: c.value })),
  ];

  return (
    <PageContainer>
      <PageHeader
        title="宣传物料"
        extra={canManage ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={openUpload}>
            添加物料
          </Button>
        ) : undefined}
      />

      <Card style={{ marginBottom: token.marginLG }} styles={{ body: { padding: token.paddingMD } }}>
        <Space size={token.marginMD} wrap>
          <Segmented
            value={category}
            options={categoryOptions}
            onChange={(value) => { setCategory(String(value)); setPage(1); }}
          />
          <Input.Search
            allowClear
            placeholder="搜索物料名称 / 说明"
            style={{ width: 240 }}
            onSearch={(value) => { setKeyword(value.trim()); setPage(1); }}
          />
          <Checkbox
            checked={includeExpired}
            onChange={(e) => { setIncludeExpired(e.target.checked); setPage(1); }}
          >
            显示过期物料
          </Checkbox>
        </Space>
      </Card>

      { }
      <Spin spinning={loading}>
        {items.length === 0 && !loading ? (
          <Empty
            description={keyword || category !== 'all' ? '没有符合条件的宣传物料' : '暂无宣传物料'}
            style={{ padding: token.paddingXL }}
          />
        ) : (
          <Row gutter={[token.marginSM, token.marginSM]}>
            {items.map((item) => (
              <Col key={item.id} xs={24} sm={12} md={8} xl={6} xxl={4}>
                {renderCard(item)}
              </Col>
            ))}
          </Row>
        )}
        {total > PAGE_SIZE && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: token.marginLG }}>
            <Pagination
              current={page}
              pageSize={PAGE_SIZE}
              total={total}
              showSizeChanger={false}
              onChange={setPage}
            />
          </div>
        )}
      </Spin>

      { }
      <Modal
        title="添加宣传物料"
        open={uploadOpen}
        onOk={handleUpload}
        confirmLoading={uploading}
        onCancel={() => { if (!uploading) setUploadOpen(false); }}
        okText={uploadMode === 'library' ? '添加' : '上传'}
        maskClosable={!uploading}
        closable={!uploading}
        cancelButtonProps={{ disabled: uploading }}
        destroyOnHidden
      >
        <Form form={uploadForm} layout="vertical" preserve={false}>
          { }
          {canUseLibrary && (
            <Form.Item label="添加方式">
              <Segmented
                value={uploadMode}
                options={[
                  { label: '本地上传', value: 'local' },
                  { label: '从文件管理选择', value: 'library' },
                ]}
                onChange={(value) => handleModeChange(value as 'local' | 'library')}
              />
            </Form.Item>
          )}
          <Form.Item
            name="title"
            label="物料名称"
            rules={[{ required: true, message: '请填写物料名称' }]}
          >
            <Input maxLength={200} placeholder="如：医院形象宣传片（2026 版）" />
          </Form.Item>
          <Form.Item
            name="category"
            label="物料分类"
            rules={[{ required: true, message: '请选择物料分类' }]}
          >
            <Select
              placeholder="请选择分类"
              options={categories.map((c) => ({ label: c.label, value: c.value }))}
            />
          </Form.Item>
          <Form.Item name="description" label="物料说明">
            <Input.TextArea rows={2} maxLength={500} placeholder="使用场景、注意事项等（选填）" />
          </Form.Item>
          {uploadMode === 'local' ? (
            <Form.Item label="物料文件" required>
              <Upload.Dragger
                accept={ACCEPT_EXTENSIONS}
                maxCount={1}
                fileList={fileList}
                beforeUpload={() => false}
                onChange={({ fileList: next }) => setFileList(next.slice(-1))}
              >
                <p style={{ fontSize: 28, margin: 0, color: token.colorTextTertiary }}>
                  <PlusOutlined />
                </p>
                <p style={{ margin: '6px 0 0' }}>点击或拖拽文件到此处</p>
                <p style={{ margin: 0, fontSize: 12, color: token.colorTextTertiary }}>
                  支持视频 / 图片 / PDF / PPT / Word / Excel / AI / PSD / CDR / EPS / ZIP
                </p>
              </Upload.Dragger>
            </Form.Item>
          ) : (
            <Form.Item
              name="library_file_id"
              label="选择文件"
              rules={[{ required: true, message: '请选择文件管理中的文件' }]}
              extra="将复制一份到宣传物料，与文件管理中的源文件互不影响"
            >
              <Select
                showSearch
                allowClear
                filterOption={false}
                placeholder="输入文件名搜索"
                loading={libraryLoading}
                options={libraryOptions.map(({ label, value }) => ({ label, value }))}
                notFoundContent={libraryLoading ? <Spin size="small" /> : '未找到匹配文件'}
                onSearch={(text) => {
                  if (librarySearchTimer.current) window.clearTimeout(librarySearchTimer.current);
                  librarySearchTimer.current = window.setTimeout(() => loadLibraryFiles(text), 300);
                }}
                onChange={(value) => {
                  const picked = libraryOptions.find((opt) => opt.value === value);
                  if (picked && !uploadForm.getFieldValue('title')) {
                    uploadForm.setFieldsValue({ title: picked.name });
                  }
                }}
              />
            </Form.Item>
          )}
        </Form>

        { }
        {uploading && uploadProgress && (
          <div style={{ marginTop: token.marginXS }}>
            <Progress
              percent={uploadProgress.percent}
              status={uploadProgress.percent >= 100 ? 'success' : 'active'}
            />
            <Space size={12} wrap>
              <Text type="secondary" style={{ fontSize: 12 }}>
                已上传 {formatFileSize(uploadProgress.loaded)} / {formatFileSize(uploadProgress.total)}
              </Text>
              {uploadProgress.speed > 0 && uploadProgress.percent < 100 && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  速度 {formatFileSize(uploadProgress.speed)}/s
                </Text>
              )}
              {uploadProgress.percent >= 99 && (
                <Text type="secondary" style={{ fontSize: 12 }}>正在保存…</Text>
              )}
            </Space>
          </div>
        )}
      </Modal>

      { }
      <Modal
        title="编辑宣传物料"
        open={!!editing}
        onOk={handleSaveEdit}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        okText="保存"
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical" preserve={false}>
          <Form.Item
            name="title"
            label="物料名称"
            rules={[{ required: true, message: '请填写物料名称' }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item
            name="category"
            label="物料分类"
            rules={[{ required: true, message: '请选择物料分类' }]}
          >
            <Select options={categories.map((c) => ({ label: c.label, value: c.value }))} />
          </Form.Item>
          <Form.Item name="description" label="物料说明">
            <Input.TextArea rows={3} maxLength={500} />
          </Form.Item>
          {editing && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                文件名：{editing.title}{editing.file_ext || ''}；如需替换文件，请删除后重新上传。
              </Text>
              { }
              <Button
                type="link"
                size="small"
                icon={<HistoryOutlined />}
                onClick={() => openHistory(editing)}
              >
                修改历史
              </Button>
            </div>
          )}
        </Form>
      </Modal>

      { }
      <Drawer
        title={editing ? `修改历史 · ${editing.title}` : '修改历史'}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        width={440}
      >
        {historyLoading ? (
          <div style={{ padding: 24, textAlign: 'center' }}><Spin /></div>
        ) : historyItems.length === 0 ? (
          <Empty description="暂无历史记录" />
        ) : (
          <Timeline
            items={historyItems.map((entry) => ({
              key: entry.id,
              children: (
                <div>
                  <Text>{entry.summary || '（无摘要）'}</Text>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {entry.operator_name || entry.operator} · {formatDateTime(entry.at)}
                    </Text>
                  </div>
                </div>
              ),
            }))}
          />
        )}
      </Drawer>

      { }
      <Modal
        title={previewItem ? `${previewItem.title}${previewItem.is_expired ? '（过期物料 · 不可使用）' : ''}` : ''}
        open={!!previewItem}
        onCancel={() => setPreviewItem(null)}
        footer={previewItem ? (
          <Space>
            {previewItem.is_expired && (
              <Text type="danger" style={{ fontSize: 12 }}>该物料已过期，仅品牌部与管理员可下载</Text>
            )}
            <Button onClick={() => setPreviewItem(null)}>关闭</Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              disabled={!previewItem.can_download}
              onClick={() => handleDownload(previewItem)}
            >
              下载
            </Button>
          </Space>
        ) : null}
        width={860}
        destroyOnHidden
      >
        { }
        {previewItem?.description && (
          <Text
            type="secondary"
            style={{ display: 'block', fontSize: 12, lineHeight: 1.6, marginBottom: token.marginXS }}
          >
            {previewItem.description}
          </Text>
        )}
        <PromoPreview item={previewItem} />
      </Modal>

      { }
      <Modal
        title={downloadTarget ? `正在下载 · ${downloadTarget.title}` : '下载物料'}
        open={!!downloadTarget}
        onCancel={() => {
          downloadAbortRef.current?.abort();
          setDownloadTarget(null);
          setDownloadProgress(null);
          setDownloadError('');
        }}
        maskClosable={false}
        width={480}
        footer={downloadError ? [
          <Button
            key="close"
            onClick={() => {
              setDownloadTarget(null);
              setDownloadProgress(null);
              setDownloadError('');
            }}
          >
            关闭
          </Button>,
          <Button
            key="retry"
            type="primary"
            onClick={() => { if (downloadTarget) handleDownload(downloadTarget); }}
          >
            继续下载
          </Button>,
        ] : [
          <Button key="cancel" danger onClick={() => downloadAbortRef.current?.abort()}>
            取消下载
          </Button>,
        ]}
      >
        <Progress
          percent={downloadProgress?.percent ?? 0}
          status={downloadError ? 'exception' : 'active'}
        />
        <Space size={12} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>
            已下载 {formatFileSize(downloadProgress?.received ?? 0)} / {formatFileSize(downloadProgress?.total ?? 0)}
          </Text>
          {(downloadProgress?.speed ?? 0) > 0 && !downloadError && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              速度 {formatFileSize(downloadProgress?.speed)}/s
            </Text>
          )}
          {(downloadProgress?.resumedFrom ?? 0) > 0 && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              已续传 {formatFileSize(downloadProgress?.resumedFrom)}
            </Text>
          )}
        </Space>
        {downloadError && (
          <Text type="danger" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            {downloadError}（已下载部分已保存在本机，点击「继续下载」从中断处继续）
          </Text>
        )}
      </Modal>
    </PageContainer>
  );
};

export default PromoMaterialList;
