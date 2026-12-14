import React, { useState, useEffect } from 'react';
import { App, Button, Spin, Empty, Tag, Modal, Descriptions, Typography, Divider, List, Tooltip, Upload, Radio, Input, Space } from 'antd';
import type { UploadFile } from 'antd';
import { DownloadOutlined, EyeOutlined, FileOutlined, HistoryOutlined, ClockCircleOutlined, FileSearchOutlined, ToolOutlined, SyncOutlined, CopyOutlined, AlertOutlined, CheckCircleOutlined, PlusOutlined, CameraOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from 'react-router-dom';
import { getSignage, getSignagePhotos, getSignageHistory, getSignageInspections, getSignageRepairs, createSignageInspection, uploadInspectionPhoto } from '../../api/signage';
import type { Signage, SignagePhoto, SignageHistory, SignageInspectionRecord, SignageRepairRecord, InspectionDepartmentWarning } from '../../api/signage';
import { getErrorMessage } from '../../utils/format';
import { hasPermission, PERM_SIGNAGE_EDIT, PERM_SIGNAGE_INSPECTION, PERM_SIGNAGE_REPAIR } from '../../utils/permissions';
import { signageFieldLabel, formatSignageFieldValue } from '../../constants/signageFields';
import { useAuth } from '../../contexts/AuthContext';
import { getOriginalUrl } from '../../utils/imageUtils';
import { formatDateTimeStandard } from '../../utils/time';
import { formatPersonLabel } from '../../utils/person';
import { copyText } from '../../utils/clipboard';
import { QRCodeCanvas } from 'qrcode.react';
import { SIGNAGE_STATUS_MAP, getSignageStatusLabel } from '../../constants/signageStatus';
import { useSignageRepairActions, SignageRepairButton } from '../../components/SignageRepairActions';
import { useSignageRepairBadge } from '../../contexts/SignageRepairBadgeContext';
import { CAMPUS_LEVEL_LABEL } from '../../utils/signageLocation';

const globalStyles = `
  a { color: inherit; text-decoration: none; }
  
  .wrap { max-width: 1160px; margin: 0 auto; padding: 22px 20px 56px; }
  
  .topbar { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; margin-bottom: 22px; }
  .back { display: inline-flex; align-items: center; gap: 7px; font-size: 13.5px; color: var(--text-2); padding: 8px 13px; border: 1px solid var(--line-soft); background: var(--bg-surface); border-radius: 10px; transition: all 0.15s; cursor: pointer; }
  .back:hover { color: var(--accent); border-color: var(--accent); }
  .title-block { flex: 1 1 220px; min-width: 0; }
  .title-block h1 { font-size: 22px; font-weight: 700; letter-spacing: 0.3px; }
  .title-sub { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-top: 7px; font-size: 13px; color: var(--text-2); }
  .tag { display: inline-flex; align-items: center; padding: 2px 10px; background: var(--bg-surface); border: 1px solid var(--line-soft); border-radius: 20px; font-size: 12.5px; font-weight: 500; color: var(--text-1); }
  .status-ok { display: inline-flex; align-items: center; gap: 6px; padding: 3px 11px; background: var(--ok-soft); color: #1F7A4B; border-radius: 20px; font-size: 12.5px; font-weight: 600; }
  .status-ok i { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); display: inline-block; }
  .status-damaged { display: inline-flex; align-items: center; gap: 6px; padding: 3px 11px; background: #FEF9C3; color: #A16207; border-radius: 20px; font-size: 12.5px; font-weight: 600; }
  .status-damaged i { width: 7px; height: 7px; border-radius: 50%; background: #EAB308; display: inline-block; }
  .status-severe { display: inline-flex; align-items: center; gap: 6px; padding: 3px 11px; background: #FEE2E2; color: #DC2626; border-radius: 20px; font-size: 12.5px; font-weight: 600; }
  .status-severe i { width: 7px; height: 7px; border-radius: 50%; background: #DC2626; display: inline-block; }
  .status-repair { display: inline-flex; align-items: center; gap: 6px; padding: 3px 11px; background: #E6F4FF; color: #1677FF; border-radius: 20px; font-size: 12.5px; font-weight: 600; }
  .status-repair i { width: 7px; height: 7px; border-radius: 50%; background: #1677FF; display: inline-block; }
  .status-removed { display: inline-flex; align-items: center; gap: 6px; padding: 3px 11px; background: #F3F4F6; color: #6B7280; border-radius: 20px; font-size: 12.5px; font-weight: 600; }
  .status-removed i { width: 7px; height: 7px; border-radius: 50%; background: #6B7280; display: inline-block; }
  .top-actions { display: flex; align-items: center; gap: 10px; margin-left: auto; }
  .btn-edit { display: inline-flex; align-items: center; gap: 7px; padding: 9px 18px; background: var(--accent); color: #fff; border: none; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; transition: background 0.15s; }
  .btn-edit:hover { background: var(--accent-strong); }
  
  .hero { display: grid; grid-template-columns: minmax(0, 0.92fr) minmax(320px, 1fr); gap: 20px; margin-bottom: 20px; }
  .photo-panel { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .photo-frame { position: relative; border-radius: var(--radius-control); overflow: hidden; background: #0E2436; box-shadow: 0 1px 2px rgba(14, 36, 54, 0.08), 0 10px 30px rgba(14, 36, 54, 0.12); }
  .photo-frame img { display: block; width: 100%; max-height: 500px; object-fit: cover; cursor: zoom-in; }
  .photo-badge { position: absolute; left: 14px; top: 14px; display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; background: rgba(255, 255, 255, 0.95); color: var(--accent-strong); border-radius: 8px; font-size: 12.5px; font-weight: 700; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14); }
  .photo-badge::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px rgba(47, 158, 100, 0.28); }
  .zoom-btn { position: absolute; right: 14px; bottom: 14px; display: inline-flex; align-items: center; gap: 6px; padding: 8px 13px; background: rgba(15, 20, 25, 0.58); color: #fff; border: none; border-radius: 9px; font-size: 12.5px; font-weight: 500; cursor: pointer; transition: background 0.15s; }
  .zoom-btn:hover { background: rgba(15, 20, 25, 0.8); }
  .photo-caption { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; background: var(--bg-surface); border: 1px solid var(--line-soft); border-radius: var(--radius-control); }
  .photo-caption .pin { flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--accent-soft); display: flex; align-items: center; justify-content: center; color: var(--accent); }
  .caption-body { flex: 1; min-width: 0; }
  .caption-title { font-size: 14.5px; font-weight: 600; color: var(--text-1); margin-bottom: 10px; }
  .caption-rows { display: flex; flex-direction: column; gap: 8px; }
  .caption-row { display: flex; flex-wrap: wrap; gap: 10px 24px; }
  .caption-item { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .caption-label { color: var(--text-2); font-size: 12px; white-space: nowrap; }
  .caption-value { color: var(--text-1); font-size: 12.5px; font-weight: 500; white-space: nowrap; }
  .panel-split { display: grid; grid-template-columns: 1fr auto; gap: 12px; align-items: stretch; }
  .qr-card { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 14px; background: var(--bg-surface); border: 1px solid var(--line-soft); border-radius: var(--radius-control); min-width: 152px; }
  .qr-card .qr-title { font-size: 12.5px; font-weight: 700; color: var(--text-2); align-self: flex-start; display: flex; align-items: center; gap: 5px; }
  .qr-card .qr-canvas { border-radius: 6px; }
  .qr-download { display: inline-flex; align-items: center; justify-content: center; gap: 5px; width: 100%; padding: 7px 10px; margin-top: 2px; background: var(--accent); color: #fff; border: none; border-radius: 8px; font-size: 12.5px; font-weight: 600; cursor: pointer; transition: background 0.15s; }
  .qr-download:hover { background: var(--accent-strong); }
  .qr-card .qr-code-text { font-size: 11px; color: var(--text-3); text-align: center; word-break: break-all; line-height: 1.4; }
  
  .info-panel { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .card { background: var(--bg-surface); border: 1px solid var(--line-soft); border-radius: var(--radius-control); padding: 16px 18px; }
  .card-head { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; margin-bottom: 13px; }
  .card-head::before { content: ""; width: 4px; height: 14px; border-radius: 2px; background: var(--accent); }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 10px 14px; font-size: 13.5px; }
  .kv > div { display: contents; }
  .kv dt { color: var(--text-2); white-space: nowrap; }
  .kv dd { color: var(--text-1); font-weight: 500; text-align: right; word-break: break-all; }
  .kv dd.muted { color: var(--text-3); font-weight: 400; }
  
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px; }
  .kv .addr { font-weight: 400; color: var(--text-1); }
  
  .attach-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .attach-item { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--line-soft); border-radius: 11px; background: var(--bg-surface); min-width: 0; }
  .file-badge { flex: none; width: 44px; height: 44px; border-radius: 10px; background: var(--accent-soft); color: var(--accent); display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 800; letter-spacing: 0.5px; }
  .thumb { flex: none; width: 44px; height: 44px; border-radius: 10px; object-fit: cover; background: var(--line-softer); cursor: zoom-in; }
  .attach-info { flex: 1 1 0; min-width: 0; }
  .attach-info strong { display: block; font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .attach-info span { display: block; font-size: 12px; color: var(--text-2); margin-top: 2px; }
  .attach-action { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; color: var(--accent); font-weight: 600; cursor: pointer; padding: 6px 10px; border-radius: 8px; transition: background 0.15s; border: none; background: none; }
  .attach-action:hover { background: var(--accent-soft); }
  
  .foot { margin-top: 24px; text-align: center; font-size: 12px; color: var(--text-3); }
  
  .lightbox { position: fixed; inset: 0; z-index: 3000; display: none; align-items: center; justify-content: center; padding: 24px; }
  .lightbox.open { display: flex; }
  .lightbox-bg { position: absolute; inset: 0; background: rgba(10, 16, 22, 0.82); }
  .lightbox-body { position: relative; max-width: min(92vw, 1000px); max-height: 88vh; text-align: center; }
  .lightbox-body img { max-width: 100%; max-height: 80vh; border-radius: 10px; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5); display: block; margin: 0 auto; }
  .lightbox-cap { color: #D7DFE7; font-size: 13px; margin-top: 12px; }
  .lightbox-close { position: absolute; right: -12px; top: -12px; width: 40px; height: 40px; border-radius: 50%; background: var(--bg-surface); border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3); }
  .lightbox-close svg { width: 18px; height: 18px; stroke: var(--text-1); }
  
  
  @media (max-width: 900px) {
    .hero { grid-template-columns: 1fr; }
    .grid-2 { grid-template-columns: 1fr; }
    .attach-grid { grid-template-columns: 1fr; }
    .panel-split { grid-template-columns: 1fr; }
    .qr-card { min-width: 0; }
  }
  @media (max-width: 480px) {
    .wrap { padding: 16px 14px 40px; }
    .title-block h1 { font-size: 19px; }
    .photo-frame img { max-height: 360px; }
    .topbar { gap: 10px; }
  }
`;

const ghostBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '7px',
  padding: '9px 18px',
  background: 'var(--bg-surface)',
  color: 'var(--text-1)',
  border: '1px solid var(--line-soft)',
  borderRadius: '10px',
  fontSize: '14px',
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'all 0.15s',
};

