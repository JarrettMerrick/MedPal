// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维 - 运维台账（保留一年）
 *
 * 所有运维操作（定时执行、手动补跑、清理流程的每一步、计划修改）都会留一条记录，
 * 保留一年后由系统自动清理。与「审计日志」的区别：
 * - 审计日志回答"谁动了系统"（全局敏感操作，保留 90 天）；
 * - 运维台账回答"运维任务跑得怎么样、清理了哪些文件"（保留一年，可按作业/来源/结果检索）。
 *
 * 时间均为北京时间展示；展开行可查看当时的详细参数（如清理批次、拦截路径等）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App, Button, Input, Select, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { getOpsHistory, getOpsHistoryOptions } from '../../../api/ops';
import type { OpsHistoryFilterOptions, OpsHistoryRow } from '../../../types/ops';
import { getErrorMessage } from '../../../utils/format';
import { fmtDuration, fmtUtcToBeijing } from '../../../utils/opsTime';

const { Text, Paragraph } = Typography;
const { useToken } = theme;

const PAGE_SIZE = 20;

/** 操作类型 → 中文（定时/手动执行作业的 action 为作业 id，另行按作业清单映射） */
const ACTION_LABELS: Record<string, string> = {
  ops_manual_run: '手动执行作业',
  ops_schedule_update: '修改执行计划',
  ops_schedule_reset: '恢复默认执行计划',
  orphan_scan: '扫描孤儿文件',
  orphan_exclude: '排除候选',
  orphan_mark: '标记待清理',
  orphan_unmark: '撤销标记',
  orphan_execute: '执行清理（移入回收站）',
  orphan_restore: '回滚清理',
  orphan_purge: '彻底删除（回收站到期）',
  orphan_purge_notice: '彻底删除前提醒',
};

// [调整 2026-12-11] 来源彩色映射移除：来源是分类不占状态色，统一中性 Tag

const DAY_OPTIONS = [
  { value: 1, label: '最近 24 小时' },
  { value: 7, label: '最近 7 天' },
  { value: 30, label: '最近 30 天' },
  { value: 90, label: '最近 90 天' },
  { value: 365, label: '最近一年' },
];

interface HistoryFilters {
  source?: string;
  action?: string;
  success?: boolean;
  days?: number;
  keyword?: string;
}

