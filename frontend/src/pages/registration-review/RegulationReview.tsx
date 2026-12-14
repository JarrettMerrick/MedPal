// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 制度审核（信息审核页第三个 Tab）
 *
 * [新增 2026-11-05] 业务口径：
 *   - 新增制度时必须指定「制度来源人」，新增后为待审核，不发布、不可修改；
 *   - 制度来源人（或超级管理员兜底）在本页确认：通过 = 发布并解锁修改；驳回 = 退回修改；
 *   - 普通账号只看「我是来源人」的制度；超级管理员看全部。
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { App, Button, Input, Modal, Segmented, Space, Table, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';

import { listRegulationReviews, reviewRegulation } from '../../api/regulations';
import type { Regulation } from '../../types/regulation';
import { getErrorMessage } from '../../utils/format';
import { formatDateTimeStandard } from '../../utils/time';
import { useReviewBadge } from '../../contexts/ReviewBadgeContext';

const { Text } = Typography;
const { useToken } = theme;

const PAGE_SIZE = 10;

const STATUS_META: Record<string, { color: string; label: string }> = {
  pending: { color: 'gold', label: '待审核' },
  approved: { color: 'green', label: '已通过' },
  rejected: { color: 'red', label: '已驳回' },
};

const formatTime = (value?: string | null): string =>
  value ? formatDateTimeStandard(value) : '--';

const RegulationReview: React.FC = () => {
  const { message, modal } = App.useApp();
  const { token } = useToken();
  const { refresh: refreshBadge } = useReviewBadge();

  const [status, setStatus] = useState('pending');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<Regulation[]>([]);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [rejecting, setRejecting] = useState<Regulation | null>(null);
  const [reason, setReason] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await listRegulationReviews({ status, page, page_size: PAGE_SIZE });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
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

  const handleApprove = (record: Regulation) => {
    modal.confirm({
      title: `确认通过制度「${record.name}」？`,
      content: '通过后该制度将立即发布，并允许创建人继续修改。',
      okText: '通过并发布',
      onOk: async () => {
        setActing(true);
        try {
          await reviewRegulation(record.id, 'approve');
          message.success('已通过，制度已发布');
          load();
          refreshBadge();
        } catch (err) {
          message.error(getErrorMessage(err, '操作失败'));
        } finally {
          setActing(false);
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
    setActing(true);
    try {
      await reviewRegulation(rejecting.id, 'reject', reason.trim());
      message.success('已驳回，创建人可修改后重新提交');
      setRejecting(null);
      setReason('');
      load();
      refreshBadge();
    } catch (err) {
      message.error(getErrorMessage(err, '操作失败'));
    } finally {
      setActing(false);
    }
  };

  const columns: ColumnsType<Regulation> = [
    {
      title: '制度名称', key: 'name',
      render: (_, record) => (
        <div style={{ minWidth: 0 }}>
          <Link to={`/regulations/view/${record.id}`}>{record.name}</Link>
          <Text type="secondary" style={{ display: 'block', fontSize: token.fontSizeSM }}>
            {record.version || '-'}
            {record.category_name ? ` · ${record.category_name}` : ''}
          </Text>
        </div>
      ),
    },
    { title: '创建人', dataIndex: 'created_by', key: 'created_by', width: 110, render: (v: string) => v || '-' },
    {
      title: '提交时间', dataIndex: 'updated_at', key: 'updated_at', width: 150,
      render: (v: string | null) => formatTime(v),
    },
    {
      title: '状态', dataIndex: 'review_status', key: 'review_status', width: 90,
      render: (v: string | null) => {
        const meta = STATUS_META[v || 'pending'] || STATUS_META.pending;
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: '审核信息', key: 'review', width: 210,
      render: (_, record) =>
        !record.reviewed_by ? (
          <Text type="secondary">--</Text>
        ) : (
          <div style={{ minWidth: 0 }}>
            <Text style={{ display: 'block', fontSize: token.fontSizeSM }}>
              {record.reviewed_by} · {formatTime(record.reviewed_at)}
            </Text>
            {record.review_comment && (
              <Text
                type="danger"
                style={{ display: 'block', fontSize: token.fontSizeSM }}
                ellipsis={{ tooltip: `原因：${record.review_comment}` }}
              >
                原因：{record.review_comment}
              </Text>
            )}
          </div>
        ),
    },
    {
      // [调整 2026-12-10] 150 → 164：「通过 / 驳回」两个带图标按钮实测需 154~162px
      title: '操作', key: 'action', width: 164,
      render: (_, record) =>
        (record.review_status || 'pending') === 'pending' ? (
          <Space size={4}>
            <Button
              type="primary"
              size="small"
              icon={<CheckOutlined />}
              loading={acting}
              onClick={() => handleApprove(record)}
            >
              通过
            </Button>
            <Button
              danger
              size="small"
              icon={<CloseOutlined />}
              disabled={acting}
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
          您作为制度来源人的制度；审核通过后才发布、才允许创建人修改
        </Text>
      </div>

      <section className="panel">
        <div className="panel__body panel__body--flush">
          <Table<Regulation>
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
        title="驳回制度"
        okText="确认驳回"
        okButtonProps={{ danger: true, loading: acting }}
        cancelText="取消"
        onOk={handleReject}
        onCancel={() => { setRejecting(null); setReason(''); }}
      >
        {rejecting && (
          <div style={{ marginBottom: 12 }}>
            <Text>制度：{rejecting.name}（{rejecting.version || '-'}）</Text>
          </div>
        )}
        <Input.TextArea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="请填写驳回原因（创建人会在站内信与制度详情中看到）"
          maxLength={200}
          showCount
          rows={3}
        />
      </Modal>
    </div>
  );
};

export default RegulationReview;