const DisplayValue: React.FC<{ value?: string | null; muted?: boolean }> = ({ value, muted }) => {
  if (!value) return <span className="muted">未填写</span>;
  return <span className={muted ? 'muted' : ''}>{value}</span>;
};

const Lightbox: React.FC<{
  isOpen: boolean;
  imageUrl: string;
  caption: string;
  onClose: () => void;
}> = ({ isOpen, imageUrl, caption, onClose }) => {
  return (
    <div className={`lightbox ${isOpen ? 'open' : ''}`} role="dialog" aria-modal="true" aria-label="查看大图">
      <div className="lightbox-bg" onClick={onClose} />
      <div className="lightbox-body">
        <button className="lightbox-close" onClick={onClose} type="button" aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" strokeWidth="2.4" strokeLinecap="round">
            <path d="M18 6 6 18M6 6l12 12" stroke="currentColor" />
          </svg>
        </button>
        <img src={imageUrl} alt={caption} onClick={onClose} />
        <div className="lightbox-cap">{caption}</div>
      </div>
    </div>
  );
};

const SignageDetail: React.FC = () => {
  const { message } = App.useApp();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Signage | null>(null);
  const [photos, setPhotos] = useState<SignagePhoto[]>([]);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState('');
  const [lightboxCaption, setLightboxCaption] = useState('');
  const [historyModalVisible, setHistoryModalVisible] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyList, setHistoryList] = useState<SignageHistory[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState<SignageHistory | null>(null);
  const [snapshotDetailVisible, setSnapshotDetailVisible] = useState(false);
  const [inspectionModalVisible, setInspectionModalVisible] = useState(false);
  const [inspectionList, setInspectionList] = useState<SignageInspectionRecord[]>([]);
  const [inspectionTotal, setInspectionTotal] = useState(0);
  const [inspectionLoading, setInspectionLoading] = useState(false);
  const [inspectionDetail, setInspectionDetail] = useState<SignageInspectionRecord | null>(null);
  const [repairModalVisible, setRepairModalVisible] = useState(false);
  const [repairList, setRepairList] = useState<SignageRepairRecord[]>([]);
  const [repairLoading, setRepairLoading] = useState(false);

  const canRepair = hasPermission(user, PERM_SIGNAGE_REPAIR);
  const canInspect = hasPermission(user, PERM_SIGNAGE_INSPECTION);
  const { refresh: refreshRepairBadge } = useSignageRepairBadge();

  const reloadSignage = async () => {
    if (!id) return;
    try {
      const [signage, pics] = await Promise.all([
        getSignage(Number(id)),
        getSignagePhotos(Number(id)),
      ]);
      setData(signage);
      setPhotos(pics);
    } catch {
      message.error('刷新标识信息失败');
    }
  };

  const { openRepair, openComplete, modals: repairModals, submitting: repairSubmitting } = useSignageRepairActions({
    onStarted: () => { void reloadSignage(); refreshRepairBadge(); },
    onCompleted: () => { void reloadSignage(); refreshRepairBadge(); },
  });

  const [anomalyOpen, setAnomalyOpen] = useState(false);
  const [anomalyLevel, setAnomalyLevel] = useState<'damaged' | 'severely_damaged'>('damaged');
  const [anomalyNotes, setAnomalyNotes] = useState('');
  const [anomalyFiles, setAnomalyFiles] = useState<UploadFile[]>([]);
  const [anomalySubmitting, setAnomalySubmitting] = useState(false);

  const handleSubmitAnomaly = async () => {
    if (!data) return;
    setAnomalySubmitting(true);
    try {
      let photo: string | undefined;
      const picked = anomalyFiles[0];
      const raw = picked
        ? ((picked as unknown as { originFileObj?: File }).originFileObj ?? (picked as unknown as File))
        : undefined;
      if (raw) {
        const uploaded = await uploadInspectionPhoto(data.code, raw);
        photo = uploaded.file_path;
      }
      const res = await createSignageInspection({
        code: data.code,
        result: anomalyLevel,
        notes: anomalyNotes.trim() || undefined,
        photo,
      });
      if ((res as InspectionDepartmentWarning).warning) {
        message.warning((res as InspectionDepartmentWarning).message);
        return;
      }
      message.success('异常已提交，标识状态已更新');
      setAnomalyOpen(false);
      setAnomalyFiles([]);
      setAnomalyNotes('');
      setAnomalyLevel('damaged');
      await reloadSignage();
      refreshRepairBadge();
    } catch (err) {
      message.error(getErrorMessage(err, '提交异常失败'));
    } finally {
      setAnomalySubmitting(false);
    }
  };

  const handleCompleteRepair = async () => {
    if (!data) return;
    try {
      const repairs = await getSignageRepairs(data.id);
      const active = repairs.find((item) => !item.completed_at);
      if (!active) {
        message.warning('未找到进行中的维修单，请到「标识维修」页处理');
        return;
      }
      openComplete({ repair_id: active.id, signage_id: data.id, name: data.name, code: data.code });
    } catch (err) {
      message.error(getErrorMessage(err, '获取维修记录失败'));
    }
  };

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    Promise.all([
      getSignage(Number(id)),
      getSignagePhotos(Number(id)),
    ])
      .then(([signage, pics]) => {
        setData(signage);
        setPhotos(pics);
      })
      .catch(() => message.error('获取标识信息失败'))
      .finally(() => setLoading(false));
  }, [id, message]);

  const fetchHistory = async () => {
    if (!id) return;
    setHistoryLoading(true);
    try {
      const result = await getSignageHistory(Number(id), { page: 1, page_size: 50 });
      setHistoryList(result.items);
    } catch {
      message.error('获取历史版本失败');
    } finally {
      setHistoryLoading(false);
    }
  };

  const openHistoryModal = () => {
    setHistoryModalVisible(true);
    fetchHistory();
  };

  const fetchInspections = async () => {
    if (!data?.code) return;
    setInspectionLoading(true);
    try {
      const r = await getSignageInspections({ code: data.code, page: 1, page_size: 100 });
      setInspectionList(r.items);
      setInspectionTotal(r.total);
    } catch {
      message.error('获取巡检历史失败');
    } finally {
      setInspectionLoading(false);
    }
  };

  const openInspectionModal = () => {
    setInspectionModalVisible(true);
    fetchInspections();
  };

  const fetchRepairs = async () => {
    if (!id) return;
    setRepairLoading(true);
    try {
      const list = await getSignageRepairs(Number(id));
      setRepairList(list);
    } catch {
      message.error('获取维修记录失败');
    } finally {
      setRepairLoading(false);
    }
  };

  const openRepairModal = () => {
    setRepairModalVisible(true);
    fetchRepairs();
  };

  const handleCopyCode = async () => {
    const code = data?.code;
    if (!code) return;
    const ok = await copyText(code);
    if (ok) message.success(`已复制编码：${code}`);
    else message.error('复制失败，请手动选中复制');
  };

  const viewSnapshotDetail = (snapshot: SignageHistory) => {
    setSelectedSnapshot(snapshot);
    setSnapshotDetailVisible(true);
  };

  const openLightbox = (imageUrl: string, caption: string) => {
    setLightboxImage(imageUrl);
    setLightboxCaption(caption);
    setLightboxOpen(true);
  };

  const closeLightbox = () => {
    setLightboxOpen(false);
  };

  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: '80px 0' }}>
        <Spin size="large" />
      </div>
    );
  }

  if (!data) return <Empty description="标识不存在" />;

  const statusInfo =
    SIGNAGE_STATUS_MAP[data.status] ||
    { value: data.status, label: data.status, tagColor: 'default', color: '#6B7280', className: 'status-removed' };

  const mainPhotoUrl = data.installation_photo
    ? getOriginalUrl(data.installation_photo)
    : photos.length > 0 && photos[0].photo_url
      ? getOriginalUrl(photos[0].photo_url)
      : null;

  const qrContent = data.code || `标识ID：${data.id}`;

  const handleDownloadQr = () => {
    const qrCanvas = document.getElementById('signage-qr-canvas') as HTMLCanvasElement | null;
    if (!qrCanvas) {
      message.error('二维码尚未生成');
      return;
    }
    const sd = data;
    const codeText = `编号：${sd.code || '—'}`;
    const locText = `位置：${sd.location_desc || '未填写安装位置'}`;
    const padding = 24;
    const titleH = 36;
    const textLineH = 22;
    const lineGap = 10;
    const wrap = (text: string, maxChars: number): string[] => {
      const lines: string[] = [];
      let line = '';
      for (const ch of text) {
        line += ch;
        if (line.length >= maxChars) {
          lines.push(line);
          line = '';
        }
      }
      if (line) lines.push(line);
      return lines;
    };
    const locLines = wrap(locText, 18);
    const textHeight = textLineH * (1 + locLines.length) + lineGap;
    const totalW = qrCanvas.width + padding * 2;
    const totalH = padding + titleH + qrCanvas.height + textHeight + padding;

    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    if (!ctx) {
      message.error('当前浏览器不支持生成图片');
      return;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, totalW, totalH);
    ctx.fillStyle = '#1F2933';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('标识二维码', totalW / 2, padding + 20);
    ctx.drawImage(qrCanvas, padding, padding + titleH);
    ctx.font = '15px sans-serif';
    let y = padding + titleH + qrCanvas.height + lineGap + textLineH;
    ctx.fillText(codeText, totalW / 2, y);
    ctx.fillStyle = '#5B6B7B';
    locLines.forEach((ln) => {
      y += textLineH;
      ctx.fillText(ln, totalW / 2, y);
    });
    const link = document.createElement('a');
    link.download = `标识二维码_${sd.code || sd.id}.png`;
    link.href = out.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const attachments: { name: string; url: string; type: string; isImage: boolean }[] = [];
  if (data.design_photo) {
    const url = getOriginalUrl(data.design_photo) || data.design_photo;
    const fileName = data.design_file_name
      || data.design_photo.split('/').pop()
      || '设计文件';
    attachments.push({ name: fileName, url, type: '设计文件', isImage: false });
  }
  if (data.installation_photo) {
    const url = getOriginalUrl(data.installation_photo) || data.installation_photo;
    const fileName = data.installation_photo.split('/').pop() || '现场照片';
    attachments.push({ name: fileName, url, type: '现场照片', isImage: true });
  }
  photos.forEach((p) => {
    if (p.photo_url) {
      const url = getOriginalUrl(p.photo_url) || p.photo_url;
      const fileName = p.photo_url.split('/').pop() || '附件';
      const label = p.photo_type === 'installation' ? '现场照片'
        : p.photo_type === 'design' ? '设计文件'
        : p.caption || '附件';
      attachments.push({ name: fileName, url, type: label, isImage: true });
    }
  });

  return (
    <>
      { }
      <style dangerouslySetInnerHTML={{ __html: globalStyles }} />
      
      { }
      <div>
        <div className="wrap">
          { }
          <header className="topbar">
            <a className="back" onClick={() => navigate('/signages')} aria-label="返回列表">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
              返回列表
            </a>
            <div className="title-block">
              <h1>标识详情</h1>
              <div className="title-sub">
                <span className="tag">{data.category}</span>
                <span className={statusInfo.className}>
                  <i style={{ background: statusInfo.color }}></i>
                  {statusInfo.label}
                </span>
                { }
                {canInspect && data.status === 'normal' && (
                  <Button
                    size="small"
                    icon={<AlertOutlined />}
                    onClick={() => setAnomalyOpen(true)}
                  >
                    标识异常提交
                  </Button>
                )}
                {canRepair && (data.status === 'damaged' || data.status === 'severely_damaged') && (
                  <SignageRepairButton
                    disabled={repairSubmitting}
                    onClick={() => openRepair({
                      signage_id: data.id,
                      name: data.name,
                      code: data.code,
                    })}
                  />
                )}
                {canRepair && data.status === 'repair_in_progress' && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<CheckCircleOutlined />}
                    loading={repairSubmitting}
                    onClick={handleCompleteRepair}
                  >
                    维修已完成
                  </Button>
                )}
                {data.code && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                    标识编码 {data.code}
                    <Tooltip title="复制编码">
                      <Button
                        type="text"
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={handleCopyCode}
                        aria-label={`复制编码 ${data.code}`}
                        style={{ height: 22, padding: '0 4px' }}
                      />
                    </Tooltip>
                  </span>
                )}
              </div>
            </div>
            <div className="top-actions">
              { }
              {hasPermission(user, PERM_SIGNAGE_REPAIR) && (
                <button className="btn-history" type="button" onClick={openRepairModal} style={ghostBtnStyle}>
                  <ToolOutlined />
                  维修记录
                </button>
              )}
              { }
              {hasPermission(user, PERM_SIGNAGE_INSPECTION) && (
                <button className="btn-history" type="button" onClick={openInspectionModal} style={ghostBtnStyle}>
                  <FileSearchOutlined />
                  巡检历史
                </button>
              )}
              { }
              {hasPermission(user, PERM_SIGNAGE_EDIT) && (
                <button className="btn-history" type="button" onClick={openHistoryModal} style={ghostBtnStyle}>
                  <HistoryOutlined />
                  查看历史版本
                </button>
              )}
              { }
              {hasPermission(user, PERM_SIGNAGE_EDIT) && (
                <button
                  className="btn-edit"
                  type="button"
                  onClick={() => navigate(`/signages/version-update/${id}`)}
                >
                  <SyncOutlined />
                  版本更新
                </button>
              )}
              {hasPermission(user, PERM_SIGNAGE_EDIT) && (
                <button className="btn-edit" type="button" onClick={() => navigate(`/signages/edit/${id}`)}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                  编辑
                </button>
              )}
            </div>
          </header>

          { }
          <section className="hero">
            <div className="photo-panel">
              <figure className="photo-frame">
                {mainPhotoUrl ? (
                  <>
                    <img
                      src={mainPhotoUrl}
                      alt={`${data.name || '标识'}现场安装图`}
                      onClick={() => openLightbox(mainPhotoUrl, `${data.name || '标识'}现场安装图`)}
                    />
                    <span className="photo-badge">现场安装</span>
                    <button
                      className="zoom-btn"
                      type="button"
                      onClick={() => openLightbox(mainPhotoUrl, `${data.name || '标识'}现场安装图`)}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="11" cy="11" r="8" />
                        <path d="m21 21-4.35-4.35M11 8v6M8 11h6" />
                      </svg>
                      点击查看大图
                    </button>
                  </>
                ) : (
                  <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: '60px 0' }}>
                    <FileOutlined style={{ fontSize: 48, display: 'block', marginBottom: 8, color: 'var(--text-placeholder)' }} />
                    <span>暂无照片</span>
                  </div>
                )}
              </figure>
              { }
              <div className="panel-split">
                { }
                <div className="photo-caption">
                  <span className="pin">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z" />
                      <circle cx="12" cy="10" r="3" />
                    </svg>
                  </span>
                  <div className="caption-body">
                    <div className="caption-title">{data.location_desc || '未填写安装位置'}</div>
                    <div className="caption-rows">
                      <div className="caption-row">
                        <div className="caption-item"><span className="caption-label">院区</span><span className="caption-value">{data.campus || '-'}</span></div>
                        { }
                        <div className="caption-item"><span className="caption-label">楼栋</span><span className="caption-value">{data.building || CAMPUS_LEVEL_LABEL}</span></div>
                        <div className="caption-item"><span className="caption-label">楼层</span><span className="caption-value">{data.floor || '-'}</span></div>
                        { }
                        <div className="caption-item"><span className="caption-label">区域</span><span className="caption-value">{data.area || '-'}</span></div>
                      </div>
                      <div className="caption-row">
                        <div className="caption-item"><span className="caption-label">尺寸规格</span><span className="caption-value">{data.size_spec || '-'}</span></div>
                        <div className="caption-item"><span className="caption-label">安装时间</span><span className="caption-value">{data.install_date || '-'}</span></div>
                        <div className="caption-item"><span className="caption-label">标识有效期</span><span className="caption-value">{data.validity_type === 'temporary' ? `至 ${data.validity_until || '未填写'}` : '长期有效'}</span></div>
                        <div className="caption-item"><span className="caption-label">最近一次巡检</span><span className="caption-value">{data.last_inspection_date || '-'}</span></div>
                      </div>
                    </div>
                  </div>
                </div>
                { }
                <div className="qr-card">
                  <div className="qr-title">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <path d="M14 14h3v3M21 14v7h-7v-3" />
                    </svg>
                    标识二维码
                  </div>
                  <QRCodeCanvas
                    id="signage-qr-canvas"
                    value={qrContent}
                    size={120}
                    level="M"
                    marginSize={1}
                    className="qr-canvas"
                  />
                  <div className="qr-code-text">编号：{data.code || '—'}</div>
                  <button className="qr-download" type="button" onClick={handleDownloadQr}>
                    <DownloadOutlined />
                    下载二维码
                  </button>
                </div>
              </div>
            </div>

            <aside className="info-panel">
              <div className="card">
                <div className="card-head">标识信息</div>
                <dl className="kv">
                  <div><dt>标识名称</dt><dd><DisplayValue value={data.name} /></dd></div>
                  <div><dt>分类</dt><dd><DisplayValue value={data.category} /></dd></div>
                  <div><dt>类别</dt><dd><DisplayValue value={data.category_type} /></dd></div>
                  <div><dt>材质</dt><dd><DisplayValue value={data.material} /></dd></div>
                  <div><dt>规格尺寸</dt><dd><DisplayValue value={data.size_spec} /></dd></div>
                  <div><dt>工艺</dt><dd><DisplayValue value={data.craft} /></dd></div>
                  <div><dt>所属区域</dt><dd><DisplayValue value={data.zone_type} /></dd></div>
                  <div><dt>OA单号</dt><dd><DisplayValue value={data.oa_number} muted /></dd></div>
                </dl>
              </div>
              <div className="card">
                <div className="card-head">显示文本</div>
                <dl className="kv">
                  <div><dt>中文文本</dt><dd><DisplayValue value={data.display_text_cn} /></dd></div>
                  <div><dt>英文文本</dt><dd><DisplayValue value={data.display_text_en} /></dd></div>
                </dl>
              </div>
            </aside>
          </section>

          { }
          <section className="grid-2">
            <div className="card">
              <div className="card-head">位置信息</div>
              <dl className="kv">
                <div><dt>所属区域</dt><dd><DisplayValue value={data.zone_type} /></dd></div>
                <div><dt>院区</dt><dd><DisplayValue value={data.campus} /></dd></div>
                { }
                <div>
                  <dt>楼栋</dt>
                  <dd>
                    {data.building
                      ? <span className="muted">{data.building}</span>
                      : <Tag color="blue" style={{ marginInlineEnd: 0 }}>{CAMPUS_LEVEL_LABEL}（不属于楼栋）</Tag>}
                  </dd>
                </div>
                <div>
                  <dt>楼层</dt>
                  <dd>{data.building ? <DisplayValue value={data.floor} muted /> : <span className="muted">不适用</span>}</dd>
                </div>
                { }
                <div><dt>区域</dt><dd><DisplayValue value={data.area} muted /></dd></div>
                <div><dt>安装位置描述</dt><dd className="addr"><DisplayValue value={data.location_desc} /></dd></div>
              </dl>
            </div>
            <div className="card">
              <div className="card-head">安装信息</div>
              <dl className="kv">
                <div><dt>安装日期</dt><dd><DisplayValue value={data.install_date} /></dd></div>
                <div><dt>质保到期日</dt><dd><DisplayValue value={data.warranty_expire} /></dd></div>
                <div><dt>制作厂商</dt><dd><DisplayValue value={data.manufacturer} /></dd></div>
                <div><dt>厂商联系方式</dt><dd><DisplayValue value={data.vendor_contact} /></dd></div>
              </dl>
            </div>
          </section>

          { }
          {attachments.length > 0 && (
            <section className="card">
              <div className="card-head">附件资料</div>
              <div className="attach-grid">
                {attachments.map((att, idx) => (
                  <div className="attach-item" key={idx}>
                    {att.isImage ? (
                      <img
                        className="thumb"
                        src={att.url}
                        alt={att.name}
                        onClick={() => openLightbox(att.url, att.name)}
                      />
                    ) : (
                      <span className="file-badge">
                        {(att.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4)}
                      </span>
                    )}
                    <div className="attach-info">
                      <strong>{att.name}</strong>
                      <span>{att.type}</span>
                    </div>
                    <button
                      className="attach-action"
                      onClick={() => att.isImage ? openLightbox(att.url, att.name) : window.open(att.url, '_blank')}
                    >
                      {att.isImage ? (
                        <>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                            <circle cx="12" cy="12" r="3" />
                          </svg>
                          查看
                        </>
                      ) : (
                        <>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <path d="m7 10 5 5 5-5M12 15V3" />
                          </svg>
                          下载
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <footer className="foot">数据由医院标识标牌管理系统提供</footer>
        </div>
      </div>

      { }
      <Lightbox
        isOpen={lightboxOpen}
        imageUrl={lightboxImage}
        caption={lightboxCaption}
        onClose={closeLightbox}
      />

      { }
      <Modal
        title="历史版本快照查看"
        open={historyModalVisible}
        onCancel={() => setHistoryModalVisible(false)}
        footer={null}
        width={800}
        styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      >
        <div style={{ marginBottom: 16, color: 'var(--text-2)', fontSize: 13 }}>
          查看标识的历史变更版本，每个版本包含当时的完整信息快照
        </div>
        <List
          loading={historyLoading}
          dataSource={historyList}
          locale={{ emptyText: '暂无历史记录' }}
          renderItem={(item) => (
            <List.Item
              style={{ 
                padding: '12px 16px', 
                border: '1px solid var(--line-soft)', 
                borderRadius: 8, 
                marginBottom: 8,
                cursor: 'pointer',
                transition: 'all 0.15s'
              }}
              onClick={() => viewSnapshotDetail(item)}
              actions={[
                <Button 
                  key="view" 
                  type="link" 
                  icon={<EyeOutlined />}
                  style={{ color: 'var(--accent)' }}
                >
                  查看详情
                </Button>
              ]}
            >
              <List.Item.Meta
                avatar={
                  <div style={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    background: item.snapshot ? 'var(--accent-soft)' : '#F3F4F6',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: item.snapshot ? 'var(--accent)' : 'var(--text-3)'
                  }}>
                    <ClockCircleOutlined />
                  </div>
                }
                title={
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 600 }}>
                      { }
                      {item.field_name ? `变更: ${signageFieldLabel(item.field_name)}` : '创建标识'}
                    </span>
                    {item.oa_number && (
                      <Tag color="blue" style={{ margin: 0 }}>
                        OA: {item.oa_number}
                      </Tag>
                    )}
                  </div>
                }
                description={
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    { }
                    <div>变更时间: {formatDateTimeStandard(item.changed_at)}</div>
                    <div>操作人: {item.changed_by || '未知'}</div>
                    {item.old_value && (
                      <div style={{ marginTop: 4 }}>
                        { }
                        <span style={{ color: 'var(--danger)' }}>旧值: {formatSignageFieldValue(item.field_name, item.old_value)}</span>
                        {' → '}
                        <span style={{ color: 'var(--ok)' }}>新值: {formatSignageFieldValue(item.field_name, item.new_value)}</span>
                      </div>
                    )}
                  </div>
                }
              />
            </List.Item>
          )}
        />
      </Modal>

      { }
      <Modal
        title="版本快照详情"
        open={snapshotDetailVisible}
        onCancel={() => setSnapshotDetailVisible(false)}
        footer={[
          <Button key="close" onClick={() => setSnapshotDetailVisible(false)}>
            关闭
          </Button>
        ]}
        width={900}
        styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      >
        {selectedSnapshot && (
          <div>
            <div style={{ marginBottom: 16, padding: 12, background: 'var(--line-softer)', borderRadius: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                <div>
                  <strong>变更信息</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                    时间: {formatDateTimeStandard(selectedSnapshot.changed_at)}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>操作人</div>
                  <div style={{ fontWeight: 500 }}>{selectedSnapshot.changed_by || '未知'}</div>
                </div>
              </div>
              {selectedSnapshot.field_name && (
                <div style={{ fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)' }}>变更字段: </span>
                  { }
                  <Tag>{signageFieldLabel(selectedSnapshot.field_name)}</Tag>
                  {selectedSnapshot.old_value && (
                    <>
                      <span style={{ color: 'var(--danger)', marginLeft: 8 }}>旧值: {formatSignageFieldValue(selectedSnapshot.field_name, selectedSnapshot.old_value)}</span>
                      <span style={{ margin: '0 4px' }}>→</span>
                      <span style={{ color: 'var(--ok)' }}>新值: {formatSignageFieldValue(selectedSnapshot.field_name, selectedSnapshot.new_value)}</span>
                    </>
                  )}
                </div>
              )}
            </div>

            {selectedSnapshot.snapshot ? (
              <div>
                <Divider orientation="left" orientationMargin={0}>标识快照</Divider>
                <Descriptions bordered column={2} size="small">
                  <Descriptions.Item label="标识编码">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').code || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="标识名称">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').name || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="分类">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').category || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="状态">
                    { }
                    <Tag color={
                      JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'normal' ? 'green' :
                      JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'damaged' ? 'orange' :
                      JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'severely_damaged' ? 'red' :
                      JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'repair_in_progress' ? 'processing' : 'default'
                    }>
                      {JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'normal' ? '正常' :
                       JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'damaged' ? '轻微破损' :
                       JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'severely_damaged' ? '严重损坏' :
                       JSON.parse(selectedSnapshot.snapshot ?? '{}').status === 'repair_in_progress' ? '维修处理中' : '已拆除'}
                    </Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="材质">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').material || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="规格尺寸">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').size_spec || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="院区">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').campus || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="楼栋">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').building || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="楼层">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').floor || '未填写'}
                  </Descriptions.Item>
                  { }
                  <Descriptions.Item label="区域">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').area || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="安装位置">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').location_desc || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="安装日期">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').install_date || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="质保到期日">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').warranty_expire || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="中文文本" span={2}>
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').display_text_cn || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="英文文本" span={2}>
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').display_text_en || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="OA单号">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').oa_number || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="制作厂商">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').manufacturer || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="厂商联系方式">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').vendor_contact || '未填写'}
                  </Descriptions.Item>
                  <Descriptions.Item label="设计文件">
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').design_photo ? (
                      <a 
                        href={getOriginalUrl(JSON.parse(selectedSnapshot.snapshot ?? '{}').design_photo) ?? ''} 
                        target="_blank" 
                        rel="noopener noreferrer"
                        style={{ color: 'var(--accent)' }}
                      >
                        查看文件
                      </a>
                    ) : '未上传'}
                  </Descriptions.Item>
                  <Descriptions.Item label="现场照片" span={2}>
                    {JSON.parse(selectedSnapshot.snapshot ?? '{}').installation_photo ? (
                      <img 
                        src={getOriginalUrl(JSON.parse(selectedSnapshot.snapshot ?? '{}').installation_photo) ?? ''} 
                        alt="现场照片" 
                        style={{ maxWidth: 200, maxHeight: 150, borderRadius: 8, cursor: 'pointer' }}
                        onClick={() => {
                          setLightboxImage(getOriginalUrl(JSON.parse(selectedSnapshot.snapshot ?? '{}').installation_photo) ?? '');
                          setLightboxCaption('历史版本现场照片');
                          setLightboxOpen(true);
                        }}
                      />
                    ) : '未上传'}
                  </Descriptions.Item>
                </Descriptions>
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-3)' }}>
                { }
                <CameraOutlined style={{ fontSize: 32, color: 'var(--text-3)', marginBottom: 12 }} />
                <div>此版本无快照数据</div>
              </div>
            )}
          </div>
        )}
      </Modal>

      { }
      <Modal
        title="巡检历史"
        open={inspectionModalVisible}
        onCancel={() => setInspectionModalVisible(false)}
        footer={null}
        width={760}
        styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      >
        {data?.code ? (
          <>
            <div style={{ marginBottom: 16, color: 'var(--text-2)', fontSize: 13 }}>
              标识编码：{data.code} · 共 {inspectionTotal} 条巡检记录
            </div>
            <List
              loading={inspectionLoading}
              dataSource={inspectionList}
              locale={{ emptyText: '暂无巡检记录' }}
              renderItem={(item) => {
                const m = SIGNAGE_STATUS_MAP[item.result] || {
      value: item.result, label: item.result, tagColor: 'default', color: '#6B7280', className: 'status-removed',
    };
                return (
                  <List.Item
                    style={{
                      padding: '12px 16px',
                      border: '1px solid var(--line-soft)',
                      borderRadius: 8,
                      marginBottom: 8,
                      cursor: 'pointer',
                      transition: 'all 0.15s'
                    }}
                    onClick={() => setInspectionDetail(item)}
                    actions={[
                      <Button
                        key="view"
                        type="link"
                        icon={<EyeOutlined />}
                        style={{ color: 'var(--accent)' }}
                      >
                        查看详情
                      </Button>
                    ]}
                  >
                    <List.Item.Meta
                      avatar={
                        <div style={{
                          width: 40,
                          height: 40,
                          borderRadius: '50%',
                          background: 'var(--accent-soft)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}>
                          <span style={{
                            width: 12,
                            height: 12,
                            borderRadius: '50%',
                            background: m.color,
                            display: 'inline-block'
                          }} />
                        </div>
                      }
                      title={
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontWeight: 600 }}>巡检结果：{m.label}</span>
                        </div>
                      }
                      description={
                        <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                          { }
                          <div>巡检时间：{formatDateTimeStandard(item.created_at)}</div>
                          <div>
                            提交人：{formatPersonLabel(item.inspector_name, item.inspector, '未知')}
                            {item.notes ? ` · 备注：${item.notes}` : ''}
                          </div>
                        </div>
                      }
                    />
                  </List.Item>
                );
              }}
            />
          </>
        ) : (
          <Empty description="该标识暂无编码，无法查询巡检记录" />
        )}
      </Modal>

      { }
      <Modal
        title="维修记录"
        open={repairModalVisible}
        onCancel={() => setRepairModalVisible(false)}
        footer={null}
        width={860}
        styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      >
        <div style={{ marginBottom: 16, color: 'var(--text-2)', fontSize: 13 }}>
          共 {repairList.length} 条维修记录 · 维修前照片取自巡检时上传的现场照片
        </div>
        {repairList.length === 0 && !repairLoading ? (
          <Empty description="暂无维修记录" />
        ) : (
          <List
            loading={repairLoading}
            dataSource={repairList}
            locale={{ emptyText: '暂无维修记录' }}
            renderItem={(item) => {
              const done = !!item.completed_at;
              const partyLabel = item.repair_party === 'vendor'
                ? `供应商维修${item.supplier_name ? `（${item.supplier_name}）` : ''}`
                : '工程部维修';
              const beforeUrl = item.repair_photo_before ? (getOriginalUrl(item.repair_photo_before) || '') : '';
              const afterUrl = item.repair_photo ? (getOriginalUrl(item.repair_photo) || '') : '';
              const placeholderStyle: React.CSSProperties = {
                height: 140,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--line-softer)',
                border: '1px dashed var(--line-soft)',
                borderRadius: 8,
                color: 'var(--text-3)',
                fontSize: 12,
              };
              return (
                <div style={{ border: '1px solid var(--line-soft)', borderRadius: 10, padding: 14, marginBottom: 12, background: 'var(--bg-surface)' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                    <Tag color={done ? 'green' : 'processing'} style={{ margin: 0 }}>
                      {done ? '已完成维修' : '维修处理中'}
                    </Tag>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{partyLabel}</span>
                    {item.oa_number && <Tag style={{ margin: 0 }}>OA: {item.oa_number}</Tag>}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
                    发起：{item.started_at ? formatDateTimeStandard(item.started_at) : '—'}（{item.started_by || '未知'}）
                    {done && (
                      <>
                        {' · '}完成：{item.completed_at ? formatDateTimeStandard(item.completed_at) : '—'}（{item.completed_by || '未知'}）
                      </>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>维修前照片</div>
                      {beforeUrl ? (
                        <img
                          src={beforeUrl}
                          alt="维修前照片"
                          style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in', background: 'var(--line-softer)' }}
                          onClick={() => openLightbox(beforeUrl, '维修前照片')}
                        />
                      ) : (
                        <div style={placeholderStyle}>暂无现场照片</div>
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>维修后照片</div>
                      {afterUrl ? (
                        <img
                          src={afterUrl}
                          alt="维修后照片"
                          style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in', background: 'var(--line-softer)' }}
                          onClick={() => openLightbox(afterUrl, '维修后照片')}
                        />
                      ) : (
                        <div style={placeholderStyle}>暂无现场照片</div>
                      )}
                    </div>
                  </div>
                </div>
              );
            }}
          />
        )}
      </Modal>

      { }
      <Modal
        title="巡检记录详情"
        open={!!inspectionDetail}
        onCancel={() => setInspectionDetail(null)}
        footer={[
          <Button key="close" onClick={() => setInspectionDetail(null)}>
            关闭
          </Button>
        ]}
        width={520}
      >
        {inspectionDetail && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="巡检时间">
              { }
              {formatDateTimeStandard(inspectionDetail.created_at)}
            </Descriptions.Item>
            <Descriptions.Item label="标识编码">
              {inspectionDetail.signage_code || '-'}
            </Descriptions.Item>
            <Descriptions.Item label="标识名称">
              {inspectionDetail.signage_name || '-'}
            </Descriptions.Item>
            <Descriptions.Item label="巡检结果">
              { }
              <Tag color={SIGNAGE_STATUS_MAP[inspectionDetail.result]?.tagColor ?? 'default'}>
                {getSignageStatusLabel(inspectionDetail.result)}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="提交人">
              {formatPersonLabel(inspectionDetail.inspector_name, inspectionDetail.inspector)}
            </Descriptions.Item>
            <Descriptions.Item label="备注">
              {inspectionDetail.notes || '-'}
            </Descriptions.Item>
            { }
            {inspectionDetail.photo && (
              <Descriptions.Item label="现场照片">
                <img
                  src={getOriginalUrl(inspectionDetail.photo) || ''}
                  alt="巡检现场照片"
                  style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain', borderRadius: 6, cursor: 'zoom-in' }}
                  onClick={() => openLightbox(getOriginalUrl(inspectionDetail.photo ?? null) || '', '巡检现场照片')}
                />
              </Descriptions.Item>
            )}
          </Descriptions>
        )}
      </Modal>

      { }
      <Modal
        title={`标识异常提交 · ${data?.code || ''}`}
        open={anomalyOpen}
        onCancel={() => setAnomalyOpen(false)}
        onOk={handleSubmitAnomaly}
        okText="提交异常"
        confirmLoading={anomalySubmitting}
        destroyOnHidden
        width={520}
      >
        <Space direction="vertical" size={14} style={{ width: '100%' }}>
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>异常程度</Typography.Text>
            <Radio.Group
              value={anomalyLevel}
              onChange={(event) => setAnomalyLevel(event.target.value)}
              style={{ display: 'block', marginTop: 6 }}
            >
              <Radio.Button value="damaged">轻微破损</Radio.Button>
              <Radio.Button value="severely_damaged">严重损坏</Radio.Button>
            </Radio.Group>
          </div>
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>现场照片（可选）</Typography.Text>
            <Upload
              accept="image/jpeg,image/png,image/webp"
              listType="picture-card"
              maxCount={1}
              fileList={anomalyFiles}
              beforeUpload={(file) => {
                setAnomalyFiles([file as unknown as UploadFile]);
                return false;
              }}
              onRemove={() => setAnomalyFiles([])}
            >
              {anomalyFiles.length ? null : (
                <div>
                  <PlusOutlined />
                  <div style={{ marginTop: 4 }}>上传</div>
                </div>
              )}
            </Upload>
          </div>
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>备注（可选）</Typography.Text>
            <Input.TextArea
              rows={2}
              maxLength={200}
              value={anomalyNotes}
              onChange={(event) => setAnomalyNotes(event.target.value)}
              placeholder="如：右下角开裂，疑似搬运碰撞"
            />
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            提交后标识状态将变更为「轻微破损 / 严重损坏」，可在状态旁直接点击「标识维修」发起维修。
          </Typography.Text>
        </Space>
      </Modal>

      { }
      {repairModals}
    </>
  );
};

export default SignageDetail;
