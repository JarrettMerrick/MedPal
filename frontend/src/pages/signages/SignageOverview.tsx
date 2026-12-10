// [新增 2026-09-09] 标识总览页（点击「标识标牌」进入）：
// KPI 指标卡 / 维修概况 / 最近动态（分布类图表已按需求全部下线）
// [调整 2026-10-17] 按需求下线「标识状态分布」「分类分布（Top10）」「巡检提交量趋势」
// [调整 2026-10-20] 下线「楼栋分布（Top10）」，本页不再使用 recharts
// 实时更新：60 秒轮询（页面不可见时跳过）+ 手动刷新 + 最后更新时间
import React, { useCallback, useEffect, useState } from 'react';
// [修复 2026-09-17] 移除静态 message：改用 App.useApp() 实例（静态方法无法消费动态主题）
import {
  App, Card, Row, Col, Statistic, Button, Spin, Empty, Tag, List, Space, Typography,
} from 'antd';
import {
  ReloadOutlined, MobileOutlined, ApartmentOutlined, ToolOutlined, TagsOutlined,
} from '@ant-design/icons';
// [删除 2026-10-20] recharts 依赖整体移除：楼栋分布下线后，本页已无任何图表
import { useNavigate } from 'react-router-dom';
import { getSignageOverview } from '../../api/signage';
import type { SignageOverviewData } from '../../api/signage';
// [调整 2026-09-17] 移除 PERM_SIGNAGE_ALERT（「标识预警」入口已下线）
import { hasPermission, PERM_SIGNAGE_MARKER, PERM_SIGNAGE_INSPECTION } from '../../utils/permissions';
import { useAuth } from '../../contexts/AuthContext';
import { formatDateTimeStandard } from '../../utils/time';

const { Text, Title } = Typography;

// [删除 2026-10-20] PIE_COLORS / 图表配色常量随全部图表下线一并移除
const POLL_INTERVAL_MS = 60_000;