const OpsHistoryTab: React.FC = () => {
  const { message } = App.useApp();
  const { token } = useToken();

  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<OpsHistoryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<HistoryFilters>({ days: 30 });
  const [retentionDays, setRetentionDays] = useState(365);
  const [filterOptions, setFilterOptions] = useState<OpsHistoryFilterOptions | null>(null);

  const jobNameById = useMemo(
    () => new Map((filterOptions?.jobs || []).map((j) => [j.value, j.label])),
    [filterOptions],
  );

  const load = useCallback(async (nextPage: number, nextFilters: HistoryFilters) => {
    setLoading(true);
    try {
      const data = await getOpsHistory({
        page: nextPage,
        page_size: PAGE_SIZE,
        source: nextFilters.source,
        action: nextFilters.action,
        success: nextFilters.success,
        keyword: nextFilters.keyword,
        days: nextFilters.days,
      });
      setRows(data.items);
      setTotal(data.total);
      setRetentionDays(data.retention_days);
      setPage(nextPage);
      setFilters(nextFilters);
    } catch (err) {
      message.error(getErrorMessage(err, '加载运维台账失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { void load(1, { days: 30 }); }, [load]);

  // 筛选项（来源 / 作业清单）：加载失败不影响台账本身的查询
  useEffect(() => {
    getOpsHistoryOptions()
      .then(setFilterOptions)
      .catch(() => setFilterOptions(null));
  }, []);

  const columns: ColumnsType<OpsHistoryRow> = [
    {
      title: '时间',
      dataIndex: 'created_at',
      width: 165,
      render: (value: string | null) => (
        <Text style={{ fontSize: 12 }}>{fmtUtcToBeijing(value)}</Text>
      ),
    },
    {
      title: '来源',
      dataIndex: 'source_label',
      width: 90,
      render: (value: string) => <Tag>{value}</Tag>,
    },
    {
      title: '操作',
      dataIndex: 'action',
      width: 190,
      render: (value: string) => (
        <Text style={{ fontSize: 12 }}>
          {ACTION_LABELS[value] ?? jobNameById.get(value) ?? value}
        </Text>
      ),
    },
    {
      title: '结果',
      dataIndex: 'success',
      width: 80,
      // [调整 2026-12-11] 执行结果去色块：成功中性、失败红字（仅问题状态上色）
      render: (value: boolean) => (
        value ? <Tag>成功</Tag> : <span className="queue__flag">失败</span>
      ),
    },
    {
      title: '执行人',
      dataIndex: 'operator',
      width: 110,
      render: (value: string | null) => <Text style={{ fontSize: 12 }}>{value || '—'}</Text>,
    },
    {
      title: '摘要',
      dataIndex: 'summary',
      ellipsis: true,
      render: (value: string) => (
        <Tooltip title={value}>
          <Text style={{ fontSize: 12 }}>{value || '—'}</Text>
        </Tooltip>
      ),
    },
    {
      title: '耗时',
      dataIndex: 'duration_ms',
      width: 90,
      render: (value: number | null) => (
        <Text style={{ fontSize: 12 }}>{fmtDuration(value)}</Text>
      ),
    },
  ];

  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: token.marginMD }}
        message={`运维台账保留 ${retentionDays} 天，覆盖定时执行、手动补跑、清理流程与计划修改`}
        description="与「审计日志」不同：审计日志记录谁动了系统（保留 90 天）；本台账记录运维任务执行与文件清理的完整过程，失败记录也在此留档。"
      />

      {/* [调整 2026-12-11] 筛选行改用全局 .filters；表格包进 panel（贴边） */}
      <div className="filters">
        <Select
          allowClear
          placeholder="来源"
          style={{ width: 130 }}
          value={filters.source}
          options={filterOptions?.sources ?? []}
          onChange={(value) => load(1, { ...filters, source: value })}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="运维作业"
          style={{ width: 200 }}
          value={filters.action}
          options={filterOptions?.jobs ?? []}
          onChange={(value) => load(1, { ...filters, action: value })}
        />
        <Select
          allowClear
          placeholder="结果"
          style={{ width: 110 }}
          value={filters.success}
          options={[{ value: true, label: '成功' }, { value: false, label: '失败' }]}
          onChange={(value) => load(1, { ...filters, success: value })}
        />
        <Select
          style={{ width: 140 }}
          value={filters.days}
          options={DAY_OPTIONS}
          onChange={(value) => load(1, { ...filters, days: value })}
        />
        <Input.Search
          allowClear
          placeholder="摘要 / 执行人 / 操作"
          style={{ width: 240 }}
          enterButton={<SearchOutlined />}
          onSearch={(value) => load(1, { ...filters, keyword: value || undefined })}
        />
        <Button icon={<ReloadOutlined />} onClick={() => load(page, filters)} loading={loading}>
          刷新
        </Button>
        <Button
          type="link"
          onClick={() => load(1, { days: 30 })}
        >
          重置筛选
        </Button>
      </div>

      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">运维台账</span>
        </div>
        <div className="panel__body panel__body--flush">
      <Table<OpsHistoryRow>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        expandable={{
          rowExpandable: (row) => Boolean(row.detail),
          expandedRowRender: (row) => (
            <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              {JSON.stringify(row.detail, null, 2)}
            </pre>
          ),
        }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (t) => `共 ${t} 条记录`,
          onChange: (p) => load(p, filters),
        }}
      />
        </div>
      </section>

      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: token.marginMD }}>
        说明：展开任意一行可查看当时的详细参数（清理批次、拦截路径、耗时等）；
        台账写不进去不会影响业务本身（记录失败只记服务日志），因此极端情况下可能缺少个别记录。
      </Paragraph>
    </>
  );
};

export default OpsHistoryTab;
