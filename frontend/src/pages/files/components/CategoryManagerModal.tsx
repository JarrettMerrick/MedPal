// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See file for details.

/**
 * 分类管理弹窗（[新增 2026-12-10] 方案 A）。
 *
 * 背景：文件管理中的分类沿用「标识设置 → 标识分类」，原「维护」按钮跳转
 * /signage-categories。但该路由受「标识平面与标识设置」功能开关管控
 * （FeatureRouteGuard 按 /signage 前缀拦截、后端 /api/signage-categories 挂
 * signage 依赖），开关关闭后点击会直接跳回工作台，无法维护分类。
 *
 * 处理：改为在本页弹窗内维护，接口走 /api/file-categories（挂 file 开关），
 * 数据仍写入同一张 signage_categories 表，与标识分类设置页完全同源。
 * 权限不变：仍需 signage.category，与「维护」入口的显隐条件一致。
 *
 * 字段范围：仅名称 / 编码 / 描述 / 颜色 / 启用状态。形状（shape）与巡检周期
 * 属标识专用，由标识分类设置页维护，此处不暴露、不修改。
 */
import React, { useState } from 'react';
import {
  App, Button, Form, Input, Modal, Popconfirm, Switch, Table, Tag, Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';

import {
  createFileCategory, deleteFileCategory, updateFileCategory,
} from '../../../api/designFiles';
import type { FileCategoryItem } from '../../../api/designFiles';
import { getErrorMessage } from '../../../api/client';

const { Text } = Typography;

interface CategoryManagerModalProps {
  open: boolean;
  categories: FileCategoryItem[];
  onClose: () => void;
  /** 分类变更后回调：父组件据此刷新分类列表与文件统计 */
  onChanged: () => void;
}

interface CategoryFormValues {
  name: string;
  code: string;
  description?: string;
  color?: string;
  is_active?: boolean;
}

const CategoryManagerModal: React.FC<CategoryManagerModalProps> = ({
  open, categories, onClose, onChanged,
}) => {
  const { message } = App.useApp();
  const [form] = Form.useForm<CategoryFormValues>();
  const [editing, setEditing] = useState<FileCategoryItem | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ is_active: true });
    setFormOpen(true);
  };

  const openEdit = (category: FileCategoryItem) => {
    setEditing(category);
    form.setFieldsValue({
      name: category.name,
      code: category.code,
      description: category.description ?? '',
      color: category.color ?? '',
      is_active: category.is_active,
    });
    setFormOpen(true);
  };

  const submit = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      const payload = {
        name: String(values.name ?? '').trim(),
        code: String(values.code ?? '').trim(),
        description: String(values.description ?? '').trim() || undefined,
        color: String(values.color ?? '').trim() || undefined,
        is_active: values.is_active ?? true,
      };
      if (editing) {
        await updateFileCategory(editing.id, payload);
        message.success('分类已更新');
      } else {
        await createFileCategory(payload);
        message.success('分类已创建');
      }
      setFormOpen(false);
      onChanged();
    } catch (error) {
      // 表单自身校验失败：已有行内提示，不再叠加 toast
      if (typeof error === 'object' && error !== null && 'errorFields' in error) return;
      message.error(getErrorMessage(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (category: FileCategoryItem) => {
    try {
      await deleteFileCategory(category.id);
      message.success('分类已删除');
      onChanged();
    } catch (error) {
      message.error(getErrorMessage(error, '删除失败'));
    }
  };

  const columns: ColumnsType<FileCategoryItem> = [
    {
      title: '名称',
      dataIndex: 'name',
      render: (value: string, record) => (
        <span>
          {value}
          {!record.is_active && (
            <Tag color="default" style={{ marginLeft: 8 }}>已停用</Tag>
          )}
        </span>
      ),
    },
    // [调整 2026-12-11] 编号等宽、计数 tabular-nums（编号一律等宽 / 数字一律等宽数字）
    { title: '编码', dataIndex: 'code', width: 140, render: (value: string | null) => (
      value ? <span style={{ fontFamily: 'var(--font-mono)' }}>{value}</span> : <Text type="secondary">—</Text>
    ) },
    {
      title: '颜色',
      dataIndex: 'color',
      width: 90,
      render: (value: string | null | undefined) => (
        value
          ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  display: 'inline-block', width: 14, height: 14, borderRadius: 3,
                  background: value, border: '1px solid var(--line-soft)',
                }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>{value}</Text>
            </span>
          )
          : <Text type="secondary">—</Text>
      ),
    },
    { title: '文件数', dataIndex: 'file_count', width: 80, render: (value: number) => (
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    ) },
    {
      title: '操作',
      key: 'action',
      width: 110,
      render: (_, record) => (
        <span style={{ display: 'inline-flex', gap: 10 }}>
          <EditOutlined style={{ cursor: 'pointer' }} onClick={() => openEdit(record)} />
          <Popconfirm
            title={`删除分类「${record.name}」？`}
            description="仍被文件或标识引用时无法删除。"
            okText="确认删除"
            cancelText="取消"
            onConfirm={() => remove(record)}
          >
            <DeleteOutlined style={{ cursor: 'pointer' }} />
          </Popconfirm>
        </span>
      ),
    },
  ];

  return (
    <Modal
      title="分类管理"
      open={open}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
      width={720}
      destroyOnHidden
    >
      {/* [调整 2026-12-11] 工具行改用全局 .filters 节奏；说明文字可收缩换行，按钮保持首行右侧 */}
      <div className="filters" style={{ justifyContent: 'space-between' }}>
        <Text type="secondary" style={{ flex: '1 1 0', minWidth: 0 }}>
          分类与「标识设置 → 标识分类」共用同一份数据；此处不涉及标记形状与巡检周期。
        </Text>
        <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreate}>
          新建分类
        </Button>
      </div>

      <Table
        size="small"
        rowKey="id"
        pagination={false}
        columns={columns}
        dataSource={categories}
        locale={{ emptyText: '暂无分类，点击「新建分类」创建' }}
      />

      <Modal
        title={editing ? '编辑分类' : '新建分类'}
        open={formOpen}
        onOk={submit}
        onCancel={() => setFormOpen(false)}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label="分类名称"
            rules={[{ required: true, message: '请输入分类名称' }]}
          >
            <Input placeholder="如：指示牌 / 宣传栏" maxLength={50} />
          </Form.Item>
          <Form.Item
            name="code"
            label="分类编码"
            rules={[{ required: true, message: '请输入分类编码' }]}
            extra="用于导出与采集包识别，建议使用英文大写与下划线，如 DEPT_SIGN"
          >
            <Input placeholder="如：DEPT_SIGN" maxLength={50} />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={2} maxLength={200} placeholder="可选" />
          </Form.Item>
          <Form.Item
            name="color"
            label="颜色"
            extra="十六进制色值，如 #2F9E64；留空为默认色"
          >
            <Input placeholder="#2F9E64" maxLength={20} />
          </Form.Item>
          <Form.Item name="is_active" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Modal>
  );
};

export default CategoryManagerModal;
