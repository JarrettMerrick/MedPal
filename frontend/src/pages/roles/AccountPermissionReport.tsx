// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 账号权限现状盘点 — 角色治理前的基线快照（只读）。
 * [新增 2026-11-02] 逐账号展示实际生效的角色、权限点、数据范围、
 * 外网账号对照与异常项，并支持导出 CSV 供线下核对。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Modal, Table, Button, Tag, Space, Typography, Alert, Row, Col, Statistic } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { getAccountPermissionReport } from '../../api/roles';
import type { AccountPermissionItem, AccountPermissionReport } from '../../types/role';

const { Text } = Typography;

/** CSV 列定义：与后端报告字段一一对应 */
const CSV_HEADERS: { key: keyof AccountPermissionItem; title: string }[] = [
  { key: 'employee_id', title: '工号' },
  { key: 'name', title: '姓名' },
  { key: 'department', title: '科室' },
  { key: 'primary_role', title: '主角色' },
  { key: 'permission_count', title: '权限点数' },
  { key: 'department_scope_label', title: '科室范围' },
  { key: 'portal_username', title: '外网账号' },
  { key: 'portal_roles', title: '公网角色' },
  { key: 'issue_labels', title: '异常项' },
];

/** 拼接 CSV 单元格：含逗号/引号/换行时按 RFC4180 加引号转义 */
const csvCell = (value: unknown): string => {
  const text = Array.isArray(value) ? value.join('、') : String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** 生成并下载 CSV（带 UTF-8 BOM，Excel 打开中文不乱码） */
const downloadCsv = (items: AccountPermissionItem[]): void => {
  const header = CSV_HEADERS.map(col => csvCell(col.title)).join(',');
  const rows = items.map(item => CSV_HEADERS.map(col => csvCell(item[col.key])).join(','));
  const blob = new Blob([`\uFEFF${[header, ...rows].join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `账号权限现状_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
};

/** 异常项配色：无异常为绿色，有异常为红色 */
const issueTag = (labels: string[]): React.ReactNode =>
  labels.length
    ? labels.map(label => <Tag key={label} color="red">{label}</Tag>)
    : <Tag color="green">正常</Tag>;

const AccountPermissionReportView: React.FC = () => {
  const [data, setData] = useState<AccountPermissionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await getAccountPermissionReport());
    } catch {
      setError('账号权限现状加载失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const issueTotal = data
    ? Object.values(data.summary.issue_counts).reduce((sum, n) => sum + n, 0)
    : 0;

  const columns = [
    { title: '工号', dataIndex: 'employee_id', width: 90 },
    { title: '姓名', dataIndex: 'name', width: 90 },
    { title: '科室', dataIndex: 'department', width: 110, render: (v: string) => v || '-' },
    {
      title: '主角色', dataIndex: 'primary_role', width: 120,
      render: (v: string) => <Tag color="blue">{v || '-'}</Tag>,
    },
    {
      title: '生效角色', dataIndex: 'role_display_names', width: 190,
      render: (v: string[]) => (v.length ? v.map(name => <Tag key={name}>{name}</Tag>) : '-'),
    },
    { title: '权限点数', dataIndex: 'permission_count', width: 90 },
    { title: '科室范围', dataIndex: 'department_scope_label', width: 100 },
    {
      title: '外网账号', dataIndex: 'portal_username', width: 140,
      render: (v: string, row: AccountPermissionItem) => (v
        ? <Space size={4}>
            <Text>{v}</Text>
            <Tag color={row.portal_active ? 'green' : 'default'}>
              {row.portal_active ? '启用' : '停用'}
            </Tag>
          </Space>
        : <Text type="secondary">无</Text>),
    },
    {
      title: '异常项', dataIndex: 'issue_labels', width: 280,
      render: (v: string[]) => issueTag(v),
    },
  ];

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {error && <Alert type="error" message={error} showIcon />}
      <Row gutter={12}>
        <Col span={6}><Statistic title="账号总数" value={data?.summary.total ?? 0} /></Col>
        <Col span={6}><Statistic title="配置异常项" value={issueTotal} valueStyle={{ color: issueTotal ? '#cf1322' : undefined }} /></Col>
        <Col span={6}><Statistic title="已开通外网账号" value={data?.summary.with_portal_account ?? 0} /></Col>
        <Col span={6}><Statistic title="已停用账号" value={data?.summary.inactive ?? 0} /></Col>
      </Row>
      <Space>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
        <Button
          icon={<DownloadOutlined />}
          disabled={!data || data.items.length === 0}
          onClick={() => data && downloadCsv(data.items)}
        >
          导出 CSV
        </Button>
      </Space>
      <Table
        rowKey="employee_id"
        size="small"
        loading={loading}
        dataSource={data?.items ?? []}
        columns={columns}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        scroll={{ x: 1100 }}
      />
    </Space>
  );
};

export default AccountPermissionReportView;

/** 供角色权限配置页以弹窗方式打开 */
export const AccountPermissionReportModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => (
  <Modal
    open={open}
    onCancel={onClose}
    footer={null}
    width={1200}
    title="账号权限现状盘点"
    destroyOnClose
  >
    {open && <AccountPermissionReportView />}
  </Modal>
);
