// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维（系统设置 → 自动运维）
 *
 * 把系统原本"只跑在后台"的定时运维任务集中到一个页面，四个 Tab：
 *
 *   ① 概览       —— 执行什么、上次跑成功没有、下次什么时候跑，支持手动补跑；
 *   ② 执行计划   —— 自定义多久跑一次（每天/每周/每月/每 N 小时）与启停，保存即时生效；
 *   ③ 孤儿文件清理 —— 扫描 → 人工审阅 → 标记 → 延迟期 → 回收站 → 物理删除的安全流程；
 *   ④ 运维台账   —— 一年内的执行与清理记录，支持按来源/作业/结果检索。
 *
 * 数据来源：后端 `ops_registry`（定时调度与页面展示共用同一份作业清单，
 * 因此页面上的清单与实际调度的清单不可能出现不一致）。
 *
 * 门禁：`system.backup`（与「数据管理」的备份操作同一权限点，默认仅超级管理员）。
 *
 * 安全取舍：
 * - 「数据库恢复」不在此页 —— 恢复会覆盖生产库，属另一类高危操作，仍在「数据管理」；
 * - 孤儿文件的物理删除**没有任何手动入口**，只能由系统在"人工确认 + 回收站到期"后执行；
 * - 破坏性 / 重负载操作（清理审计日志、VACUUM、移入回收站等）执行前弹二次确认，
 *   确认文案由后端下发（`confirm` 字段），避免前后端两处措辞不一致。
 */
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
        // 切换 Tab 时重建内容：每次进入都重新拉取，避免看到过期的执行结果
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
