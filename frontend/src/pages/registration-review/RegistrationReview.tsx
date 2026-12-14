
import React, { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { App, Button, Input, Modal, Segmented, Space, Table, Tabs, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import {
  approveRegistration,
  listRegistrationRequests,
  rejectRegistration,
  type RegistrationRequestItem,
} from '../../api/registration';
import { getErrorMessage } from '../../utils/format';
import { formatDateTimeStandard } from '../../utils/time';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeaturesContext';
import { hasPermission, PERM_REGULATION_VIEW, PERM_STAFF_APPROVE, PERM_USER_APPROVE } from '../../utils/permissions';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import ReviewCountBadge from '../../components/ReviewCountBadge';
import { useReviewBadge } from '../../contexts/ReviewBadgeContext';
import StaffChangeReview from './StaffChangeReview';
import RegulationReview from './RegulationReview';

const { Text } = Typography;
const { useToken } = theme;

const PAGE_SIZE = 10;

const WORK_TYPE_LABELS: Record<string, string> = {
  doctor: '医生', nurse: '护士', technician: '技师', admin: '行政',
};
const STATUS_META: Record<string, { color: string; label: string }> = {
  pending: { color: 'gold', label: '待审核' },
  approved: { color: 'green', label: '已通过' },
  rejected: { color: 'red', label: '已驳回' },
};

const formatTime = (value: string | null): string =>
  value ? formatDateTimeStandard(value) : '--';

const RegistrationTable: React.FC = () => {
  const { message, modal } = App.useApp();
  const { token } = useToken();
  const { refresh: refreshBadge } = useReviewBadge();
  const [status, setStatus] = useState<string>('pending');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<RegistrationRequestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [actingId, setActingId] = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<RegistrationRequestItem | null>(null);
  const [reason, setReason] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await listRegistrationRequests({ status, page, page_size: PAGE_SIZE });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      console.error('[registration-review] 加载失败:', err);
      message.error(getErrorMessage(err, '加载失败'));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [status, page]);

  const handleApprove = (record: RegistrationRequestItem) => {
    modal.confirm({
      title: `确认通过 ${record.name}（${record.employee_id}）的注册申请？`,
      content: '通过后将立即创建可登录账号，并同步建立人员档案。',
      okText: '通过',
      onOk: async () => {
        setActingId(record.id);
        try {
          await approveRegistration(record.id);
          message.success('已通过，账号已启用');
          load();
          refreshBadge(); 
        } catch (err) {
          message.error(getErrorMessage(err, '操作失败'));
        } finally {
          setActingId(null);
        }
      },
    });
  };

  const handleReject = async () => {
    if (!rejecting) return;
    if (!reason.trim()) {
      message.error('请填写驳回原因');
      return;
    }
    setActingId(rejecting.id);
    try {
      await rejectRegistration(rejecting.id, reason.trim());
      message.success('已驳回');
      setRejecting(null);
      setReason('');
      load();
      refreshBadge(); 
    } catch (err) {
      message.error(getErrorMessage(err, '操作失败'));
    } finally {
      setActingId(null);
    }
  };

  const columns: ColumnsType<RegistrationRequestItem> = [
    {
      title: '人员', key: 'person', width: 160,
      render: (_, record) => (
        <div style={{ minWidth: 0 }}>
          <Text strong style={{ display: 'block' }} ellipsis={{ tooltip: record.name }}>
            {record.name}
          </Text>
          <Text
            type="secondary"
            style={{ display: 'block', fontSize: token.fontSizeSM }}
            ellipsis={{ tooltip: `${record.employee_id} · ${WORK_TYPE_LABELS[record.work_type] || record.work_type}` }}
          >
            {record.employee_id} · {WORK_TYPE_LABELS[record.work_type] || record.work_type}
          </Text>
        </div>
      ),
    },
    { title: '所属科室', dataIndex: 'department', key: 'department', width: 150 },
    {
      title: '提交时间', dataIndex: 'created_at', key: 'created_at', width: 150,
      render: (v: string | null) => formatTime(v),
    },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 90,
      render: (v: string) => {
        const meta = STATUS_META[v] || { color: 'default', label: v };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: '审核信息', key: 'review', width: 210,
      render: (_, record) =>
        record.status === 'pending' ? (
          <Text type="secondary">--</Text>
        ) : (
          <div style={{ minWidth: 0 }}>
            <Text
              style={{ display: 'block', fontSize: token.fontSizeSM }}
              ellipsis={{ tooltip: `${record.reviewed_by || '--'} · ${formatTime(record.reviewed_at)}` }}
            >
              {record.reviewed_by || '--'} · {formatTime(record.reviewed_at)}
            </Text>
            {record.reject_reason && (
              <Text
                type="danger"
                style={{ display: 'block', fontSize: token.fontSizeSM }}
                ellipsis={{ tooltip: `原因：${record.reject_reason}` }}
              >
                原因：{record.reject_reason}
              </Text>
            )}
          </div>
        ),
    },
    {
      title: '操作', key: 'action', width: 164,
      render: (_, record) =>
        record.status === 'pending' ? (
          <Space size={4}>
            <Button
              type="primary"
              size="small"
              icon={<CheckOutlined />}
              loading={actingId === record.id}
              onClick={() => handleApprove(record)}
            >
              通过
            </Button>
            <Button
              danger
              size="small"
              icon={<CloseOutlined />}
              disabled={actingId === record.id}
              onClick={() => { setRejecting(record); setReason(''); }}
            >
              驳回
            </Button>
          </Space>
        ) : (
          <Text type="secondary">已处理</Text>
        ),
    },
  ];

  return (
    <div>
      <div className="filters">
        <Segmented
          value={status}
          onChange={(v) => { setStatus(String(v)); setPage(1); }}
          options={[
            { label: '待审核', value: 'pending' },
            { label: '已通过', value: 'approved' },
            { label: '已驳回', value: 'rejected' },
          ]}
        />
        <Text type="secondary" style={{ marginLeft: token.marginSM, fontSize: token.fontSizeSM }}>
          仅显示您管理范围内科室的申请
        </Text>
      </div>

      <section className="panel">
        <div className="panel__body panel__body--flush">
          <Table<RegistrationRequestItem>
            rowKey="id"
            size="middle"
            columns={columns}
            dataSource={items}
            loading={loading}
            tableLayout="fixed"
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total,
              showSizeChanger: false,
              onChange: (p) => setPage(p),
            }}
          />
        </div>
      </section>

      <Modal
        open={!!rejecting}
        title="驳回注册申请"
        okText="确认驳回"
        okButtonProps={{ danger: true, loading: !!rejecting && actingId === rejecting.id }}
        cancelText="取消"
        onOk={handleReject}
        onCancel={() => { setRejecting(null); setReason(''); }}
      >
        {rejecting && (
          <div style={{ marginBottom: 12 }}>
            <Text>
              申请人：{rejecting.name}（{rejecting.employee_id}） · {rejecting.department}
            </Text>
          </div>
        )}
        <Input.TextArea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="请填写驳回原因（申请人重新提交时会看到该原因）"
          maxLength={200}
          showCount
          rows={3}
        />
      </Modal>
    </div>
  );
};

