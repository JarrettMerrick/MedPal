import React, { useState, useEffect } from 'react';
import {
  App, Card, Table, Button, Space, Modal, Form, Input, Select,
  Popconfirm, Tag, Breadcrumb, Typography, Row, Col
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined,
  HomeOutlined, TeamOutlined
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { getSuppliers, createSupplier, updateSupplier, deleteSupplier } from '../../api/signage-settings';
import type { Supplier } from '../../api/signage-settings';
import { formatDateTimeStandard } from '../../utils/time';

const { Title, Text } = Typography;
const { Option } = Select;

const SUPPLIER_TYPE_NAME = '制作厂商';

const SupplierSettings: React.FC = () => {
  const { message } = App.useApp();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [modalVisible, setModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<Supplier | null>(null);
  const [form] = Form.useForm();

  const loadSuppliers = async () => {
    setLoading(true);
    try {
      const result = await getSuppliers({ page: 1, page_size: 100, search: searchText || undefined });
      setSuppliers(result.items);
    } catch {
      message.error('获取供应商列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSuppliers();
  }, []);

  useEffect(() => {
    loadSuppliers();
  }, [searchText]);

  const columns = [
    {
      title: '供应商名称',
      dataIndex: 'name',
      key: 'name',
      width: 160,
      render: (text: string) => <Text strong>{text}</Text>,
    },
    {
      title: '联系人',
      dataIndex: 'contact_person',
      key: 'contact_person',
      width: 72,
    },
    {
      title: '联系电话',
      dataIndex: 'phone',
      key: 'phone',
      width: 112,
    },
    {
      title: '供应商地址',
      dataIndex: 'address',
      key: 'address',
      onCell: () => ({
        style: { whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 140 } as React.CSSProperties,
      }),
    },
    {
      title: '邮箱',
      dataIndex: 'email',
      key: 'email',
      onCell: () => ({
        style: { whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 120 } as React.CSSProperties,
      }),
    },
    {
      title: '状态',
      dataIndex: 'is_active',
      key: 'is_active',
      width: 64,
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
      render: (_: unknown, record: Supplier) => (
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
            title="确定要删除这个供应商吗？"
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
    form.setFieldsValue({ type: 'manufacturer' });
    setModalVisible(true);
  };

  const handleEdit = (record: Supplier) => {
    setEditingItem(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id: number) => {
    try {
      await deleteSupplier(id);
      message.success('删除成功');
      loadSuppliers();
    } catch {
      message.error('删除失败');
    }
  };

  const handleModalOk = async () => {
    try {
      const values = await form.validateFields();
      if (editingItem) {
        await updateSupplier(editingItem.id, values);
        message.success('编辑成功');
      } else {
        await createSupplier({ ...values, is_active: true });
        message.success('新增成功');
      }
      setModalVisible(false);
      form.resetFields();
      loadSuppliers();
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
          { title: '供应商设置' },
        ]}
      />

      { }
      <Row justify="space-between" align="middle" style={{ marginBottom: 16 }}>
        <Col>
          <Title level={4} style={{ margin: 0 }}>
            <TeamOutlined style={{ marginRight: 8 }} />
            供应商设置
          </Title>
        </Col>
        <Col>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>
            新增供应商
          </Button>
        </Col>
      </Row>

      { }
      <Card>
        <div style={{ marginBottom: 16 }}>
          <Input
            id="supplier-search"
            placeholder="搜索供应商名称或联系人"
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
            style={{ width: 300 }}
            allowClear
          />
        </div>

        <Table
          columns={columns}
          dataSource={suppliers}
          rowKey="id"
          loading={loading}
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total) => `共 ${total} 条` }}
        />
      </Card>

      { }
      <Modal
        title={`${editingItem ? '编辑' : '新增'}${SUPPLIER_TYPE_NAME}`}
        open={modalVisible}
        onOk={handleModalOk}
        onCancel={() => {
          setModalVisible(false);
          form.resetFields();
        }}
        okText="确定"
        cancelText="取消"
        width={600}
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'manufacturer', is_active: true }}
        >
          <Form.Item
            name="type"
            label="供应商类型"
            hidden
          >
            <Select disabled>
              <Option value="manufacturer">制作厂商</Option>
            </Select>
          </Form.Item>
          <Form.Item
            name="name"
            label="供应商名称"
            rules={[{ required: true, message: '请输入供应商名称' }]}
          >
            <Input placeholder="请输入供应商名称" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="contact_person"
                label="联系人"
              >
                <Input placeholder="请输入联系人" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="phone"
                label="联系电话"
              >
                <Input placeholder="请输入联系电话" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item
            name="address"
            label="地址"
          >
            <Input placeholder="请输入地址" />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
          >
            <Input placeholder="请输入邮箱" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default SupplierSettings;
