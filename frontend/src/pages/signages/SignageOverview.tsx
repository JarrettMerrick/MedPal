// [新增 2026-09-09] 标识总览页（点击「标识标牌」进入）：
// KPI 指标 / 维修概况 / 最近动态
// [调整 2026-10-17] 按需求下线「标识状态分布」「分类分布（Top10）」「巡检提交量趋势」
// [调整 2026-10-20] 下线「楼栋分布（Top10）」，本页不再使用 recharts
// [改造 2026-12-11] 版面重构（数据与轮询逻辑未变）：
//   - 4 张 KPI 卡片 → 一条「概览」面板（与工作台同一套指标语言）；
//   - 卡片中的硬编码色值（#2F9E64 / #DC2626）→ 语义变量，只有"待处理异常 > 0"才上危险色；
//   - 维修概况的蓝/青标签 → 一行弱化文字；
//   - 三栏动态列表统一进面板，状态由彩底标签改为文字。
// 实时更新：60 秒轮询（页面不可见时跳过）+ 手动刷新 + 最后更新时间
import React, { useCallback, useEffect, useState } from 'react';
// [修复 2026-09-17] 移除静态 message：改用 App.useApp() 实例（静态方法无法消费动态主题）
import { App, Button, Spin, Empty, List } from 'antd';
import {
  ReloadOutlined, MobileOutlined, ApartmentOutlined, TagsOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { getSignageOverview } from '../../api/signage';
import type { SignageOverviewData } from '../../api/signage';
import { hasPermission, PERM_SIGNAGE_MARKER, PERM_SIGNAGE_INSPECTION } from '../../utils/permissions';
import { useAuth } from '../../contexts/AuthContext';
import { formatDateTimeStandard } from '../../utils/time';
// [新增 2026-12-11] 巡检提交人按「姓名（工号）」展示
import { formatPersonLabel } from '../../utils/person';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const POLL_INTERVAL_MS = 60_000;

/** 概览中的主数字：标签在上、数值在下；可点击的指标整块响应 */
interface KpiProps {
  label: string;
  value: number;
  danger?: boolean;
  onClick?: () => void;
}

const Kpi: React.FC<KpiProps> = ({ label, value, danger, onClick }) => (
  <div
    className="overview__item"
    style={onClick ? { cursor: 'pointer' } : undefined}
    role={onClick ? 'link' : undefined}
    tabIndex={onClick ? 0 : undefined}
    onClick={onClick}
    onKeyDown={onClick
      ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }
      : undefined}
  >
    <span className="overview__label">{label}</span>
    <span className={`overview__value${danger ? ' overview__value--danger' : ''}`}>{value}</span>
  </div>
);

