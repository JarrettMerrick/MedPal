

import React, { useState } from 'react';
import {
  Alert, App, Button, Card, Col, DatePicker, Form, Input, Row, Select, Space, Typography,
} from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';

import { exportTasks } from '../../api/tasks';
import type { TaskQuery } from '../../api/tasks';
import { TASK_STATUS_MAP, TASK_TYPE_OPTIONS, TASK_URGENCY_MAP } from '../../constants/taskFields';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;
const { RangePicker } = DatePicker;

interface ExportFormValues {
  status?: string;
  urgency?: string;
  task_type?: string;
  overdue?: 'yes' | 'no';
  keyword?: string;
  date_field: 'created' | 'demand';
  range?: [Dayjs | null, Dayjs | null] | null;
}

const TaskExportPanel: React.FC = () => {
  const { message } = App.useApp();
  const [form] = Form.useForm<ExportFormValues>();
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    const values = await form.validateFields();
    const [from, to] = values.range || [null, null];

    const params: TaskQuery & { filename?: string } = {
      status: values.status || undefined,
      urgency: values.urgency || undefined,
      task_type: values.task_type || undefined,
      overdue: values.overdue === 'yes' ? true : values.overdue === 'no' ? false : undefined,
      keyword: values.keyword?.trim() || undefined,
    };

    if (values.date_field === 'demand') {
      params.demand_from = from ? from.format('YYYY-MM-DD') : undefined;
      params.demand_to = to ? to.format('YYYY-MM-DD') : undefined;
    } else {
      params.created_from = from ? from.format('YYYY-MM-DD') : undefined;
      params.created_to = to ? to.format('YYYY-MM-DD') : undefined;
    }

    const stamp = from || to
      ? `${(from || to)!.format('YYYYMMDD')}-${(to || from)!.format('YYYYMMDD')}`
      : dayjs().format('YYYYMMDD');
    params.filename = `协作需求清单_${stamp}.xlsx`;

    setExporting(true);
    try {
      await exportTasks(params);
      message.success('导出已开始，请查看浏览器下载');
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card
      title="导出协作需求"
      extra={(
        <Text type="secondary" style={{ fontSize: 12 }}>
          导出范围受当前账号的数据可见性限制
        </Text>
      )}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="导出内容包含需求基本信息、采购明细与验收结算明细"
        description="不受列表分页限制，符合筛选条件的全部需求都会导出；安装金额列按「查看金额」权限决定是否包含。"
      />

      <Form<ExportFormValues>
        form={form}
        layout="vertical"
        initialValues={{ date_field: 'created' }}
      >
        <Row gutter={16}>
          <Col xs={24} md={8}>
            <Form.Item name="status" label="需求状态">
              <Select
                allowClear
                placeholder="全部状态"
                options={Object.entries(TASK_STATUS_MAP).map(([value, meta]) => ({
                  value, label: meta.label,
                }))}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="urgency" label="紧急度">
              <Select
                allowClear
                placeholder="全部紧急度"
                options={Object.entries(TASK_URGENCY_MAP).map(([value, meta]) => ({
                  value, label: meta.label,
                }))}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="task_type" label="任务类型">
              <Select allowClear placeholder="全部类型" options={TASK_TYPE_OPTIONS} />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col xs={24} md={10}>
            <Form.Item name="keyword" label="关键词">
              <Input allowClear placeholder="需求编号 / 标题" maxLength={64} />
            </Form.Item>
          </Col>
          <Col xs={24} md={6}>
            <Form.Item name="overdue" label="逾期情况">
              <Select
                allowClear
                placeholder="不限"
                options={[
                  { value: 'yes', label: '仅已逾期' },
                  { value: 'no', label: '仅未逾期' },
                ]}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="date_field" label="日期字段">
              <Select
                options={[
                  { value: 'created', label: '生成时间（申请日期）' },
                  { value: 'demand', label: '需求时间（交付日期）' },
                ]}
              />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          name="range"
          label="日期范围"
          extra="可只选开始或结束；留空表示不限日期"
        >
          <RangePicker
            style={{ width: '100%', maxWidth: 360 }}
            allowEmpty={[true, true]}
            placeholder={['开始日期', '结束日期']}
          />
        </Form.Item>

        <Space>
          <Button
            type="primary"
            icon={<DownloadOutlined />}
            loading={exporting}
            onClick={handleExport}
          >
            导出 Excel
          </Button>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => form.resetFields()}
            disabled={exporting}
          >
            重置条件
          </Button>
        </Space>
      </Form>
    </Card>
  );
};

export default TaskExportPanel;
