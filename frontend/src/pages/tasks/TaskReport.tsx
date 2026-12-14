// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求月度汇总（品牌部）
 *
 * [新增 2026-09-30] 口径说明：以「已安装完成」任务的完成月份归集，
 * 未完成的任务不计入成本（采购/安装可能跨月，完成当月才算实际发生）。
 * 金额列仅对具备 task.view_amount 权限的角色返回（后端控制，前端不伪造）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { App, Button, Card, Col, Row, Select, Space, Table, Typography } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { exportMonthlyReport, getMonthlyReport } from '../../api/tasks';
import type { MonthlyItemRow, MonthlyReport, MonthlyRow } from '../../types/task';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;

const currentYear = new Date().getFullYear();

const TaskReport: React.FC = () => {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [year, setYear] = useState(currentYear);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (targetYear: number) => {
    setLoading(true);
    try {
      setReport(await getMonthlyReport(targetYear));
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(year); }, [year, load]);

  const amountVisible = report?.amount_visible ?? false;

  const monthColumns: ColumnsType<MonthlyRow> = [
    { title: '月份', dataIndex: 'month', width: 120, render: (value: number) => `${value} 月` },
    { title: '完成安装任务数', dataIndex: 'task_count', align: 'right' },
    { title: '安装明细行数', dataIndex: 'item_count', align: 'right' },
    ...(amountVisible
      ? [{
        title: '安装金额合计', dataIndex: 'install_total', align: 'right',
        render: (value: number | null) => `￥${Number(value || 0).toFixed(2)}`,
      }] as ColumnsType<MonthlyRow>
      : []),
  ];

  const itemColumns: ColumnsType<MonthlyItemRow> = [
    { title: '安装项目', dataIndex: 'item_name' },
    { title: '出现次数', dataIndex: 'count', width: 120, align: 'right' },
    { title: '数量合计', dataIndex: 'quantity', width: 120, align: 'right' },
    ...(amountVisible
      ? [{
        title: '金额合计', dataIndex: 'amount', width: 140, align: 'right',
        render: (value: number | null) => `￥${Number(value || 0).toFixed(2)}`,
      }] as ColumnsType<MonthlyItemRow>
      : []),
  ];

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportMonthlyReport(year);
      message.success('导出已开始，请查看浏览器下载');
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <PageContainer maxWidth={1100}>
      <PageHeader
        title="协作需求月度汇总"
        onBack={() => navigate('/tasks')}
        extra={
          <Space wrap>
            <Select
              style={{ width: 120 }}
              value={year}
              onChange={(value) => setYear(value)}
              options={[currentYear - 2, currentYear - 1, currentYear, currentYear + 1].map((y) => ({ value: y, label: `${y} 年` }))}
            />
            <Button icon={<ReloadOutlined />} onClick={() => load(year)} loading={loading}>刷新</Button>
            <Button icon={<DownloadOutlined />} onClick={handleExport} loading={exporting}>导出 Excel</Button>
          </Space>
        }
      />

      {/* [调整 2026-12-11] 汇总数字改用概览面板：与工作台、标识总览同一套指标语言 */}
      <section className="panel">
        <div className="panel__body">
        <div className="overview">
        <Row gutter={[16, 16]}>
          <Col xs={12} md={8}>
            <Text type="secondary">完成安装任务数</Text>
            <div className="overview__value">{report?.total.task_count ?? 0}</div>
          </Col>
          <Col xs={12} md={8}>
            <Text type="secondary">安装明细行数</Text>
            <div className="overview__value">{report?.total.item_count ?? 0}</div>
          </Col>
          <Col xs={12} md={8}>
            <Text type="secondary">安装金额合计</Text>
            <div className="overview__value">
              {amountVisible ? `￥${Number(report?.total.install_total || 0).toFixed(2)}` : '无权限查看'}
            </div>
          </Col>
        </Row>
        </div>
        </div>
      </section>

      <Card title={`${year} 年按月汇总`} style={{ marginBottom: 16 }}>
        <Table<MonthlyRow>
          rowKey="month"
          size="small"
          loading={loading}
          pagination={false}
          columns={monthColumns}
          dataSource={report?.months || []}
        />
      </Card>

      <Card title="按安装项目汇总">
        <Table<MonthlyItemRow>
          rowKey="item_name"
          size="small"
          loading={loading}
          pagination={false}
          columns={itemColumns}
          dataSource={report?.items || []}
          locale={{ emptyText: '本年度暂无已安装完成的任务' }}
        />
        {!amountVisible && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            当前角色没有「查看金额」权限（task.view_amount），金额列不显示；如需查看请联系管理员授予。
          </Text>
        )}
      </Card>
    </PageContainer>
  );
};

export default TaskReport;
