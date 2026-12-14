// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维 - 概览
 *
 * 展示全部定时运维作业：执行计划、上次结果、下次执行时间，并支持手动补跑。
 * 数据来源为后端 ops_registry（与调度器共用同一份清单，因此页面列出的即为实际调度的）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App, Button, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  PlayCircleOutlined, ReloadOutlined,
} from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { getAutoOpsJobs, getOpsHealth, runAutoOpsJob } from '../../../api/ops';
import type { AutoOpsJob, OpsHealth } from '../../../types/ops';
import { hasPermission, PERM_SYSTEM_BACKUP } from '../../../utils/permissions';
import { getErrorMessage } from '../../../utils/format';
import { fmtDuration, fmtGiven, fmtUtcToBeijing } from '../../../utils/opsTime';

const { Text, Paragraph } = Typography;
const { useToken } = theme;

// [调整 2026-12-11] 健康等级标记：仅预警/严重上色，正常保持中性（替代原彩色 Tag）
const LevelFlag: React.FC<{ level?: string; label?: string }> = ({ level, label }) => {
  if (!label) return null;
  if (level === 'critical') return <span className="queue__flag">{label}</span>;
  if (level === 'warning') return <span className="queue__flag--warn">{label}</span>;
  return <Text type="secondary">{label}</Text>;
};

// [调整 2026-12-11] 概览主数字：0 值弱化为次级文字（与工作台指标条同口径）
const overviewValue = (v: number | string | undefined) => (
  <span className={(v === 0 || v === '0') ? 'overview__value overview__value--zero' : 'overview__value'}>
    {v ?? '—'}
  </span>
);

