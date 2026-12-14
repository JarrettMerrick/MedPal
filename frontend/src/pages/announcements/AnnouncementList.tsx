// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 历史公告（历史查阅 + 超级管理员维护）。
 *
 * [新增 2026-10-20]
 * - 所有登录用户可查看全部历史公告，未读加粗；
 * - 点击标题弹窗查看正文，「我已阅读」记录已读；
 * - 超级管理员可发布 / 修改 / 删除任意公告：修改与删除**不改变发布时间**，
 *   也不触发任何站内信/提醒（仅更新标题、正文、修改人）。
 *
 * [调整 2026-10-21] 需求变更：
 * - 菜单名由「系统公告」改为「历史公告」；
 * - 移除公告「版本号」字段（列表不再有版本列，发布时也不再生成）；
 * - 公告整体受「系统设置 → 功能开关 → 系统公告」控制。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  App, Button, Empty, Form, Input, Modal, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import { DeleteOutlined, EditOutlined, EyeOutlined, PlusOutlined } from '@ant-design/icons';

import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import RichTextEditor from '../../components/RichTextEditor';
import AnnouncementModal from '../../components/AnnouncementModal';
import { useAuth } from '../../contexts/AuthContext';
import {
  createAnnouncement, deleteAnnouncement, getAnnouncement, listAnnouncements, updateAnnouncement,
} from '../../api/announcements';
import type { AnnouncementItem } from '../../api/announcements';
import { formatDateTime } from '../../utils/time';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;

const AnnouncementList: React.FC = () => {
  const { message, modal } = App.useApp();
  const { user } = useAuth();
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [loading, setLoading] = useState(true);

  // 查看弹窗
  const [viewItem, setViewItem] = useState<AnnouncementItem | null>(null);
  const [viewOpen, setViewOpen] = useState(false);

  // 发布 / 编辑
  const [form] = Form.useForm<{ title: string; content: string }>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AnnouncementItem | null>(null);
  const [saving, setSaving] = useState(false);

  // 超级管理员：多角色账号按角色集合判断
  const isSuperAdmin = !!user?.roles?.some((r) => r.name === 'admin_manager')
    || user?.role === 'admin_manager';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await listAnnouncements());
    } catch (err) {
      message.error(getErrorMessage(err, '加载公告失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  /** 点击标题：拉取正文后打开弹窗（列表不返回正文） */
  const openView = async (row: AnnouncementItem) => {
    try {
      const detail = await getAnnouncement(row.id);
      setViewItem(detail);
      setViewOpen(true);
    } catch (err) {
      message.error(getErrorMessage(err, '加载公告失败'));
    }
  };

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ title: '', content: '' });
    setEditorOpen(true);
  };

  const openEdit = (row: AnnouncementItem) => {
    setEditing(row);
    form.setFieldsValue({ title: row.title, content: row.content || '' });
    setEditorOpen(true);
  };

  const handleSave = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await updateAnnouncement(editing.id, values);
        message.success('公告已更新（发布时间保持不变）');
      } else {
        await createAnnouncement(values);
        message.success('公告已发布');
      }
      setEditorOpen(false);
      await load();
    } catch (err) {
      message.error(getErrorMessage(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (row: AnnouncementItem) => {
    modal.confirm({
      title: `删除公告「${row.title}」？`,
      content: '删除后不可恢复，且不会通知任何用户；其它公告的发布时间不受影响。',
      okText: '确认删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteAnnouncement(row.id);
          message.success('公告已删除');
          await load();
        } catch (err) {
          message.error(getErrorMessage(err, '删除失败'));
        }
      },
    });
  };

  const columns = [
    {
      title: '标题',
      dataIndex: 'title',
      render: (title: string, row: AnnouncementItem) => (
        <Text
          strong={!row.is_read}
          style={{ cursor: 'pointer' }}
          onClick={() => openView(row)}
        >
          {title}
        </Text>
      ),
    },
    {
      title: '发布时间',
      dataIndex: 'published_at',
      width: 180,
      render: (v: string) => <Text type="secondary">{formatDateTime(v)}</Text>,
    },
    {
      title: '状态',
      dataIndex: 'is_read',
      width: 90,
      render: (isRead: boolean) => (isRead
        ? <Tag>已读</Tag>
        : <Tag color="red">未读</Tag>),
    },
    {
      title: '操作',
      key: 'action',
      // [调整 2026-12-10] 超管 170 → 190：该行有「查看 / 编辑」两个带图标按钮
      // 加一个纯图标删除按钮，实测约 158px 内容，加内边距需 182px。
      width: isSuperAdmin ? 190 : 90,
      render: (_: unknown, row: AnnouncementItem) => (
        <Space size={2}>
          <Tooltip title="查看公告">
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => openView(row)}>
              查看
            </Button>
          </Tooltip>
          {isSuperAdmin && (
            <>
              <Tooltip title="修改（不改变发布时间与版本号）">
                <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
                  编辑
                </Button>
              </Tooltip>
              <Tooltip title="删除">
                <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={() => handleDelete(row)} />
              </Tooltip>
            </>
          )}
        </Space>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="历史公告"
        extra={isSuperAdmin
          ? <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>发布公告</Button>
          : undefined}
      />

      <section className="panel">
        <div className="panel__body panel__body--flush">
          <Table
            rowKey="id"
            size="small"
            loading={loading}
            dataSource={items}
            columns={columns}
            pagination={{ pageSize: 10, hideOnSinglePage: true, showTotal: (t) => `共 ${t} 条` }}
            locale={{ emptyText: <Empty description="暂无公告" /> }}
          />
        </div>
      </section>

      {/* 查看公告（历史模式：右侧抽屉打开，长公告完整展示；点击「我已阅读」记录已读） */}
      <AnnouncementModal
        open={viewOpen}
        announcement={viewItem}
        asDrawer
        onClose={() => setViewOpen(false)}
        onConfirmed={() => { setViewOpen(false); void load(); }}
      />

      {/* 发布 / 编辑（仅超级管理员） */}
      <Modal
        open={editorOpen}
        title={editing ? '修改公告' : '发布公告'}
        onCancel={() => setEditorOpen(false)}
        onOk={handleSave}
        okText={editing ? '保存修改' : '发布'}
        confirmLoading={saving}
        width={760}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, message: '请输入公告标题' }]}
          >
            <Input maxLength={200} showCount placeholder="请输入公告标题" />
          </Form.Item>
          <Form.Item name="content" label="正文">
            <RichTextEditor placeholder="请输入公告正文（支持富文本）" />
          </Form.Item>
          {editing && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              修改仅更新标题与正文，不会改变发布时间（{formatDateTime(editing.published_at)}），
              也不会向用户发送提醒。
            </Text>
          )}
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default AnnouncementList;
