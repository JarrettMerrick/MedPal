// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * MFRP服务（系统 → 数据管理 下方）
 *
 * [新增 2026-11-02] 合并原「数据管理」中的两个页签：
 *   - 采集包导入：外网 H5 采集包 → 摆渡 → 内网批量导入；
 *   - 外网同步：协作站基线 / 回传包 / 账号映射 / 异常待确认。
 *
 * 门禁：
 *   - 菜单与路由受「系统设置 → 功能开关 → MFRP服务」控制；
 *   - 页面内按细粒度权限分别显示页签：采集包导入需 data.import + 标识开关，
 *     外网同步需 data.export 或 data.import 任一。
 */

import React from 'react';
import { Alert, Tabs } from 'antd';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import SignagePackageImport from '../signages/SignagePackageImport';
import PortalSync from '../data/PortalSync';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeaturesContext';
import { hasPermission, PERM_DATA_EXPORT, PERM_DATA_IMPORT } from '../../utils/permissions';

const MfrpService: React.FC = () => {
  const { user } = useAuth();
  const { isEnabled } = useFeatures();

  const canImportPackage = hasPermission(user, PERM_DATA_IMPORT) && isEnabled('signage');
  const canPortalSync = hasPermission(user, PERM_DATA_EXPORT) || hasPermission(user, PERM_DATA_IMPORT);

  const items = [
    ...(canImportPackage
      ? [{ key: 'package', label: '采集包导入', children: <SignagePackageImport /> }]
      : []),
    ...(canPortalSync
      ? [{ key: 'portal', label: '外网同步', children: <PortalSync /> }]
      : []),
  ];

  return (
    <PageContainer maxWidth={1100}>
      <PageHeader title="MFRP服务" />
      {items.length === 0 ? (
        <Alert
          type="warning"
          showIcon
          message="当前账号没有采集包导入或外网同步权限，请联系管理员授权。"
        />
      ) : (
        <Tabs defaultActiveKey={items[0].key} items={items} />
      )}
    </PageContainer>
  );
};

export default MfrpService;