const SignageOverview: React.FC = () => {
  // [修复 2026-09-17] 从 App context 获取 message：与全局主题、国际化保持一致
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [data, setData] = useState<SignageOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string>('');

  // 拉取总览聚合数据
  const fetchOverview = useCallback(async () => {
    try {
      const r = await getSignageOverview();
      setData(r);
      setUpdatedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch {
      message.error('获取标识总览数据失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { fetchOverview(); }, [fetchOverview]);

  // [需求] 60 秒轮询自动刷新；页面不可见时跳过请求
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') fetchOverview();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [fetchOverview]);

  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: '80px 0' }}>
        <Spin size="large" />
      </div>
    );
  }

  if (!data) return <Empty description="暂无标识总览数据" />;

  const { kpi, repair_summary } = data;
  const abnormal = kpi.damaged + kpi.severely_damaged;

  return (
    <PageContainer>
      <PageHeader
        title="标识总览"
        extra={(
          <div className="section__actions">
            <Button icon={<ReloadOutlined />} onClick={fetchOverview}>刷新</Button>
            {hasPermission(user, PERM_SIGNAGE_MARKER) && (
              <Button icon={<ApartmentOutlined />} onClick={() => navigate('/signage-floorplan')}>标识标记</Button>
            )}
            {hasPermission(user, PERM_SIGNAGE_INSPECTION) && (
              <Button icon={<MobileOutlined />} onClick={() => navigate('/signage-mobile')}>标识巡检</Button>
            )}
          </div>
        )}
      />

      <p className="page-hint">
        数据每 60 秒自动刷新{updatedAt ? ` · 最后更新 ${updatedAt}` : ''}
      </p>

      {/* 概览：四个指标一条线排开，点击进入对应列表 */}
      <section className="panel">
        <div className="panel__body">
          <div className="overview">
            <div className="overview__group">
              <Kpi label="标识总数" value={kpi.total} onClick={() => navigate('/signages')} />
            </div>
            <div className="overview__group">
              <Kpi label="正常" value={kpi.normal} onClick={() => navigate('/signages')} />
              <Kpi
                label="待处理异常"
                value={abnormal}
                danger={abnormal > 0}
                onClick={() => navigate('/signage-repairs')}
              />
              <Kpi
                label="维修处理中"
                value={kpi.repair_in_progress}
                onClick={() => navigate('/signage-repairs')}
              />
            </div>
          </div>
        </div>
      </section>

      {/* 维修概况 */}
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">维修概况</span>
        </div>
        <div className="panel__body">
          <div className="overview">
            <div className="overview__group">
              <Kpi label="本月发起维修" value={repair_summary.month_started} />
              <Kpi label="本月完成维修" value={repair_summary.month_completed} />
              <Kpi label="维修处理中" value={repair_summary.in_progress} />
              <Kpi label="平均维修时长（小时）" value={repair_summary.avg_hours} />
            </div>
          </div>
        </div>
        <div className="panel__foot">
          供应商维修 {repair_summary.party_vendor} 次 · 工程部维修 {repair_summary.party_engineering} 次
        </div>
      </section>

      {/* 最近动态：维修 / 巡检 / 预警 */}
      <div className="signage-recent">
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">最近维修</span>
          </div>
          <div className="panel__body">
            <List
              size="small"
              dataSource={data.recent_repairs}
              locale={{ emptyText: '暂无维修记录' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer', paddingInline: 0 }}
                  onClick={() => navigate(`/signages/${item.signage_id}`)}
                >
                  <List.Item.Meta
                    title={(
                      <span style={{ fontSize: 13 }}>
                        <span className="task-seq">{item.code}</span> {item.name}
                      </span>
                    )}
                    description={(
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        {item.party_label}{item.supplier_name ? `（${item.supplier_name}）` : ''}
                        {' · '}{item.started_at ? formatDateTimeStandard(item.started_at) : '-'}
                      </span>
                    )}
                  />
                  <span className={item.status === 'completed' ? 'queue__meta' : 'queue__flag--warn'}>
                    {item.status === 'completed' ? '已完成' : '处理中'}
                  </span>
                </List.Item>
              )}
            />
          </div>
        </section>

        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">最近巡检</span>
          </div>
          <div className="panel__body">
            <List
              size="small"
              dataSource={data.recent_inspections}
              locale={{ emptyText: '暂无巡检记录' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer', paddingInline: 0 }}
                  onClick={() => navigate(`/signages/${item.signage_id}`)}
                >
                  <List.Item.Meta
                    title={(
                      <span style={{ fontSize: 13 }}>
                        <span className="task-seq">{item.code}</span> {item.name}
                      </span>
                    )}
                    description={(
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        {item.result_label} · {formatPersonLabel(item.inspector_name, item.inspector, '未知')}
                        {' · '}{item.created_at ? formatDateTimeStandard(item.created_at) : '-'}
                      </span>
                    )}
                  />
                </List.Item>
              )}
            />
          </div>
        </section>

        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">最新预警</span>
          </div>
          <div className="panel__body">
            <List
              size="small"
              dataSource={data.recent_alerts}
              locale={{ emptyText: '暂无预警' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer', paddingInline: 0 }}
                  onClick={() => navigate(`/signages/${item.id}`)}
                >
                  <List.Item.Meta
                    avatar={<TagsOutlined style={{ color: 'var(--text-3)' }} />}
                    title={(
                      <span style={{ fontSize: 13 }}>
                        <span className="task-seq">{item.code}</span> {item.name}
                      </span>
                    )}
                    description={(
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{item.type} · {item.info}</span>
                    )}
                  />
                </List.Item>
              )}
            />
          </div>
        </section>
      </div>
    </PageContainer>
  );
};

export default SignageOverview;
