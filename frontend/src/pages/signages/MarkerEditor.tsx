import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { App, Select, Button, Space, Tag, Modal, Table, Input, Typography } from 'antd';
import { ZoomInOutlined, ZoomOutOutlined, ReloadOutlined, EnvironmentOutlined } from '@ant-design/icons';
import {
  getFloorPlanList, getFloorPlanPoints, createFloorPlanPoint, deleteFloorPlanPoint, getSignageList, getSignage,
  getAlertedSignages,
} from '../../api/signage';
import type { FloorPlan, SignagePoint, Signage } from '../../api/signage';
import { getActiveSignageCategories } from '../../api/signage-settings';
import type { SignageCategory } from '../../api/signage-settings';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { renderMarkerShape, renderAlertMarkerShape, ALERT_MARKER_COLOR } from '../../components/MarkerShape';
import { SIGNAGE_STATUS_MAP } from '../../constants/signageStatus';
import { getErrorMessage } from '../../api/client';

const { Text } = Typography;

const DEFAULT_PIN_COLOR = '#1565B8';
const CATEGORY_OPTIONS = ['院区平面', '楼层平面'];
const STATUS_MAP = SIGNAGE_STATUS_MAP;

const PIN_SIZE = 24;
interface PinProps {
  point: SignagePoint;
  color: string;
  shape: string;
  alerted?: boolean;
  scale?: number;
  onSelect: (p: SignagePoint) => void;
}
const Pin = React.memo(({ point, color, shape, alerted = false, scale = 1, onSelect }: PinProps) => (
  <div
    onClick={(e) => { e.stopPropagation(); onSelect(point); }}
    style={{
      position: 'absolute',
      left: `${point.x_percent}%`,
      top: `${point.y_percent}%`,
      transform: `translate(-50%, -50%) scale(${scale})`,
      cursor: 'pointer',
      zIndex: alerted ? 11 : 10,
      filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.35))',
      transition: 'transform 0.12s ease',
    }}
    onMouseEnter={(e) => { e.currentTarget.style.transform = `translate(-50%, -50%) scale(${scale * 1.15})`; }}
    onMouseLeave={(e) => { e.currentTarget.style.transform = `translate(-50%, -50%) scale(${scale})`; }}
  >
    <svg width={PIN_SIZE} height={PIN_SIZE} viewBox={`0 0 ${PIN_SIZE} ${PIN_SIZE}`}>
      {alerted ? renderAlertMarkerShape(PIN_SIZE) : renderMarkerShape(shape, color, PIN_SIZE)}
    </svg>
  </div>
));

