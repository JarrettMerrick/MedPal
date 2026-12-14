// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 信息审核页（合并两个审核入口）。
 *
 * [调整 2026-09-11] 原页面只承载「登录页自助注册申请审核」，现按业务口径合并为两个 Tab：
 *
 *   - 账号注册审核（user.approve）：审核登录页自助注册申请，通过后创建可登录账号；
 *   - 信息变更审核（staff.approve）：审核人员信息修改，通过 = 追认，驳回 = 回滚。
 *
 * 两个 Tab 各自独立门禁、独立数据范围：
 *   - 科室管理员：注册申请与人员信息变更均**仅限管辖科室**；
 *   - 超级管理员：全部。
 *
 * 支持站内信「去审核」深链：`/registration-review?tab=change&id=<变更ID>`。
 */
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
// [统一时间口径] 时间展示一律走 utils/time
import { formatDateTimeStandard } from '../../utils/time';
import { useAuth } from '../../contexts/AuthContext';
// [修复 2026-12-10] 制度审核 Tab 需与「制度牌」功能开关联动
import { useFeatures } from '../../contexts/FeaturesContext';
import { hasPermission, PERM_REGULATION_VIEW, PERM_STAFF_APPROVE, PERM_USER_APPROVE } from '../../utils/permissions';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
// [新增 2026-09-15] 红底白字待审角标 + 待审数量数据源（与左侧「信息审核」菜单同源）
import ReviewCountBadge from '../../components/ReviewCountBadge';
import { useReviewBadge } from '../../contexts/ReviewBadgeContext';
import StaffChangeReview from './StaffChangeReview';
// [新增 2026-11-05] 制度审核（制度来源人确认后发布）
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

// [统一时间口径] 原 new Date(value).toLocaleString() 会把后端无时区标记的 UTC 串
// 按浏览器本地时区解释（显示比实际少 8 小时），统一改走 utils/time
const formatTime = (value: string | null): string =>
  value ? formatDateTimeStandard(value) : '--';

/** 账号注册审核（原「信息审核」页的表格，逻辑不变） */
const RegistrationTable: React.FC = () => {
  const { message, modal } = App.useApp();
  const { token } = useToken();
  // [新增 2026-09-15] 审核完成后刷新待审角标，使 Tab 与左侧菜单数字立即减少
  const { refresh: refreshBadge } = useReviewBadge();
  const [status, setStatus] = useState<string>('pending');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<RegistrationRequestItem[]>([]);
  const [loading, setLoading] = useState(false);
  // [调整 2026-12-09] 由单一布尔改为「正在操作的记录 ID」：
  // 原先任一行提交时全表所有行的按钮同时 loading / disabled，看不出是哪一行在提交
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
          refreshBadge(); // [新增 2026-09-15] 待审角标即时减一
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
      refreshBadge(); // [新增 2026-09-15] 待审角标即时减一
    } catch (err) {
      message.error(getErrorMessage(err, '操作失败'));
    } finally {
      setActingId(null);
    }
  };

  const columns: ColumnsType<RegistrationRequestItem> = [
    {
      // [调整 2026-10-20] 工号 / 姓名 / 工种合并为「人员」一列（两行），8 列降到 6 列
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
      // [调整 2026-10-20] 审核信息固定 210px：不再用 max-content 自适应撑宽表格；
      // 审核人 / 时间一行，驳回原因一行，均单行截断 + tooltip 查看全文。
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
      // [调整 2026-10-20] 取消 fixed:'right'（表格已无横向滚动，固定列只会遮挡内容）
      // [调整 2026-12-10] 140 → 164：「通过 / 驳回」两个带图标按钮实测需 154~162px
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
            // [调整 2026-10-20] 移除 scroll={{ x: 'max-content' }}：max-content 会按最长文本撑宽，
            // 列宽合计（900px）本身已小于容器可用宽度，固定布局即可单屏完整展示。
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
  // [新增 2026-09-15] 各类待审数量（与左侧「信息审核」菜单同源，红底白字展示）
  const { registerCount, changeCount, regulationCount } = useReviewBadge();
  // [修复 2026-12-10] 制度审核 Tab 需与「制度牌」功能开关联动，且等开关数据加载完成再判定
  const { isEnabled, loading: featuresLoading } = useFeatures();
  const canRegister = hasPermission(user, PERM_USER_APPROVE);
  const canChange = hasPermission(user, PERM_STAFF_APPROVE);
  // [新增 2026-11-05] 制度审核：任何能查看制度的账号都可能是制度来源人
  // [修复 2026-12-10] 同时受「制度牌」功能开关约束：开关关闭后该 Tab 一并隐藏。
  // 此前只看权限，关闭制度牌后 Tab 仍然出现，点击/挂载即请求已被 403 的制度接口
  // （表现为「「制度牌」功能已被管理员关闭」+ 一个请求号）。
  const canRegulation = hasPermission(user, PERM_REGULATION_VIEW)
    && !featuresLoading
    && isEnabled('regulation');
  const focusId = Number(searchParams.get('id')) || undefined;

  const requestedTab = searchParams.get('tab');
  const allowedTabs: Record<string, boolean> = {
    register: canRegister, change: canChange, regulation: canRegulation,
  };
  // [修复 2026-11-05] 初始 Tab 必须落在有权限的项上：
  // 原先固定从 register 开始，仅有 regulation.view 的账号（如制度来源人）首次渲染时
  // activeKey 不匹配任何 Tab，页面内容区为空白，观感像「进不去/内容出不来」。
  const [tab, setTab] = useState<string>(() => {
    if (requestedTab && allowedTabs[requestedTab]) return requestedTab;
    return (['register', 'change', 'regulation'] as const).find((key) => allowedTabs[key]) || 'register';
  });

  // 站内信「去审核」深链：仅在 URL 明确指定且当前账号有权限时切换
  useEffect(() => {
    if (requestedTab && allowedTabs[requestedTab]) setTab(requestedTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTab, canRegister, canChange, canRegulation]);

  // 权限兜底：当前 Tab 无权限时切到第一个可用 Tab
  useEffect(() => {
    if (allowedTabs[tab]) return;
    const next = (['register', 'change', 'regulation'] as const).find((key) => allowedTabs[key]);
    if (next) setTab(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, canRegister, canChange, canRegulation]);

  const items = [
    canRegister
      ? {
          key: 'register',
          // [新增 2026-09-15] 与左侧菜单同一原则：Tab 标题右侧显示本类待审条数（红底白字）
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
          // [新增 2026-09-15] 变更审核同样展示自身的待审条数
          label: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              信息变更审核
              <ReviewCountBadge count={changeCount} />
            </span>
          ),
          children: <StaffChangeReview focusId={focusId} />,
        }
      : null,
    // [新增 2026-11-05] 制度审核：新增制度的来源人在这里确认后发布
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

  // [修复 2026-12-10] 一个可用 Tab 都没有（如仅有 regulation.view 且制度牌已被关闭）：
  // 直接回工作台，而不是停在没有任何内容的空白审核页。
  // 开关仍在加载时不判定，避免「制度审核是唯一可用 Tab」的账号被误弹走。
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
