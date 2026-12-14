import React, { useState, useEffect } from 'react';
import {
  App, Card, Table, Button, Space, Modal, Form, Input, Select, InputNumber,
  Popconfirm, Tag, Breadcrumb, Typography, Row, Col
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined,
  HomeOutlined, TagsOutlined
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { getSignageCategories, createSignageCategory, updateSignageCategory, deleteSignageCategory } from '../../api/signage-settings';
import type { SignageCategory } from '../../api/signage-settings';
import MarkerShapeIcon, { MARKER_SHAPES, MARKER_SHAPE_LABELS } from '../../components/MarkerShape';
import { formatDateTimeStandard } from '../../utils/time';

const { Title, Text } = Typography;

const CATEGORY_COLORS = [
  '#E03131', '#F76707', '#FD7E14', '#FCC419', '#FAB005', '#94D82D',
  '#82C91E', '#37B24D', '#0CA678', '#0E7F8A', '#1098AD', '#15AABF',
  '#1C7ED6', '#4263EB', '#5F3DC4', '#7048E8', '#9775FA', '#9C36B5',
  '#E64980', '#F783AC', '#C2255C', '#868E96', '#495057', '#3a321fff',
];

const isHexColor = (v?: string): boolean => !!v && /^#[0-9A-Fa-f]{6}$/.test(v);

const ColorField: React.FC<{ value?: string; onChange?: (v?: string) => void; id?: string }> = ({ value, onChange, id }) => (
  <div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 6, marginBottom: 10 }}>
      {CATEGORY_COLORS.map((c) => (
        <button
          type="button"
          key={c}
          title={c}
          onClick={() => onChange?.(c)}
          style={{
            width: 24, height: 24, borderRadius: '50%', background: c,
            border: value === c ? '3px solid var(--accent)' : '2px solid var(--bg-surface)',
            boxShadow: '0 0 0 1px var(--line-soft)', cursor: 'pointer', padding: 0,
          }}
        />
      ))}
    </div>
    <Input
      id={id}
      addonBefore={
        <span style={{
          display: 'inline-block', width: 16, height: 16, borderRadius: 4,
          background: isHexColor(value) ? value : 'var(--bg-surface)', border: '1px solid var(--line-soft)',
        }} />
      }
      placeholder="#RRGGBB"
      maxLength={7}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  </div>
);