const SignageOverview: React.FC = () => {
  // [修复 2026-09-17] 从 App context 获取 message：与全局主题、国际化保持一致
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [data, setData] = useState<SignageOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string>('');
  // [调整 2026-10-17] 分布图表只保留「楼栋分布」，
  // 状态分布 / 分类分布 / 院区分布 / 巡检趋势均已按需求下线，故不再有维度切换状态。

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

  // KPI 卡片（点击跳转对应页面）
  // [改造 2026-09-21] 由 5 个收敛为 4 个，并改用 lg={6}（一行正好 4 个）。
  //
  // 原实现有 5 个卡片却沿用 lg={3}（8 列栅格）—— 一行只占 5/8，**右侧空出 3/8 空白**，
  // 这是页面"不整齐"最直观的来源：2026-09-17 删掉 3 个 KPI 时，栅格没有跟着调整。
  //
  // 数量定为 4 个，依据同类产品的通行做法：
  //   · Ant Design Pro「分析页」= 4 个指标卡（lg={6}，一行铺满）
  //   · Datadog 仪表盘的「黄金四指标」范式 = 4 个
  //   · Grafana stat 面板普遍控制在 3~5 个
  //
  // 「轻微破损 / 严重损坏」合并为「待处理异常」：两者的共同点都是"需要发起维修"，
  // 分开陈列只会让两个数字互相争夺注意力；合并后语义更明确（= 待办量）。
  const kpiCards: { title: string; value: number; color: string; onClick?: () => void }[] = [
    { title: '标识总数', value: kpi.total, color: 'var(--text-1)', onClick: () => navigate('/signages') },
    { title: '正常', value: kpi.normal, color: '#2F9E64', onClick: () => navigate('/signages') },
    {
      title: '待处理异常',
      value: kpi.damaged + kpi.severely_damaged,
      color: '#DC2626',
      onClick: () => navigate('/signage-repairs'),
    },
    // [调整 2026-09-21] 色值 #1677FF（Ant Design 默认蓝）→ 品牌青蓝：
    // 原色与本系统主色系无关，是页面配色杂乱的来源之一
    { title: '维修处理中', value: kpi.repair_in_progress, color: 'var(--accent)', onClick: () => navigate('/signage-repairs') },
    // [删除 2026-09-17] 按需求移除「已拆除」KPI（总览不再展示已拆除标识）
    // [删除 2026-09-17] 移除「巡检临期(7天内)」「巡检已超期」KPI：
    // 「标识预警」页已下线，这两项预警口径无对应页面可跳转
  ];

  // [删除 2026-10-17] statusPie 已随「标识状态分布」图表一并下线

  return (
    <div style={{ padding: 16 }}>
      {/* 页头：手动刷新 + 最后更新时间 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <Title level={4} style={{ margin: 0 }}>标识总览</Title>
        <Text type="secondary">数据每 60 秒自动刷新{updatedAt ? ` · 最后更新 ${updatedAt}` : ''}</Text>
        <Button size="small" icon={<ReloadOutlined />} onClick={fetchOverview}>刷新</Button>
        <Space style={{ marginLeft: 'auto' }} wrap>
          {hasPermission(user, PERM_SIGNAGE_MARKER) && (
            <Button size="small" icon={<ApartmentOutlined />} onClick={() => navigate('/signage-floorplan')}>标识标记</Button>
          )}
          {hasPermission(user, PERM_SIGNAGE_INSPECTION) && (
            <Button size="small" icon={<MobileOutlined />} onClick={() => navigate('/signage-mobile')}>标识巡检</Button>
          )}
          {/* [删除 2026-09-17] 移除「标识预警」入口：「标识预警」页已下线，能力并入「标识维修」 */}
        </Space>
      </div>

      {/* KPI 指标卡 */}
      {/* [改造 2026-09-21] 栅格 lg={3} → lg={6}：4 个卡片正好铺满一行，消除右侧 3/8 空白。
          间距 12 → 16 与全站卡片间距标准一致；数字 20px → 24px（KPI 的首要职责是"一眼读清数值"）。 */}
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        {kpiCards.map((c) => (
          <Col key={c.title} xs={12} md={6}>
            <Card
              hoverable
              onClick={c.onClick}
              styles={{ body: { padding: 16 } }}
            >
              <Statistic
                title={<span style={{ fontSize: 12 }}>{c.title}</span>}
                value={c.value}
                valueStyle={{ color: c.color, fontSize: 24 }}
              />
            </Card>
          </Col>
        ))}
      </Row>

      {/* [删除 2026-10-20] 按需求下线「楼栋分布（Top10）」卡片：
          分布类图表至此全部移除，页面只保留 KPI、维修概况与最近动态；
          recharts 依赖与 data.building_top 的渲染也一并移除（接口字段保留，不影响后端）。 */}

      {/* 维修概况 */}
      <Card title="维修概况" style={{ marginBottom: 16 }}>
        <Row gutter={[16, 16]}>
          <Col xs={12} md={6}><Statistic title="本月发起维修" value={repair_summary.month_started} /></Col>
          <Col xs={12} md={6}><Statistic title="本月完成维修" value={repair_summary.month_completed} /></Col>
          {/* [调整 2026-09-21] 色值 #1677FF（Ant Design 默认蓝）→ 品牌青蓝 */}
          <Col xs={12} md={6}><Statistic title="维修处理中" value={repair_summary.in_progress} valueStyle={{ color: 'var(--accent)' }} /></Col>
          <Col xs={12} md={6}><Statistic title="平均维修时长(小时)" value={repair_summary.avg_hours} /></Col>
        </Row>
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Tag icon={<ToolOutlined />} color="blue">供应商维修 {repair_summary.party_vendor} 次</Tag>
          <Tag icon={<ToolOutlined />} color="cyan">工程部维修 {repair_summary.party_engineering} 次</Tag>
        </div>
      </Card>

      {/* [删除 2026-10-17] 按需求下线「巡检提交量趋势」图表及其日期区间筛选 */}

      {/* 最近动态：维修 / 巡检 / 预警 */}
      {/* [改造 2026-09-21] 三栏宽度由 8/8/8 调整为 7/7/10：
          「最新预警」是本页唯一**可操作**的信息（点进去能处理），
          原先它与两个只读动态流等宽、视觉权重相同，重要信息被埋没。
          加宽后它在三栏中明显更醒目，形成"数据 → 行动"的收尾。
          （若要进一步把它提到最前，需要调整三个 Card 的顺序，改动更大，可按需再做。） */}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={7}>
          <Card title="最近维修" size="small">
            <List
              size="small"
              dataSource={data.recent_repairs}
              locale={{ emptyText: '暂无维修记录' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer' }}
                  onClick={() => navigate(`/signages/${item.signage_id}`)}
                >
                  <List.Item.Meta
                    title={<span style={{ fontSize: 13 }}>{item.code} {item.name}</span>}
                    description={
                      <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                        {item.party_label}{item.supplier_name ? `（${item.supplier_name}）` : ''}
                        {' · '}{item.started_at ? formatDateTimeStandard(item.started_at) : '-'}
                      </span>
                    }
                  />
                  <Tag color={item.status === 'completed' ? 'green' : 'processing'}>
                    {item.status === 'completed' ? '已完成' : '处理中'}
                  </Tag>
                </List.Item>
              )}
            />
          </Card>
        </Col>
        <Col xs={24} lg={7}>
          <Card title="最近巡检" size="small">
            <List
              size="small"
              dataSource={data.recent_inspections}
              locale={{ emptyText: '暂无巡检记录' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer' }}
                  onClick={() => navigate(`/signages/${item.signage_id}`)}
                >
                  <List.Item.Meta
                    title={<span style={{ fontSize: 13 }}>{item.code} {item.name}</span>}
                    description={
                      <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                        {item.result_label} · {item.inspector || '未知'}
                        {' · '}{item.created_at ? formatDateTimeStandard(item.created_at) : '-'}
                      </span>
                    }
                  />
                </List.Item>
              )}
            />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="最新预警" size="small">
            <List
              size="small"
              dataSource={data.recent_alerts}
              locale={{ emptyText: '暂无预警' }}
              renderItem={(item) => (
                <List.Item
                  style={{ cursor: 'pointer' }}
                  onClick={() => navigate(`/signages/${item.id}`)}
                >
                  <List.Item.Meta
                    avatar={<TagsOutlined />}
                    title={<span style={{ fontSize: 13 }}>{item.code} {item.name}</span>}
                    description={<span style={{ fontSize: 12, color: 'var(--text-2)' }}>{item.type} · {item.info}</span>}
                  />
                </List.Item>
              )}
            />
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default SignageOverview;
