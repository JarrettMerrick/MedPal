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
  Alert, App, Button, Card, Col, Empty, Progress, Row, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  DatabaseOutlined, HddOutlined, PlayCircleOutlined, ReloadOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { getAutoOpsJobs, getOpsHealth, runAutoOpsJob } from '../../../api/ops';
import type { AutoOpsJob, OpsHealth } from '../../../types/ops';
import { hasPermission, PERM_SYSTEM_BACKUP } from '../../../utils/permissions';
import { getErrorMessage } from '../../../utils/format';
import { fmtDuration, fmtGiven, fmtUtcToBeijing } from '../../../utils/opsTime';

const { Text, Paragraph } = Typography;
const { useToken } = theme;

const LEVEL_COLORS: Record<string, string> = { normal: 'green', warning: 'orange', critical: 'red' };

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
                <Tag color="red">未注册</Tag>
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
            <Tag color="blue">{value}</Tag>
            {row.is_customized && (
              <Tooltip title={`默认：${row.default_schedule_text}`}>
                <Tag color="purple">已自定义</Tag>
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
              <Tag color={row.last_success ? 'green' : 'red'}>
                {row.last_success ? '成功' : '失败'}
              </Tag>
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
  const diskColor = health?.disk_level === 'critical'
    ? '#cf1322' : health?.disk_level === 'warning' ? '#d46b08' : '#389e0d';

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

      <Space style={{ marginBottom: token.marginMD }}>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
      </Space>

      <Row gutter={[token.marginMD, token.marginMD]} style={{ marginBottom: token.marginMD }}>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Space direction="vertical" size={2} style={{ width: '100%' }}>
              <Text type="secondary"><DatabaseOutlined /> 数据库大小</Text>
              <Space size={6}>
                <Text strong style={{ fontSize: 20 }}>{health?.db_size_mb ?? '—'}</Text>
                <Text type="secondary">MB</Text>
                {health && <Tag color={LEVEL_COLORS[health.db_level]}>{health.db_level_label}</Tag>}
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>超过 500MB 预警、1000MB 严重</Text>
            </Space>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Space direction="vertical" size={2} style={{ width: '100%' }}>
              <Text type="secondary"><ThunderboltOutlined /> WAL 文件</Text>
              <Space size={6}>
                <Text strong style={{ fontSize: 20 }}>{health?.wal_size_mb ?? '—'}</Text>
                <Text type="secondary">MB</Text>
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                超过 {health?.wal_threshold_mb ?? 50}MB 会自动合并回收
              </Text>
            </Space>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Space direction="vertical" size={2} style={{ width: '100%' }}>
              <Text type="secondary"><HddOutlined /> 磁盘可用</Text>
              <Space size={6}>
                <Text strong style={{ fontSize: 20 }}>{health?.disk_free_gb ?? '—'}</Text>
                <Text type="secondary">GB / {health?.disk_total_gb ?? '—'} GB</Text>
              </Space>
              <Progress percent={diskUsed} size="small" strokeColor={diskColor}
                format={(p) => `已用 ${p}%`} />
            </Space>
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Space direction="vertical" size={2} style={{ width: '100%' }}>
              <Text type="secondary">💾 数据库备份</Text>
              <Space size={6}>
                <Text strong style={{ fontSize: 20 }}>{health?.backup_count ?? '—'}</Text>
                <Text type="secondary">份（保留 {health?.backup_retention_days ?? '—'} 天）</Text>
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                最近：{fmtGiven(health?.last_backup_at)}
              </Text>
            </Space>
          </Card>
        </Col>
      </Row>

      {grouped.length === 0 && !loading && (
        <Card><Empty description="暂无可展示的运维任务" /></Card>
      )}

      <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
        {grouped.map(([categoryLabel, list]) => (
          <Card key={categoryLabel} size="small" title={`${categoryLabel}（${list.length} 项）`}>
            <Table<AutoOpsJob>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={list}
              loading={loading}
              pagination={false}
            />
          </Card>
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
