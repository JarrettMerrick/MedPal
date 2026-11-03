// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 角色 × 权限点 只读矩阵
 * [新增 2026-11-02] 让管理员一眼看出权限空洞与角色职责重叠
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Table, Tag, Typography, Spin, Alert, Space } from 'antd';
import { getRoles, getPermissionsByCategory } from '../../api/roles';
import type { Role, PermissionCategory, Permission } from '../../types/role';

const { Text } = Typography;

interface Props {
  open: boolean;
  onClose: () => void;
}

interface MatrixRow {
  key: string;
  category: string;
  /** antd 表格的合并行数：写在行数据上（0 表示被上一行合并） */
  rowSpan: number;
  permission: Permission;
  holders: Record<number, boolean>;
}

const PermissionMatrixModal: React.FC<Props> = ({ open, onClose }) => {
  const [roles, setRoles] = useState<Role[]>([]);
  const [categories, setCategories] = useState<PermissionCategory[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    Promise.all([getRoles({ page: 1, page_size: 100 }), getPermissionsByCategory()])
      .then(([roleRes, cats]) => {
        setRoles(roleRes.items || []);
        setCategories(cats || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [open]);

  const rows = useMemo<MatrixRow[]>(() => {
    const list: MatrixRow[] = [];
    categories.forEach(cat => {
      (cat.permissions || []).forEach(p => {
        const holders: Record<number, boolean> = {};
        roles.forEach(r => {
          holders[r.id] = (r.permissions || []).some(x => x.id === p.id);
        });
        list.push({
          key: `${cat.category}-${p.id}`,
          category: cat.category_label || cat.category,
          rowSpan: 0,
          permission: p,
          holders,
        });
      });
    });
    const counts: Record<string, number> = {};
    list.forEach(r => { counts[r.category] = (counts[r.category] || 0) + 1; });
    const seen: Record<string, number> = {};
    return list.map(r => {
      seen[r.category] = (seen[r.category] || 0) + 1;
      return { ...r, rowSpan: seen[r.category] === 1 ? counts[r.category] : 0 };
    });
  }, [categories, roles]);

  /** 没有任何角色持有的权限点（授权空洞） */
  const orphanPerms = useMemo(
    () => rows.filter(r => !Object.values(r.holders).some(Boolean)).map(r => r.permission.name),
    [rows],
  );

  const columns = useMemo(() => [
    {
      title: '分类',
      dataIndex: 'category',
      width: 130,
      render: (v: string) => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text>,
    },
    {
      title: '权限点',
      dataIndex: ['permission', 'display_name'],
      width: 220,
      render: (_: unknown, row: MatrixRow) => (
        <Space direction="vertical" size={0}>
          <Text>{row.permission.display_name}</Text>
          <Text type="secondary" style={{ fontSize: 11 }}>{row.permission.name}</Text>
        </Space>
      ),
    },
    ...roles.map(r => ({
      title: r.display_name,
      key: `role-${r.id}`,
      width: 120,
      align: 'center' as const,
      render: (_: unknown, row: MatrixRow) => (
        row.holders[r.id]
          ? <Tag color="green" style={{ margin: 0 }}>OK</Tag>
          : <Text type="secondary">-</Text>
      ),
    })),
  ], [roles]);

  return (
    <Modal open={open} onCancel={onClose} footer={null} width={960} title="角色 × 权限点矩阵（只读）">
      {orphanPerms.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`有 ${orphanPerms.length} 个权限点没有任何角色持有`}
          description={<Text type="secondary" style={{ fontSize: 12 }}>{orphanPerms.join('、')}</Text>}
        />
      )}
      <Spin spinning={loading}>
        <Table
          dataSource={rows}
          columns={columns}
          rowKey="key"
          size="small"
          pagination={false}
          scroll={{ x: 'max-content', y: 460 }}
        />
      </Spin>
    </Modal>
  );
};

export default PermissionMatrixModal;

