import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  App, Tabs, Input, Button, Descriptions, Radio, List, Modal,
  DatePicker, Space, Typography, AutoComplete, Image,
} from 'antd';
import {
  SearchOutlined, ScanOutlined, QrcodeOutlined, HistoryOutlined, CameraOutlined, PictureOutlined,
} from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { Html5Qrcode } from 'html5-qrcode';
import {
  getSignageByCode, createSignageInspection, getSignageInspections, getSignageList, uploadInspectionPhoto,
} from '../../api/signage';
import { getErrorMessage } from '../../api/client';
import { compressImageFile } from '../../utils/imageUtils';
import { formatDateTimeStandard } from '../../utils/time';
import { formatPersonLabel } from '../../utils/person';
import { signageLocation } from '../../utils/signageLocation';
import type { Signage, SignageInspectionRecord } from '../../api/signage';
import { SIGNAGE_STATUS_OPTIONS, SIGNAGE_STATUS_MAP } from '../../constants/signageStatus';

const { Text } = Typography;
const { RangePicker } = DatePicker;

const SignageMobile: React.FC = () => {
  const { message } = App.useApp();
  const [code, setCode] = useState('');
  const [signage, setSignage] = useState<Signage | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [result, setResult] = useState<string>();
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);

  const [codeOptions, setCodeOptions] = useState<{ value: string; label: React.ReactNode }[]>([]);
  const codeSearchTimer = useRef<number | null>(null);

  const [photoModalVisible, setPhotoModalVisible] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null); 
  const [photoPreview, setPhotoPreview] = useState<string | null>(null); 
  const [compressing, setCompressing] = useState(false);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const handleCodeSearch = (kw: string) => {
    const v = kw.trim();
    if (codeSearchTimer.current) window.clearTimeout(codeSearchTimer.current);
    if (!v) { setCodeOptions([]); return; }
    codeSearchTimer.current = window.setTimeout(async () => {
      try {
        const r = await getSignageList({ search: v, page_size: 10 });
        setCodeOptions(
          r.items.map((s) => ({
            value: s.code,
            label: (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>{s.code}</span>
                <span style={{ color: 'var(--text-3)', fontSize: 12 }}>
                  {s.name} · {signageLocation(s.campus, s.building, s.floor)}
                </span>
              </div>
            ),
          })),
        );
      } catch {
        setCodeOptions([]);
      }
    }, 300);
  };

  const [history, setHistory] = useState<SignageInspectionRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [fCode, setFCode] = useState('');
  const [fInspector, setFInspector] = useState('');
  const [fRange, setFRange] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(null);
  const [detail, setDetail] = useState<SignageInspectionRecord | null>(null);
  const [activeTab, setActiveTab] = useState('checkin');

  const loadHistory = useCallback(async (page = 1) => {
    setHistoryLoading(true);
    setHistoryPage(page);
    try {
      const r = await getSignageInspections({
        page,
        page_size: 10,
        code: fCode.trim() || undefined,
        inspector: fInspector.trim() || undefined,
        start_date: fRange?.[0]?.format('YYYY-MM-DD'),
        end_date: fRange?.[1]?.format('YYYY-MM-DD'),
      });
      setHistory(r.items);
      setHistoryTotal(r.total);
    } catch {
      message.error('获取巡检历史失败');
    } finally {
      setHistoryLoading(false);
    }
  }, [fCode, fInspector, fRange, message]);

  const normalizeScannedCode = (raw?: string): string => {
    const text = (raw ?? '').trim();
    if (!text) return text;
    const m = text.match(/标识编码[:：]\s*(.+)/);
    if (m) return m[1].split(/\r?\n/)[0].trim();
    return text;
  };

  const handleLookup = useCallback(async (raw?: string) => {
    const c = normalizeScannedCode(raw ?? code).trim();
    if (!c) { message.warning('请输入标识编号'); return; }
    setLookupLoading(true);
    setResult(undefined);
    setNotes('');
    try {
      const data = await getSignageByCode(c);
      setSignage(data);
    } catch (e) {
      setSignage(null);
      message.error(getErrorMessage(e, '未找到该编号的标识'));
    } finally {
      setLookupLoading(false);
    }
  }, [code, message]);

  const stopScan = useCallback(async () => {
    const s = scannerRef.current;
    if (s) {
      try { await s.stop(); s.clear(); } catch {  }
    }
    scannerRef.current = null;
    setScanning(false);
  }, []);

  const handleLookupRef = useRef(handleLookup);
  useEffect(() => { handleLookupRef.current = handleLookup; }, [handleLookup]);

  const [searchParams] = useSearchParams();
  const prefillApplied = useRef(false);
  useEffect(() => {
    const prefillCode = searchParams.get('code');
    if (prefillCode && !prefillApplied.current) {
      prefillApplied.current = true;
      setCode(prefillCode);
      handleLookupRef.current(prefillCode);
    }
  }, [searchParams]);

  useEffect(() => {
    if (!scanning) return;
    let cancelled = false;
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        message.error('摄像头需在 HTTPS 安全环境（或 localhost）下使用，请确认访问地址为 https:// 开头');
        setScanning(false);
        return;
      }
      try {
        const scanner = new Html5Qrcode('qr-reader'); 
        scannerRef.current = scanner;

        let cameraId: string | undefined;
        try {
          const cams = await Html5Qrcode.getCameras();
          if (cams && cams.length) {
            const env = cams.find((c) => /back|rear|environment|后置/i.test(c.label));
            cameraId = (env ?? cams[0]).id;
          }
        } catch {  }

        await scanner.start(
          cameraId ?? { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          (decodedText: string) => {
            if (cancelled) return;
            stopScan();
            const c = normalizeScannedCode(decodedText);
            setCode(c);
            message.success(`已识别编号：${c}`);
            handleLookupRef.current(c);
          },
          () => {  },
        );
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          message.error('摄像头权限被拒绝，请在浏览器地址栏允许摄像头权限后重试');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          message.error('未检测到可用摄像头，请改用手动输入标识编号');
        } else {
          message.error('无法打开摄像头，请检查摄像头权限或改用手动输入');
        }
        setScanning(false);
      }
    })();
    return () => { cancelled = true; };
  }, [scanning, stopScan, message]);

  useEffect(() => () => { stopScan(); }, [stopScan]);

  const openPhotoModal = () => {
    if (!signage) { message.warning('请先查询标识'); return; }
    if (!result) { message.warning('请选择标识状态'); return; }
    setPhotoModalVisible(true);
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; 
    if (!file) return;
    setCompressing(true);
    try {
      const compressed = await compressImageFile(file);
      setPhotoFile(compressed);
      setPhotoPreview(URL.createObjectURL(compressed));
      message.success(`照片已压缩：${(file.size / 1024).toFixed(0)}KB → ${(compressed.size / 1024).toFixed(0)}KB（分辨率不变）`);
    } catch {
      message.error('照片处理失败，请重试');
    } finally {
      setCompressing(false);
    }
  };

  const clearPhoto = () => {
    setPhotoFile(null);
    setPhotoPreview(null);
  };

  const handleSubmit = async () => {
    if (!signage) { message.warning('请先查询标识'); return; }
    if (!result) { message.warning('请选择标识状态'); return; }
    setSubmitting(true);
    try {
      let photoPath: string | undefined;
      if (photoFile) {
        const r = await uploadInspectionPhoto(signage.code, photoFile);
        photoPath = r.file_path;
      }
      const resp = (await createSignageInspection({
        code: signage.code, result, notes: notes.trim() || undefined, photo: photoPath,
      })) as { ok?: boolean; warning?: string; message?: string };
      if (resp && resp.ok === false && resp.warning) {
        message.warning(resp.message);
        setSubmitting(false);
        return;
      }
      message.success('巡检提交成功，标识状态已更新');
      setSignage({ ...signage, status: result });
      setResult(undefined);
      setNotes('');
      clearPhoto();
      setPhotoModalVisible(false);
      if (activeTab === 'history') loadHistory(historyPage);
    } catch (e) {
      message.error(getErrorMessage(e, '巡检提交失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleTabChange = (key: string) => {
    stopScan();
    setActiveTab(key);
    if (key === 'history') loadHistory(1);
  };

  const statusDotColor = (value?: string) =>
    value === 'severely_damaged' ? 'var(--danger)'
      : (!value || value === 'normal' || value === 'removed') ? 'var(--text-3)'
        : 'var(--warn)';

  const renderHistoryItem = (r: SignageInspectionRecord) => {
    const meta = SIGNAGE_STATUS_MAP[r.result];
    return (
      <List.Item>
        <div style={{ width: '100%' }}>
          <Space size={6} wrap>
            <span className="person-card__type">
              <i className="person-card__dot" style={{ background: statusDotColor(r.result) }} />
              {meta?.label || r.result}
            </span>
            <Link to={`/signages/${r.signage_id}`}>{r.signage_code || '-'}</Link>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatDateTimeStandard(r.created_at)}
            </Text>
          </Space>
          <div style={{ marginTop: 4 }}>
            <Text ellipsis={{ tooltip: r.signage_name }}>{r.signage_name || '-'}</Text>
          </div>
          <div style={{ marginTop: 4, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text
              type="secondary"
              style={{ fontSize: 12, minWidth: 0 }}
              ellipsis={{ tooltip: r.notes || '' }}
            >
              提交人：{formatPersonLabel(r.inspector_name, r.inspector)}{r.notes ? ` · ${r.notes}` : ''}
            </Text>
            <Button type="link" size="small" style={{ paddingInline: 0 }} onClick={() => setDetail(r)}>
              详情
            </Button>
          </div>
        </div>
      </List.Item>
    );
  };

  const checkinNode = (
    <>
      { }
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">第一步：获取标识编号</span>
        </div>
        <div className="panel__body">
        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <AutoComplete
            id="inspection-code"
            style={{ flex: 1 }}
            placeholder="手动输入标识编号（支持编号/名称模糊搜索）"
            value={code}
            options={codeOptions}
            onSearch={handleCodeSearch}
            onChange={(v) => setCode(v)}
            onSelect={(v) => { setCode(v); handleLookup(v); }}
            onInputKeyDown={(e) => { if (e.key === 'Enter') handleLookup(); }}
            allowClear
            notFoundContent={code ? '无匹配标识' : null}
          />
          <Button type="primary" icon={<SearchOutlined />} loading={lookupLoading} onClick={() => handleLookup()}>
            查询
          </Button>
        </Space.Compact>
        <Button
          icon={scanning ? <CameraOutlined /> : <QrcodeOutlined />}
          onClick={scanning ? stopScan : () => setScanning(true)}
          block
          danger={scanning}
        >
          {scanning ? '关闭摄像头' : '扫描二维码自动获取编号'}
        </Button>
        { }
        {scanning && <div id="qr-reader" style={{ marginTop: 12, borderRadius: 8, overflow: 'hidden' }} />}
        <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          支持两种巡检方式：手动输入标识编号，或调用摄像头扫描标识二维码自动获取编号
        </Text>
        </div>
      </section>

      {signage && (
        <>
          <section className="panel">
            <div className="panel__head">
              <span className="panel__title">标识信息</span>
            </div>
            <div className="panel__body">
            <Descriptions column={1} bordered size="small">
              <Descriptions.Item label="编码">{signage.code}</Descriptions.Item>
              <Descriptions.Item label="名称">{signage.name}</Descriptions.Item>
              <Descriptions.Item label="分类">{signage.category}</Descriptions.Item>
              <Descriptions.Item label="当前状态">
                { }
                <span className="person-card__type">
                  <i className="person-card__dot" style={{ background: statusDotColor(signage.status) }} />
                  {SIGNAGE_STATUS_MAP[signage.status]?.label || signage.status}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label="位置">
                {signageLocation(signage.campus, signage.building, signage.floor)}
              </Descriptions.Item>
            </Descriptions>
            </div>
          </section>
          <section className="panel">
            <div className="panel__head">
              <span className="panel__title">第二步：提交巡检结果</span>
            </div>
            <div className="panel__body">
            <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
              选择标识状态（选项来自现有状态字段）：
            </Text>
            <Radio.Group
              value={result}
              onChange={(e) => setResult(e.target.value)}
              style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}
            >
              {SIGNAGE_STATUS_OPTIONS.map((s) => (
                <Radio key={s.value} value={s.value}>
                  { }
                  <span className="person-card__type">
                    <i className="person-card__dot" style={{ background: statusDotColor(s.value) }} />
                    {s.label}
                  </span>
                </Radio>
              ))}
            </Radio.Group>
            <Input.TextArea
              placeholder="巡检备注（选填）"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              style={{ marginBottom: 12 }}
            />
            { }
            <Button type="primary" block onClick={openPhotoModal}>
              提交巡检
            </Button>
            </div>
          </section>

          { }
          <Modal
            title="现场照片（可选）"
            open={photoModalVisible}
            onCancel={() => setPhotoModalVisible(false)}
            footer={null}
            destroyOnHidden
          >
            <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
              可拍照或上传现场照片（将自动压缩以节省流量与存储，分辨率保持不变）；也可不上传照片直接提交。
            </Text>
            {photoPreview ? (
              <>
                { }
                <Image
                  src={photoPreview}
                  alt="巡检照片预览"
                  style={{ width: '100%', maxHeight: 280, objectFit: 'contain', borderRadius: 8, background: 'var(--line-softer)' }}
                  wrapperStyle={{ width: '100%' }}
                />
                <Space direction="vertical" style={{ width: '100%', marginTop: 12 }} size={8}>
                  <Button block icon={<CameraOutlined />} disabled={compressing} onClick={() => cameraInputRef.current?.click()}>
                    重新拍照
                  </Button>
                  <Button block icon={<PictureOutlined />} disabled={compressing} onClick={() => galleryInputRef.current?.click()}>
                    重新选择图片
                  </Button>
                  <Button type="primary" block loading={submitting || compressing} onClick={handleSubmit}>
                    确认提交
                  </Button>
                  <Button block type="text" danger onClick={clearPhoto}>
                    移除照片，不上传
                  </Button>
                </Space>
              </>
            ) : (
              <Space direction="vertical" style={{ width: '100%' }} size={8}>
                <Button block size="large" icon={<CameraOutlined />} loading={compressing} onClick={() => cameraInputRef.current?.click()}>
                  拍照
                </Button>
                <Button block size="large" icon={<PictureOutlined />} loading={compressing} onClick={() => galleryInputRef.current?.click()}>
                  上传照片
                </Button>
                <Button block size="large" type="primary" loading={submitting} onClick={handleSubmit}>
                  不上传照片，直接提交
                </Button>
              </Space>
            )}
            { }
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={handlePhotoSelected}
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={handlePhotoSelected}
            />
          </Modal>
        </>
      )}
    </>
  );

  const historyNode = (
    <>
      { }
      <div className="filters">
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          <RangePicker
            style={{ width: '100%' }}
            value={fRange}
            onChange={(v) => setFRange(v as [dayjs.Dayjs, dayjs.Dayjs] | null)}
            placeholder={['开始日期', '结束日期']}
          />
          <Space.Compact style={{ width: '100%' }}>
            <Input
              id="inspection-history-code"
              placeholder="标识编号"
              value={fCode}
              onChange={(e) => setFCode(e.target.value)}
              onPressEnter={() => loadHistory(1)}
              allowClear
            />
            <Input
              id="inspection-history-inspector"
              placeholder="巡检人员（工号/姓名）"
              value={fInspector}
              onChange={(e) => setFInspector(e.target.value)}
              onPressEnter={() => loadHistory(1)}
              allowClear
            />
            <Button type="primary" icon={<SearchOutlined />} onClick={() => loadHistory(1)}>
              查询
            </Button>
          </Space.Compact>
          <Button
            block
            onClick={() => { setFCode(''); setFInspector(''); setFRange(null); loadHistory(1); }}
          >
            重置筛选
          </Button>
        </Space>
      </div>
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">巡检记录（共 {historyTotal} 条）</span>
        </div>
        <div className="panel__body panel__body--flush">
        <List
          loading={historyLoading}
          dataSource={history}
          locale={{ emptyText: '暂无巡检记录' }}
          renderItem={renderHistoryItem}
          pagination={{
            current: historyPage,
            pageSize: 10,
            total: historyTotal,
            showSizeChanger: false,
            onChange: (p) => loadHistory(p),
            showTotal: (t) => `共 ${t} 条`,
          }}
        />
        </div>
      </section>
    </>
  );

  return (
    <div style={{ maxWidth: 600, margin: '0 auto', padding: 16 }}>
      <Tabs
        activeKey={activeTab}
        onChange={handleTabChange}
        items={[
          { key: 'checkin', label: (<><ScanOutlined /> 巡检打卡</>), children: checkinNode },
          { key: 'history', label: (<><HistoryOutlined /> 巡检历史</>), children: historyNode },
        ]}
      />

      { }
      <Modal
        title="巡检记录详情"
        open={!!detail}
        onCancel={() => setDetail(null)}
        footer={<Button onClick={() => setDetail(null)}>关闭</Button>}
        width={520}
      >
        {detail && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="巡检时间">
              { }
              {formatDateTimeStandard(detail.created_at)}
            </Descriptions.Item>
            <Descriptions.Item label="标识编号">
              <Link to={`/signages/${detail.signage_id}`}>{detail.signage_code || '-'}</Link>
            </Descriptions.Item>
            <Descriptions.Item label="标识名称">{detail.signage_name || '-'}</Descriptions.Item>
            <Descriptions.Item label="巡检状态">
              { }
              <span className="person-card__type">
                <i className="person-card__dot" style={{ background: statusDotColor(detail.result) }} />
                {SIGNAGE_STATUS_MAP[detail.result]?.label || detail.result}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="标识当前状态">
              <span className="person-card__type">
                <i className="person-card__dot" style={{ background: statusDotColor(detail.signage_status || undefined) }} />
                {SIGNAGE_STATUS_MAP[detail.signage_status || '']?.label || detail.signage_status || '-'}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="提交人">{formatPersonLabel(detail.inspector_name, detail.inspector)}</Descriptions.Item>
            <Descriptions.Item label="备注">{detail.notes || '-'}</Descriptions.Item>
          </Descriptions>
        )}
      </Modal>
    </div>
  );
};

export default SignageMobile;
