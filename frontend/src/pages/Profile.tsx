

import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Form, Input, Select, Button, Card, Typography, App, Table, Tag, Space, Tooltip, Alert } from 'antd';
import { UndoOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useAuth } from '../contexts/AuthContext';
import { updateProfile, getMe } from '../api/auth';
import { getDepartmentsByCategory } from '../api/departments';
import { getStaff } from '../api/staff';
import { formatDateTimeStandard } from '../utils/time';
import {
  cancelStaffChange,
  listMyStaffChanges,
  type StaffChangeItem,
} from '../api/staffChanges';
import StaffChangeNotice from '../components/StaffChangeNotice';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { getErrorMessage } from '../utils/format';

const { Title, Text } = Typography;
const { TextArea } = Input;

interface ProfileFormValues {
  name: string;
  department: string;
  expertise_short: string;
  expertise_standard: string;
  social_appointments: string;
  honors: string;
  remarks: string;
}

const CHANGE_STATUS_META: Record<string, { color: string; label: string }> = {
  pending: { color: 'gold', label: '待审核' },
  approved: { color: 'green', label: '已通过' },
  rejected: { color: 'red', label: '已驳回' },
  cancelled: { color: 'gray', label: '已撤回' },
};

const formatTime = (value: string | null): string =>
  value ? formatDateTimeStandard(value) : '--';

