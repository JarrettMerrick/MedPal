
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
      { }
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
