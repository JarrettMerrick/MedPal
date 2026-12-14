import React, { useState, useEffect } from 'react';
import { Table, Tag, message } from 'antd';
import { getSignageHistory, getSignage } from '../../api/signage';
import type { SignageHistory as HistoryType, Signage } from '../../api/signage';
import { useNavigate, useParams } from 'react-router-dom';
import { formatDateTimeStandard } from '../../utils/time';
import { SIGNAGE_STATUS_MAP } from '../../constants/signageStatus';
import { signageFieldLabel, formatSignageFieldValue } from '../../constants/signageFields';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const SignageHistoryPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<HistoryType[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [signage, setSignage] = useState<Signage | null>(null);

  useEffect(() => {
    if (!id) return;
    getSignage(Number(id)).then(setSignage).catch(() => {});
    setLoading(true);
    getSignageHistory(Number(id), { page, page_size: 20 }).then((r) => { setHistory(r.items); setTotal(r.total); })
      .catch(() => message.error('获取历史失败')).finally(() => setLoading(false));
  }, [id, page]);

  const columns = [
    { title: '字段', dataIndex: 'field_name', key: 'field_name', width: 120, render: (v: string) => <Tag>{v ? signageFieldLabel(v) : '创建标识'}</Tag> },
    {
      title: '旧值', dataIndex: 'old_value', key: 'old_value', ellipsis: true,
      render: (v: string, r: HistoryType) => formatSignageFieldValue(r.field_name, v) || <span style={{ color: 'var(--text-placeholder)' }}>(空)</span>,
    },
    {
      title: '新值', dataIndex: 'new_value', key: 'new_value', ellipsis: true,
      render: (v: string, r: HistoryType) => formatSignageFieldValue(r.field_name, v) || <span style={{ color: 'var(--text-placeholder)' }}>(空)</span>,
    },
    { title: 'OA单号', dataIndex: 'oa_number', key: 'oa_number', width: 120 },
    { title: '变更人', dataIndex: 'changed_by', key: 'changed_by', width: 100 },
    { title: '变更时间', dataIndex: 'changed_at', key: 'changed_at', width: 180, render: (v: string) => formatDateTimeStandard(v) },
  ];

  return (
    <PageContainer maxWidth={960}>
      <PageHeader title="变更历史" onBack={() => navigate(-1)} />
      { }
      { }
      {signage && (
        <section className="panel">
          <div className="panel__head panel__head--tall">
            <div className="panel__heading">
              <span className="panel__title panel__title--lg">{signage.name}</span>
              <span className="panel__meta">
                编码 {signage.code} · 分类 {signage.category} · 状态{' '}
                <span className="person-card__type" style={{ display: 'inline-flex' }}>
                  <i
                    className="person-card__dot"
                    style={{
                      background: signage.status === 'severely_damaged'
                        ? 'var(--danger)'
                        : (signage.status === 'normal' || signage.status === 'removed')
                          ? 'var(--text-3)'
                          : 'var(--warn)',
                    }}
                  />
                  {(SIGNAGE_STATUS_MAP[signage.status] || { label: signage.status }).label}
                </span>
              </span>
            </div>
          </div>
        </section>
      )}
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">变更记录</span>
        </div>
        <div className="panel__body panel__body--flush">
          <Table columns={columns} dataSource={history} rowKey="id" loading={loading} pagination={{ current: page, pageSize: 20, total, onChange: setPage }} />
        </div>
      </section>
    </PageContainer>
  );
};

export default SignageHistoryPage;