const Profile: React.FC = () => {
  const navigate = useNavigate();
  const { user, setUser, isPendingReview } = useAuth();
  const { message, modal } = App.useApp(); 
  const [form] = Form.useForm<ProfileFormValues>();
  const [loading, setLoading] = useState(false);
  const [departments, setDepartments] = useState<{ id: number; name: string }[]>([]);
  const [myChanges, setMyChanges] = useState<StaffChangeItem[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);

  const loadStaffFields = useCallback(() => {
    if (!user) return;
    getStaff(user.employee_id)
      .then((data) => {
        form.setFieldsValue({
          expertise_short: data.expertise_short || '',
          expertise_standard: data.expertise_standard || '',
          social_appointments: data.social_appointments || '',
          honors: data.honors || '',
          remarks: data.remarks || '',
        });
      })
      .catch(() => {});
  }, [user, form]);

  const loadMyChanges = useCallback(() => {
    if (!user) return;
    setChangesLoading(true);
    listMyStaffChanges({ page: 1, page_size: 20 })
      .then((res) => setMyChanges(res.items))
      .catch(() => setMyChanges([]))
      .finally(() => setChangesLoading(false));
  }, [user]);

  useEffect(() => {
    if (user) {
      form.setFieldsValue({
        name: user.name || '',
        department: user.department || '',
      });
      loadStaffFields();
      loadMyChanges();
    }
  }, [user, form, loadStaffFields, loadMyChanges]);

  useEffect(() => {
    getDepartmentsByCategory('临床专科')
      .then((clinical) => {
        getDepartmentsByCategory('护理病区')
          .then((nursing) => {
            getDepartmentsByCategory('行政科室')
              .then((admin) => setDepartments([...clinical, ...nursing, ...admin]))
              .catch(() => setDepartments([...clinical, ...nursing]));
          })
          .catch(() => setDepartments(clinical));
      })
      .catch(() => {});
  }, []);

  const getRoleName = (role: string) => {
    const roleMap: Record<string, string> = { admin_manager: '超级管理员', dept_manager: '科室管理员', employee: '员工' };
    return roleMap[role] || role;
  };

  const getUserTypeName = (userType: string) => {
    const typeMap: Record<string, string> = { doctor: '医生', nurse: '护士', admin_user: '管理员' };
    return typeMap[userType] || userType;
  };

  const handleSubmit = async (values: ProfileFormValues) => {
    setLoading(true);
    try {
      const updated = await updateProfile({
        name: values.name,
        department: values.department || undefined,
        expertise_short: values.expertise_short || undefined,
        expertise_standard: values.expertise_standard || undefined,
        social_appointments: values.social_appointments || undefined,
        honors: values.honors || undefined,
        remarks: values.remarks || undefined,
      });
      if (user) {
        setUser({ ...user, name: updated.name, department: updated.department });
      }
      message.success('保存成功'); 
      loadMyChanges();
    } catch (err: unknown) {
      message.error(getErrorMessage(err, '操作失败')); 
    } finally {
      setLoading(false);
    }
  };

  const handleCancelChange = (record: StaffChangeItem) => {
    modal.confirm({
      title: '撤回本次变更？',
      content: (
        <div>
          <div style={{ marginBottom: 6 }}>{record.change_summary}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            撤回后本次修改将回滚为修改前的值。
          </Text>
        </div>
      ),
      okText: '确认撤回',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await cancelStaffChange(record.id);
          message.success('已撤回，相关信息已回滚');
          loadMyChanges();
          loadStaffFields();
          getMe().then(setUser).catch(() => {}); 
        } catch (err) {
          message.error(getErrorMessage(err, '撤回失败'));
        }
      },
    });
  };

  const changeColumns: ColumnsType<StaffChangeItem> = [
    {
      title: '变更内容', key: 'summary',
      render: (_, r) => {
        const shown = (r.changed_labels || []).slice(0, 2);
        const rest = (r.changed_labels || []).slice(2);
        return (
          <div style={{ fontSize: 12, minWidth: 0 }}>
            <Text
              style={{ display: 'block', fontSize: 12 }}
              ellipsis={{ tooltip: r.change_summary || '--' }}
            >
              {r.change_summary || '--'}
            </Text>
            <Space size={4} wrap style={{ marginTop: 4 }}>
              {shown.map((l) => <Tag key={l} style={{ marginInlineEnd: 0 }}>{l}</Tag>)}
              {rest.length > 0 && (
                <Tooltip title={rest.join('、')}>
                  <Tag style={{ marginInlineEnd: 0 }}>+{rest.length}</Tag>
                </Tooltip>
              )}
            </Space>
          </div>
        );
      },
    },
    {
      title: '提交时间', dataIndex: 'submitted_at', key: 'submitted_at', width: 150,
      render: (v: string | null) => formatTime(v),
    },
    {
      title: '审核', key: 'review', width: 120,
      render: (_, r) => {
        const meta = CHANGE_STATUS_META[r.status] || { color: 'default', label: r.status };
        const note = r.reject_reason
          ? `原因：${r.reject_reason}`
          : r.rollback_note || '';
        return (
          <div style={{ minWidth: 0 }}>
            <Space size={4} wrap>
              <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>{meta.label}</Tag>
              <Tag color={r.review_level === 'admin' ? 'purple' : 'blue'} style={{ marginInlineEnd: 0 }}>
                {r.level_label}
              </Tag>
            </Space>
            {note && (
              <Text
                type={r.reject_reason ? 'danger' : 'warning'}
                style={{ display: 'block', fontSize: 12 }}
                ellipsis={{ tooltip: note }}
              >
                {note}
              </Text>
            )}
          </div>
        );
      },
    },
    {
      title: '操作', key: 'action', width: 90,
      render: (_, r) =>
        r.status === 'pending' ? (
          <Tooltip title="撤回后回滚为修改前的值">
            <Button size="small" icon={<UndoOutlined />} onClick={() => handleCancelChange(r)}>
              撤回
            </Button>
          </Tooltip>
        ) : (
          <Text type="secondary">{r.reviewed_at ? formatTime(r.reviewed_at) : '--'}</Text>
        ),
    },
  ];

  if (!user) return null;

  const pendingChanges = myChanges.filter((c) => c.status === 'pending');

  return (
    <PageContainer maxWidth={720}>
      { }
      <PageHeader title="个人信息" onBack={() => navigate('/dashboard')} />

      { }
      {isPendingReview && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="账号正在审核中"
          description="您已成功登录，可在此完善个人资料。审核通过前仅能查看和修改个人信息，审核通过后将自动解锁系统全部功能。"
        />
      )}

      { }
      <StaffChangeNotice
        changes={pendingChanges}
        titlePrefix="我的信息"
        onReviewed={() => { loadMyChanges(); loadStaffFields(); }}
      />

      <Card>
        <Form<ProfileFormValues>
          form={form}
          layout="vertical"
          onFinish={handleSubmit}
        >
          { }
          <Form.Item label="工号">
            <Input value={user.employee_id} disabled />
          </Form.Item>

          <Form.Item
            name="name"
            label="姓名"
            rules={[{ required: true, message: '请输入姓名' }]}
            extra="姓名变更需经超级管理员审核"
          >
            <Input placeholder="请输入姓名" />
          </Form.Item>

          <Form.Item name="department" label="所属科室/部门" extra="科室变更需经超级管理员审核（审核通过后生效）">
            <Select placeholder="未分配" allowClear showSearch>
              {departments.map((d) => (
                <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>
              ))}
            </Select>
          </Form.Item>

          { }
          <div style={{ borderTop: '1px solid var(--line-soft)', paddingTop: 16, marginTop: 8 }}>
            <Title level={5} style={{ marginBottom: 16 }}>个人介绍</Title>

            <Form.Item
              name="expertise_short"
              label="专业擅长（短）"
              extra="100 字以内，用于文字排版不能显示太多的地方"
              rules={[{ max: 100, message: '专业擅长（短）不能超过 100 字' }]}
            >
              <TextArea maxLength={100} showCount rows={2} placeholder="如：冠心病介入治疗" />
            </Form.Item>

            <Form.Item name="expertise_standard" label="专业擅长（标准）">
              <TextArea rows={3} placeholder="详细描述专业擅长领域" />
            </Form.Item>

            <Form.Item name="social_appointments" label="社会任职">
              <TextArea rows={4} placeholder="如：XX医学会委员" />
            </Form.Item>

            <Form.Item name="honors" label="获得荣誉">
              <TextArea rows={2} placeholder="如：XX科技进步奖" />
            </Form.Item>

            <Form.Item name="remarks" label="备注">
              <TextArea rows={2} />
            </Form.Item>
          </div>

          { }
          <Form.Item label="角色">
            <Input value={getRoleName(user.role)} disabled />
          </Form.Item>

          <Form.Item label="用户类型">
            <Input value={getUserTypeName(user.user_type)} disabled />
          </Form.Item>

          <Form.Item>
            <Button type="primary" htmlType="submit" loading={loading}>
              保存
            </Button>
          </Form.Item>
        </Form>
      </Card>

      { }
      <Card title="我的提交" style={{ marginTop: 16 }} styles={{ body: { padding: 0 } }}>
        <Table<StaffChangeItem>
          rowKey="id"
          size="small"
          columns={changeColumns}
          dataSource={myChanges}
          loading={changesLoading}
          pagination={false}
          tableLayout="fixed"
          locale={{ emptyText: '暂无修改记录' }}
        />
      </Card>
    </PageContainer>
  );
};

export default Profile;