const RegistrationReview: React.FC = () => {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const { registerCount, changeCount, regulationCount } = useReviewBadge();
  const { isEnabled, loading: featuresLoading } = useFeatures();
  const canRegister = hasPermission(user, PERM_USER_APPROVE);
  const canChange = hasPermission(user, PERM_STAFF_APPROVE);
  const canRegulation = hasPermission(user, PERM_REGULATION_VIEW)
    && !featuresLoading
    && isEnabled('regulation');
  const focusId = Number(searchParams.get('id')) || undefined;

  const requestedTab = searchParams.get('tab');
  const allowedTabs: Record<string, boolean> = {
    register: canRegister, change: canChange, regulation: canRegulation,
  };
  const [tab, setTab] = useState<string>(() => {
    if (requestedTab && allowedTabs[requestedTab]) return requestedTab;
    return (['register', 'change', 'regulation'] as const).find((key) => allowedTabs[key]) || 'register';
  });

  useEffect(() => {
    if (requestedTab && allowedTabs[requestedTab]) setTab(requestedTab);
  }, [requestedTab, canRegister, canChange, canRegulation]);

  useEffect(() => {
    if (allowedTabs[tab]) return;
    const next = (['register', 'change', 'regulation'] as const).find((key) => allowedTabs[key]);
    if (next) setTab(next);
  }, [tab, canRegister, canChange, canRegulation]);

  const items = [
    canRegister
      ? {
          key: 'register',
          label: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              账号注册审核
              <ReviewCountBadge count={registerCount} />
            </span>
          ),
          children: <RegistrationTable />,
        }
      : null,
    canChange
      ? {
          key: 'change',
          label: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              信息变更审核
              <ReviewCountBadge count={changeCount} />
            </span>
          ),
          children: <StaffChangeReview focusId={focusId} />,
        }
      : null,
    canRegulation
      ? {
          key: 'regulation',
          label: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              制度审核
              <ReviewCountBadge count={regulationCount} />
            </span>
          ),
          children: <RegulationReview />,
        }
      : null,
  ].filter(Boolean) as { key: string; label: React.ReactNode; children: React.ReactNode }[];

  if (!featuresLoading && items.length === 0) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <PageContainer>
      <PageHeader title="信息审核" />

      <Tabs
        activeKey={tab}
        onChange={(k) => {
          setTab(k);
          setSearchParams(k === 'register' ? {} : { tab: k }, { replace: true });
        }}
        items={items}
      />
    </PageContainer>
  );
};

export default RegistrationReview;