const OpsOverviewTab: React.FC = () => {
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { token } = useToken();

  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState<AutoOpsJob[]>([]);
  const [health, setHealth] = useState<OpsHealth | null>(null);
  const [schedulerRunning, setSchedulerRunning] = useState(false);
  const [timezoneNote, setTimezoneNote] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);

  const canRun = hasPermission(user, PERM_SYSTEM_BACKUP);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 两个接口独立取值：健康指标出错不应让作业清单也打不开
      const [overview, healthData] = await Promise.all([
        getAutoOpsJobs(),
        getOpsHealth().catch(() => null),
      ]);
      setJobs(overview.jobs);
      setSchedulerRunning(overview.scheduler_running);
      setTimezoneNote(overview.timezone_note);
      setHealth(healthData);
    } catch (err) {
      message.error(getErrorMessage(err, '加载自动运维信息失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  const doRun = async (job: AutoOpsJob) => {
    setRunningId(job.id);
    try {
      const result = await runAutoOpsJob(job.id);
      message.success(`「${job.name}」执行完成：${result.message}`);
      await load();
    } catch (err) {
      message.error(getErrorMessage(err, `「${job.name}」执行失败`));
      await load();
    } finally {
      setRunningId(null);
    }
  };

  const handleRun = (job: AutoOpsJob) => {
    if (job.confirm) {
      modal.confirm({
        title: `执行「${job.name}」`,
        content: job.confirm,
        okText: '确认执行',
        cancelText: '取消',
        okButtonProps: { danger: true },
        onOk: () => doRun(job),
      });
      return;
    }
    doRun(job);
  };

  const columns: ColumnsType<AutoOpsJob> = [
    {
      title: '运维任务',
      dataIndex: 'name',
      width: '24%',
      render: (_: unknown, row) => (
        <Space direction="vertical" size={2}>
          <Space size={6} wrap>
            <Text strong>{row.name}</Text>
            {!row.enabled && <Tag>已停用</Tag>}
            {row.enabled && !row.scheduled && (
              <Tooltip title="本次启动未注册到调度器（可能注册失败），该任务不会自动执行，请检查启动日志">
                {/* [调整 2026-12-11] 彩色 Tag → 文字警示（仅问题状态上色） */}
                <span className="queue__flag">未注册</span>
              </Tooltip>
            )}
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>{row.description}</Text>
        </Space>
      ),
    },
    {
      title: '执行计划',
      dataIndex: 'schedule_text',
      width: 150,
      render: (value: string, row) => (
        <Space direction="vertical" size={2}>
          <Space size={4} wrap>
            {/* [调整 2026-12-11] 执行计划/自定义标记去色：分类不占状态色 */}
            <Tag>{value}</Tag>
            {row.is_customized && (
              <Tooltip title={`默认：${row.default_schedule_text}`}>
                <Tag>已自定义</Tag>
              </Tooltip>
            )}
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            下次：{fmtGiven(row.next_run_at)}
          </Text>
        </Space>
      ),
    },
    {
      title: '上次执行',
      dataIndex: 'last_run_at',
      render: (_: unknown, row) => {
        if (!row.last_run_at) return <Text type="secondary">本次启动后尚未执行</Text>;
        return (
          <Space direction="vertical" size={2}>
            <Space size={6} wrap>
              <Text>{fmtUtcToBeijing(row.last_run_at)}</Text>
              {/* [调整 2026-12-11] 执行结果去色块：成功中性、失败红字 */}
              {row.last_success ? <Tag>成功</Tag> : <span className="queue__flag">失败</span>}
              <Text type="secondary" style={{ fontSize: 12 }}>
                耗时 {fmtDuration(row.last_duration_ms)}
              </Text>
            </Space>
            {row.last_message && (
              <Text type={row.last_success ? 'secondary' : 'danger'} style={{ fontSize: 12 }}>
                {row.last_message}
              </Text>
            )}
          </Space>
        );
      },
    },
    {
      title: '操作',
      key: 'action',
      // [调整 2026-12-10] 120 → 164：「立即执行 / 刷新」两个带图标按钮实测需 154~162px
      width: 164,
      align: 'right',
      render: (_: unknown, row) => (
        <Button
          size="small"
          type="primary"
          ghost
          icon={<PlayCircleOutlined />}
          loading={runningId === row.id}
          disabled={!canRun || (runningId !== null && runningId !== row.id)}
          onClick={() => handleRun(row)}
        >
          立即执行
        </Button>
      ),
    },
  ];

  // 按分类分组：运维人员按"这是清理还是巡检"找任务，比一张长表直观
  const grouped = Array.from(
    jobs.reduce((map, job) => {
      const list = map.get(job.category_label) || [];
      list.push(job);
      map.set(job.category_label, list);
      return map;
    }, new Map<string, AutoOpsJob[]>()),
  );

  const diskUsed = health ? Math.min(100, Math.max(0, health.disk_used_pct)) : 0;

  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: token.marginMD }}
        message="这些任务由系统在后台按计划自动执行；本页可查看执行结果并手动补跑"
        description={(
          <>
            所有时间均为<Text strong>北京时间</Text>（{timezoneNote || '调度器时区固定 +08:00'}）。
            手动执行与定时执行调用<Text strong>同一个入口</Text>，因此结果会一并更新到「上次执行」。
            「数据库恢复」不在此页 —— 恢复会覆盖生产库，请前往「数据管理」操作。
            {!schedulerRunning && (
              <Text type="danger" style={{ display: 'block', marginTop: 4 }}>
                当前调度器未运行，所有自动任务都不会自动执行，请检查服务启动日志。
              </Text>
            )}
          </>
        )}
      />

      {/* [调整 2026-12-11] 四个指标小卡 → 一块「运行状态」面板 + 概览指标条（与工作台指标条同节奏） */}
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">运行状态</span>
          <div className="panel__actions">
            <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
          </div>
        </div>
        <div className="panel__body">
          <div className="overview">
            <div className="overview__group">
              <div className="overview__item">
                <span className="overview__label">数据库大小（MB）</span>
                {overviewValue(health?.db_size_mb)}
                <p className="overview__hint">
                  {health && <LevelFlag level={health.db_level} label={health.db_level_label} />}{' '}
                  超过 500MB 预警、1000MB 严重
                </p>
              </div>
              <div className="overview__item">
                <span className="overview__label">WAL 文件（MB）</span>
                {overviewValue(health?.wal_size_mb)}
                <p className="overview__hint">超过 {health?.wal_threshold_mb ?? 50}MB 会自动合并回收</p>
              </div>
              <div className="overview__item">
                <span className="overview__label">磁盘可用（GB）</span>
                {overviewValue(health?.disk_free_gb)}
                <p className="overview__hint">
                  共 {health?.disk_total_gb ?? '—'} GB · 已用 {diskUsed}%
                  {health && <> · <LevelFlag level={health.disk_level} label={health.disk_level_label} /></>}
                </p>
              </div>
              <div className="overview__item">
                <span className="overview__label">数据库备份（份）</span>
                {overviewValue(health?.backup_count)}
                <p className="overview__hint">
                  保留 {health?.backup_retention_days ?? '—'} 天 · 最近：{fmtGiven(health?.last_backup_at)}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {grouped.length === 0 && !loading && (
        <section className="panel">
          <div className="panel__empty panel__empty--compact">暂无可展示的运维任务</div>
        </section>
      )}

      <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
        {/* [调整 2026-12-11] 分类小卡 → panel：栏头=分类+项数，表格贴边 */}
        {grouped.map(([categoryLabel, list]) => (
          <section className="panel" key={categoryLabel}>
            <div className="panel__head">
              <span className="panel__title">{categoryLabel}（{list.length} 项）</span>
            </div>
            <div className="panel__body panel__body--flush">
              <Table<AutoOpsJob>
                rowKey="id"
                size="small"
                columns={columns}
                dataSource={list}
                loading={loading}
                pagination={false}
              />
            </div>
          </section>
        ))}
      </Space>

      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: token.marginMD }}>
        说明：标记为「未注册」的任务本次启动未能挂载到调度器（通常是模块加载失败），不会自动执行，
        但不影响其他任务与手动补跑；标记为「已停用」的任务是按你的配置主动关闭的。
      </Paragraph>
    </>
  );
};

export default OpsOverviewTab;