const SignageCategorySettings: React.FC = () => {
  const { message } = App.useApp();
  const [categories, setCategories] = useState<SignageCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [modalVisible, setModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<SignageCategory | null>(null);
  const [form] = Form.useForm();

  const loadCategories = async () => {
    setLoading(true);
    try {
      const result = await getSignageCategories({ page: 1, page_size: 100, search: searchText || undefined });
      setCategories(result.items);
    } catch {
      message.error('获取分类列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCategories();
  }, []);

  useEffect(() => {
    loadCategories();
  }, [searchText]);

  const columns = [
    {
      title: '分类名称',
      dataIndex: 'name',
      key: 'name',
      width: 140,
      render: (text: string) => <Text strong>{text}</Text>,
    },
    {
      title: '分类编码',
      dataIndex: 'code',
      key: 'code',
      width: 110,
      render: (text: string) => <Tag color="blue">{text}</Tag>,
    },
    {
      title: '描述',
      dataIndex: 'description',
      key: 'description',
      onCell: () => ({
        style: { whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 140 } as React.CSSProperties,
      }),
    },
    {
      title: '标记样式',
      key: 'marker_style',
      width: 110,
      render: (_: unknown, r: SignageCategory) => (
        <Space size={6}>
          <MarkerShapeIcon shape={r.shape} color={isHexColor(r.color) ? r.color : '#CED4DA'} />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {MARKER_SHAPE_LABELS[r.shape || 'circle'] || '圆形'}
          </Text>
        </Space>
      ),
    },
    {
      title: '巡检周期',
      dataIndex: 'inspection_cycle_days',
      key: 'inspection_cycle_days',
      width: 90,
      render: (v?: number) => (v ? `${v} 天` : <Text type="secondary">不参与</Text>),
    },
    {
      title: '状态',
      dataIndex: 'is_active',
      key: 'is_active',
      width: 80,
      render: (isActive: boolean) => (
        <Tag color={isActive ? 'green' : 'default'}>
          {isActive ? '启用' : '停用'}
        </Tag>
      ),
    },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      key: 'updated_at',
      width: 110,
      render: (v: string) => {
        if (!v) return '-';
        const [date, time] = formatDateTimeStandard(v).split(' ');
        return (
          <div style={{ lineHeight: 1.35 }}>
            <div>{date}</div>
            {time && <div style={{ fontSize: 12, opacity: 0.72 }}>{time}</div>}
          </div>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 164,
      render: (_: unknown, record: SignageCategory) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
          >
            编辑
          </Button>
          <Popconfirm
            title="确定要删除这个分类吗？"
            onConfirm={() => handleDelete(record.id)}
            okText="确定"
            cancelText="取消"
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const handleAdd = () => {
    setEditingItem(null);
    form.resetFields();
    setModalVisible(true);
  };

  const handleEdit = (record: SignageCategory) => {
    setEditingItem(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id: number) => {
    try {
      await deleteSignageCategory(id);
      message.success('删除成功');
      loadCategories();
    } catch {
      message.error('删除失败');
    }
  };

  const handleModalOk = async () => {
    try {
      const values = await form.validateFields();
      if (editingItem) {
        await updateSignageCategory(editingItem.id, values);
        message.success('编辑成功');
      } else {
        await createSignageCategory({ ...values, is_active: true });
        message.success('新增成功');
      }
      setModalVisible(false);
      form.resetFields();
      loadCategories();
    } catch (error) {
      if (!(error && typeof error === 'object' && 'errorFields' in error)) {
        message.error('操作失败');
      }
    }
  };

  return (
    <div>
      { }
      { }
      <Breadcrumb
        style={{ marginBottom: 16 }}
        items={[
          { title: <Link to="/dashboard"><HomeOutlined /> 首页</Link> },
          { title: <Link to="/signage-settings">标识设置</Link> },
          { title: '标识分类' },
        ]}
      />

      { }
      <Row justify="space-between" align="middle" style={{ marginBottom: 16 }}>
        <Col>
          <Title level={4} style={{ margin: 0 }}>
            <TagsOutlined style={{ marginRight: 8 }} />
            标识分类设置
          </Title>
          <Text type="secondary">管理标识的分类选项，用于标识分类管理</Text>
        </Col>
        <Col>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>
            新增分类
          </Button>
        </Col>
      </Row>

      { }
      <Card>
        <div style={{ marginBottom: 16 }}>
          <Input
            id="category-search"
            placeholder="搜索分类名称或编码"
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
            style={{ width: 300 }}
            allowClear
          />
        </div>

        <Table
          columns={columns}
          dataSource={categories}
          rowKey="id"
          loading={loading}
          tableLayout="fixed"
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total) => `共 ${total} 条` }}
        />
      </Card>

      { }
      <Modal
        title={editingItem ? '编辑分类' : '新增分类'}
        open={modalVisible}
        onOk={handleModalOk}
        onCancel={() => {
          setModalVisible(false);
          form.resetFields();
        }}
        okText="确定"
        cancelText="取消"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ is_active: true, shape: 'circle' }}
        >
          <Form.Item
            name="name"
            label="分类名称"
            rules={[{ required: true, message: '请输入分类名称' }]}
          >
            <Input placeholder="请输入分类名称" />
          </Form.Item>
          <Form.Item
            name="code"
            label="分类编码"
            rules={[{ required: true, message: '请输入分类编码' }]}
          >
            <Input placeholder="请输入分类编码（如：DEPT_SIGN）" />
          </Form.Item>
          <Form.Item
            name="description"
            label="描述"
          >
            <Input.TextArea placeholder="请输入分类描述" rows={3} />
          </Form.Item>
          { }
          <Form.Item
            name="color"
            label="分类颜色"
            extra="点选预设色板或输入十六进制色值（如 #2F9E64），留空则使用默认色"
          >
            <ColorField />
          </Form.Item>
          { }
          <Form.Item
            name="shape"
            label="标记形状"
            initialValue="circle"
            extra="形状与颜色组合后，作为该分类标识在平面图上的标记样式"
          >
            <Select options={MARKER_SHAPES} />
          </Form.Item>
          { }
          <Form.Item
            name="inspection_cycle_days"
            label="巡检周期（天）"
            extra="按此周期计算巡检到期/超期预警；留空表示该分类不参与巡检预警"
          >
            <InputNumber min={1} max={3650} style={{ width: '100%' }} placeholder="如 90（选填）" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default SignageCategorySettings;
