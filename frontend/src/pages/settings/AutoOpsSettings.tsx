
import React from 'react';
import { Tabs } from 'antd';
import {
  DashboardOutlined, DeleteOutlined, FieldTimeOutlined, HistoryOutlined,
} from '@ant-design/icons';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import OpsOverviewTab from './ops/OpsOverviewTab';
import OpsScheduleTab from './ops/OpsScheduleTab';
import OpsOrphanTab from './ops/OpsOrphanTab';
import OpsHistoryTab from './ops/OpsHistoryTab';

const AutoOpsSettings: React.FC = () => {
  return (
    <PageContainer>
      <PageHeader
        title="自动运维"
      />
      <Tabs
        defaultActiveKey="overview"
        destroyOnHidden
        items={[
          {
            key: 'overview',
            label: <span><DashboardOutlined /> 概览</span>,
            children: <OpsOverviewTab />,
          },
          {
            key: 'schedule',
            label: <span><FieldTimeOutlined /> 执行计划</span>,
            children: <OpsScheduleTab />,
          },
          {
            key: 'orphan',
            label: <span><DeleteOutlined /> 孤儿文件清理</span>,
            children: <OpsOrphanTab />,
          },
          {
            key: 'history',
            label: <span><HistoryOutlined /> 运维台账</span>,
            children: <OpsHistoryTab />,
          },
        ]}
      />
    </PageContainer>
  );
};

export default AutoOpsSettings;