const MarkerEditor: React.FC = () => {
  const { message } = App.useApp();
  const [floorPlans, setFloorPlans] = useState<FloorPlan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<number | undefined>();
  const [points, setPoints] = useState<SignagePoint[]>([]);
  const [signages, setSignages] = useState<Signage[]>([]);
  const [catStyleMap, setCatStyleMap] = useState<Record<string, { color: string; shape: string }>>({});
  const [alertedMap, setAlertedMap] = useState<Record<number, string[]>>({});
  const [, setLoading] = useState(false);
  const [markerMode, setMarkerMode] = useState(false);
  const [legendCollapsed, setLegendCollapsed] = useState(false);

  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 });
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const fitRef = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const draggingRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const movedRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const transformRef = useRef({ zoom: 1, panX: 0, panY: 0 });

  const [bindModal, setBindModal] = useState(false);
  const [pendingCoord, setPendingCoord] = useState<{ x: number; y: number } | null>(null);
  const [rebindPoint, setRebindPoint] = useState<SignagePoint | null>(null);
  const [detailPoint, setDetailPoint] = useState<SignagePoint | null>(null);
  const [detailSignage, setDetailSignage] = useState<Signage | null>(null);
  const [bindSearch, setBindSearch] = useState('');
  const [bindPage, setBindPage] = useState(1);
  const [selectedSignageId, setSelectedSignageId] = useState<number | undefined>();
  const [bindLoading, setBindLoading] = useState(false);

  const plan = floorPlans.find((p) => p.id === selectedPlan);

  useEffect(() => {
    getFloorPlanList()
      .then((list) => {
        setFloorPlans(list);
        if (list.length) setSelectedPlan(list[0].id);
      })
      .catch(() => message.error('获取平面图列表失败'));
    getActiveSignageCategories().then((list) => {
      const m: Record<string, { color: string; shape: string }> = {};
      list.forEach((c: SignageCategory) => {
        m[c.name] = { color: c.color || DEFAULT_PIN_COLOR, shape: c.shape || 'circle' };
      });
      setCatStyleMap(m);
    }).catch(() => {});
    getAlertedSignages().then((items) => {
      const m: Record<number, string[]> = {};
      items.forEach((it) => { m[it.id] = it.alerts; });
      setAlertedMap(m);
    }).catch(() => setAlertedMap({}));
    loadSignages('');
  }, []);

  useEffect(() => {
    if (selectedPlan) {
      setLoading(true);
      setZoom(1); setPanX(0); setPanY(0);
      setImgSize(null); 
      getFloorPlanPoints(selectedPlan)
        .then(setPoints)
        .catch(() => message.error('获取点位失败'))
        .finally(() => setLoading(false));
    } else {
      setPoints([]);
    }
  }, [selectedPlan, message]);

  useEffect(() => { transformRef.current = { zoom, panX, panY }; }, [zoom, panX, panY]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => setViewportSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [selectedPlan]);

  const handleBaseImageLoad = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
    const el = e.currentTarget;
    const nw = el.naturalWidth || el.clientWidth;
    const nh = el.naturalHeight || el.clientHeight;
    if (nw > 0 && nh > 0) setImgSize({ w: nw, h: nh });
  };

  const fit = useMemo(() => {
    if (!imgSize || !viewportSize.w || !viewportSize.h) return null;
    const scale = Math.min(viewportSize.w / imgSize.w, viewportSize.h / imgSize.h);
    const w = imgSize.w * scale;
    const h = imgSize.h * scale;
    return { w, h, offsetX: (viewportSize.w - w) / 2, offsetY: (viewportSize.h - h) / 2 };
  }, [imgSize, viewportSize]);

  useEffect(() => { fitRef.current = fit ? { offsetX: fit.offsetX, offsetY: fit.offsetY } : null; }, [fit]);

  const toggleMarkerMode = () => {
    if (!markerMode && !selectedPlan) { message.warning('请先选择平面图'); return; }
    setMarkerMode((m) => !m);
  };
  const zoomIn = () => { setZoom((z) => Math.min(5, z * 1.2)); setPanX(0); setPanY(0); };
  const zoomOut = () => { setZoom((z) => Math.max(0.2, z / 1.2)); setPanX(0); setPanY(0); };
  const resetView = () => { setZoom(1); setPanX(0); setPanY(0); };

  const loadSignages = useCallback((search: string, page = 1, forRebind = false) => {
    setBindLoading(true);
    getSignageList({
      page_size: 20,
      page,
      search: search || undefined,
      exclude_marked: forRebind ? undefined : true,
    })
      .then((r) => { setSignages(r.items); })
      .catch(() => message.error('获取标识列表失败'))
      .finally(() => setBindLoading(false));
  }, [message]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { zoom: z, panX: px, panY: py } = transformRef.current;
      const ox = fitRef.current?.offsetX ?? 0;
      const oy = fitRef.current?.offsetY ?? 0;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const newZoom = Math.min(5, Math.max(0.2, z * factor));
      const cx = (mx - ox - px) / z;
      const cy = (my - oy - py) / z;
      setZoom(newZoom);
      setPanX(mx - ox - cx * newZoom);
      setPanY(my - oy - cy * newZoom);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [selectedPlan]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      movedRef.current = true;
      const dx = e.clientX - draggingRef.current.x;
      const dy = e.clientY - draggingRef.current.y;
      setPanX(draggingRef.current.panX + dx);
      setPanY(draggingRef.current.panY + dy);
    };
    const onUp = () => { draggingRef.current = null; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const onStageMouseDown = (e: React.MouseEvent) => {
    movedRef.current = false;
    draggingRef.current = { x: e.clientX, y: e.clientY, panX, panY };
  };

  const onStageClick = (e: React.MouseEvent) => {
    if (movedRef.current) return;
    if (!markerMode) { message.info('请先点击「标识标记」按钮进入标记模式'); return; }
    if (!selectedPlan) { message.warning('请先选择平面图'); return; }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
    if (x < 0 || x > 100 || y < 0 || y > 100) return;
    setPendingCoord({ x, y });
    setRebindPoint(null);
    setSelectedSignageId(undefined);
    setBindSearch('');
    setBindPage(1);
    loadSignages('', 1, false);
    setBindModal(true);
  };

  const styleOf = useCallback((p: SignagePoint): { color: string; shape: string } => {
    if (p.signage_category && catStyleMap[p.signage_category]) return catStyleMap[p.signage_category];
    return { color: p.pin_color || DEFAULT_PIN_COLOR, shape: 'circle' };
  }, [catStyleMap]);

  const legendItems = useMemo(
    () => Object.entries(catStyleMap).map(([name, v]) => ({ name, color: v.color, shape: v.shape })),
    [catStyleMap],
  );

  const handleBindOk = async () => {
    if (!selectedSignageId || !pendingCoord) { message.warning('请选择一条标识'); return; }
    try {
      const payload = {
        signage_id: selectedSignageId,
        x_percent: pendingCoord.x,
        y_percent: pendingCoord.y,
      };
      if (rebindPoint) {
        const created = await createFloorPlanPoint(rebindPoint.floor_plan_id, payload, rebindPoint.id);
        await deleteFloorPlanPoint(rebindPoint.id);
        setPoints((prev) => prev.filter((p) => p.id !== rebindPoint.id).concat(created));
      } else {
        const created = await createFloorPlanPoint(selectedPlan as number, payload);
        setPoints((prev) => prev.concat(created));
      }
      message.success('绑定成功');
      setBindModal(false);
    } catch (e) {
      message.error(getErrorMessage(e, '绑定失败'));
    }
  };

  const handleUnbind = async (p: SignagePoint) => {
    try {
      await deleteFloorPlanPoint(p.id);
      setPoints((prev) => prev.filter((x) => x.id !== p.id));
      setDetailPoint(null);
      message.success('已解绑');
    } catch {
      message.error('解绑失败');
    }
  };

  const openRebind = (p: SignagePoint) => {
    setDetailPoint(null);
    setRebindPoint(p);
    setPendingCoord({ x: p.x_percent, y: p.y_percent });
    setSelectedSignageId(undefined);
    setBindSearch('');
    setBindPage(1);
    loadSignages('', 1, true);
    setBindModal(true);
  };

  useEffect(() => {
    if (!detailPoint) { setDetailSignage(null); return; }
    let alive = true;
    setDetailSignage(null);
    getSignage(detailPoint.signage_id)
      .then((s) => { if (alive) setDetailSignage(s); })
      .catch(() => { if (alive) setDetailSignage(null); });
    return () => { alive = false; };
  }, [detailPoint]);

  const locationOf = (s: Signage): string => {
    const parts = [s.campus, s.building, s.floor || plan?.floor || plan?.floor_code].filter(Boolean);
    return parts.length ? parts.join(' / ') : '-';
  };

  const renderCatTag = (c?: string) => {
    const color = c ? catStyleMap[c]?.color : undefined;
    return <Tag color={color ? 'cyan' : 'default'} style={color ? { borderColor: color, color } : undefined}>{c}</Tag>;
  };

  const bindColumns = [
    { title: '编码', dataIndex: 'code', key: 'code', width: 120, render: (t: string) => <Text strong>{t}</Text> },
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '分类', dataIndex: 'category', key: 'category', width: 120, render: (c: string) => renderCatTag(c) },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 90,
      render: (s: string) => {
        const m = STATUS_MAP[s] || { color: 'default', label: s };
        return <Tag color={m.color}>{m.label}</Tag>;
      },
    },
  ];

  const markerScale = 1 / (zoom || 1);

  const markers = useMemo(() => points.map((p) => {
    const st = styleOf(p);
    const alerted = !!alertedMap[p.signage_id];
    return <Pin key={p.id} point={p} color={st.color} shape={st.shape} alerted={alerted} scale={markerScale} onSelect={setDetailPoint} />;
  }), [points, styleOf, markerScale, alertedMap]);

  return (
    <PageContainer>
      <PageHeader title="标识标记" />
      <div className="filters">
        <Space wrap>
          <Select
            placeholder="选择平面图"
            style={{ width: 320 }}
            value={selectedPlan}
            onChange={setSelectedPlan}
            showSearch
            optionFilterProp="label"
            options={floorPlans.map((p) => ({ value: p.id, label: `${p.name}（${p.category}）` }))}
          />
          <Tag color="blue">类别筛选</Tag>
          <Select
            placeholder="按类别筛选"
            style={{ width: 150 }}
            allowClear
            onChange={(c) => getFloorPlanList(c ? { category: c } : {})
              .then((list) => {
                setFloorPlans(list);
                setSelectedPlan(list.length ? list[0].id : undefined);
              })
              .catch(() => {})}
            options={CATEGORY_OPTIONS.map((c) => ({ value: c, label: c }))}
          />
          <Tag>点位: {points.length}</Tag>
          { }
          <Text type="secondary">滚轮缩放 · 拖拽平移 · 点击地图下方「标识标记」进入标记模式后放置标识</Text>
        </Space>
      </div>

      <section className="panel">
        <div className="panel__body">
        {plan?.image_url ? (
          <div
            ref={viewportRef}
            onMouseDown={onStageMouseDown}
            onClick={onStageClick}
            style={{
              position: 'relative', overflow: 'hidden', height: 600,
              background: 'var(--bg-page)', borderRadius: 8,
              cursor: markerMode ? 'crosshair' : 'grab',
              border: '1px solid var(--line-soft)',
            }}
          >
            <div
              ref={stageRef}
              style={fit ? {
                position: 'absolute', left: fit.offsetX, top: fit.offsetY,
                width: fit.w, height: fit.h,
                transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
                transformOrigin: '0 0',
              } : {
                position: 'absolute', top: 0, left: 0, width: '100%', height: 'auto',
                transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <SafeImage
                src={plan.image_url}
                alt={plan.name}
                preview={false}
                onLoad={handleBaseImageLoad}
                wrapperStyle={{ display: 'block', width: '100%' }}
                style={{ display: 'block', width: '100%', maxWidth: 'none', userSelect: 'none' }}
              />
              {markers}
            </div>
            { }
            {markerMode && (
              <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 20, background: 'var(--accent)', color: '#fff', fontSize: 12.5, padding: '5px 14px', borderRadius: 999, boxShadow: 'var(--shadow-md)' }}>
                标记模式：点击地图放置标识
              </div>
            )}
            { }
            <div
              style={{
                position: 'absolute', left: '50%', bottom: 16, transform: 'translateX(-50%)', zIndex: 20,
                display: 'flex', alignItems: 'center', gap: 8,
                background: 'var(--bg-surface)', border: '1px solid var(--line-soft)',
                borderRadius: 999, padding: '6px 12px', boxShadow: 'var(--shadow-md)',
              }}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <Button type={markerMode ? 'primary' : 'default'} danger={markerMode} icon={<EnvironmentOutlined />} onClick={toggleMarkerMode}>
                {markerMode ? '退出标记模式' : '标识标记'}
              </Button>
              <Button size="small" icon={<ZoomOutOutlined />} onClick={zoomOut} title="缩小" />
              <span style={{ fontSize: 12, color: 'var(--text-2)', minWidth: 44, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
              <Button size="small" icon={<ZoomInOutlined />} onClick={zoomIn} title="放大" />
              <Button size="small" icon={<ReloadOutlined />} onClick={resetView}>复位</Button>
            </div>

            { }
            {legendItems.length > 0 && (
              <div
                style={{
                  position: 'absolute', left: 12, bottom: 12, zIndex: 20,
                  background: 'var(--bg-surface)', border: '1px solid var(--line-soft)',
                  borderRadius: 10, boxShadow: 'var(--shadow-md)',
                  padding: legendCollapsed ? '6px 10px' : '9px 12px',
                  maxWidth: 208,
                }}
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div
                  onClick={() => setLegendCollapsed((v) => !v)}
                  title={legendCollapsed ? '展开分类图例' : '收起分类图例'}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-1)' }}>分类图例</span>
                  <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{legendCollapsed ? '展开' : '收起'}</span>
                </div>
                {!legendCollapsed && (
                  <div
                    style={{
                      marginTop: 8, maxHeight: 220, overflowY: 'auto',
                      display: 'flex', flexDirection: 'column', gap: 6,
                    }}
                  >
                    {legendItems.map((it) => (
                      <div key={it.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        { }
                        <svg width={18} height={18} viewBox="0 0 18 18" style={{ flexShrink: 0 }}>
                          {renderMarkerShape(it.shape, it.color, 18)}
                        </svg>
                        <span
                          style={{
                            fontSize: 12.5, color: 'var(--text-1)',
                            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                          }}
                        >
                          {it.name}
                        </span>
                      </div>
                    ))}
                    { }
                    <div
                      style={{
                        marginTop: 2, paddingTop: 8, borderTop: '1px dashed var(--line-soft)',
                        display: 'flex', alignItems: 'center', gap: 8,
                      }}
                    >
                      <svg width={18} height={18} viewBox="0 0 18 18" style={{ flexShrink: 0 }}>
                        {renderAlertMarkerShape(18)}
                      </svg>
                      <span
                        style={{
                          fontSize: 12.5, color: ALERT_MARKER_COLOR, fontWeight: 600, whiteSpace: 'nowrap',
                        }}
                      >
                        预警标识
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div style={{ height: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px dashed var(--line-soft)', borderRadius: 8, color: 'var(--text-3)' }}>
            <Space direction="vertical" align="center">
              <EnvironmentOutlined style={{ fontSize: 32 }} />
              {!floorPlans.length
                ? '暂无平面图，请先到「平面设置」创建'
                : selectedPlan
                  ? '该平面图暂无底图，请到「平面设置」上传图片'
                  : '请选择平面图开始标记'}
            </Space>
          </div>
        )}
        </div>
      </section>

      { }
      <Modal
        title={rebindPoint ? '重新绑定标识' : '绑定标识'}
        open={bindModal}
        onOk={handleBindOk}
        onCancel={() => setBindModal(false)}
        okText="确定绑定"
        cancelText="取消"
        width={680}
      >
        { }
        <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
          {rebindPoint
            ? '重新绑定：可选择任意标识替换当前标记'
            : '仅显示尚未被标记的标识（每个标识仅可被标记一次）'}
        </Text>
        <Input.Search
          id="bind-signage-search"
          placeholder="搜索标识编码或名称"
          value={bindSearch}
          onChange={(e) => setBindSearch(e.target.value)}
          onSearch={(v) => { setBindPage(1); loadSignages(v, 1, !!rebindPoint); }}
          style={{ marginBottom: 12 }}
          allowClear
        />
        <Table
          rowKey="id"
          size="small"
          loading={bindLoading}
          dataSource={signages}
          columns={bindColumns}
          pagination={{ pageSize: 6, current: bindPage, onChange: (p) => { setBindPage(p); loadSignages(bindSearch, p, !!rebindPoint); } }}
          rowSelection={{
            type: 'radio',
            selectedRowKeys: selectedSignageId ? [selectedSignageId] : [],
            onChange: (keys) => setSelectedSignageId(keys[0] as number),
          }}
          onRow={(record) => ({ onClick: () => setSelectedSignageId(record.id) })}
        />
      </Modal>

      { }
      <Modal
        title="标记详情"
        open={!!detailPoint}
        onCancel={() => setDetailPoint(null)}
        width={560}
        footer={[
          <Button key="unbind" danger onClick={() => detailPoint && handleUnbind(detailPoint)}>解绑</Button>,
          <Button key="rebind" type="primary" onClick={() => detailPoint && openRebind(detailPoint)}>重新绑定</Button>,
          <Button key="close" onClick={() => setDetailPoint(null)}>关闭</Button>,
        ]}
      >
        {detailPoint && (
          <Space direction="vertical" style={{ width: '100%' }} size={8}>
            <div><Text type="secondary">坐标：</Text>{detailPoint.x_percent}% , {detailPoint.y_percent}%</div>
            {detailSignage ? (
              <>
                <div><Text type="secondary">标识编码：</Text><Text strong>{detailSignage.code}</Text></div>
                <div><Text type="secondary">名称：</Text>{detailSignage.name}</div>
                <div>
                  <Text type="secondary">分类：</Text>{renderCatTag(detailSignage.category)}
                  <Text type="secondary" style={{ marginLeft: 16 }}>状态：</Text>
                  <Tag color={(STATUS_MAP[detailSignage.status] || { color: 'default' }).color}>
                    {(STATUS_MAP[detailSignage.status] || { label: detailSignage.status }).label}
                  </Tag>
                </div>
                { }
                {!!alertedMap[detailSignage.id]?.length && (
                  <div>
                    <Text type="secondary">预警：</Text>
                    {alertedMap[detailSignage.id].map((a) => (
                      <Tag key={a} color="red" style={{ marginInlineEnd: 4 }}>{a}</Tag>
                    ))}
                  </div>
                )}
                { }
                <div><Text type="secondary">位置：</Text>{locationOf(detailSignage)}</div>
                <div><Text type="secondary">安装时间：</Text>{detailSignage.install_date || '-'}</div>
                <div><Text type="secondary">质保时间：</Text>{detailSignage.warranty_expire || '-'}</div>
                <div>
                  <Text type="secondary">现场安装照片：</Text>
                  <div style={{ marginTop: 8 }}>
                    {detailSignage.installation_photo ? (
                      <SafeImage
                        src={detailSignage.installation_photo}
                        alt="现场安装照片"
                        style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 6 }}
                      />
                    ) : (
                      <Text type="secondary">未上传现场安装照片</Text>
                    )}
                  </div>
                </div>
              </>
            ) : <Text type="secondary">标识信息加载中，或该标识已被删除</Text>}
          </Space>
        )}
      </Modal>
    </PageContainer>
  );
};

export default MarkerEditor;
