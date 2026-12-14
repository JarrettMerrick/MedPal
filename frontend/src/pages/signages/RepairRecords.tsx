import React, { useCallback, useEffect, useState } from 'react';
import { downloadBlob as downloadBlobCore } from '../../utils/fileUtils';
import {
  Table, Button, Input, Select, DatePicker, Space, Tag, Modal, message, Image, Spin,
  Drawer, Descriptions, Divider, Typography,
} from 'antd';
import { Link } from 'react-router-dom';
import { SearchOutlined, ReloadOutlined, FileExcelOutlined, FileTextOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import api from '../../api/client';
import {
  getSignageRepairList, getSignageRepairCount, getRepairsExportUrl,
} from '../../api/signage';
import type { SignageRepairListItem, RepairListParams } from '../../api/signage';
import { getActiveSuppliers } from '../../api/signage-settings';
import type { Supplier } from '../../api/signage-settings';
import { getOriginalUrl } from '../../utils/imageUtils';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { formatDateTimeStandard } from '../../utils/time';
import { formatPersonLabel } from '../../utils/person';

const { RangePicker } = DatePicker;
const { Text } = Typography;

async function downloadBlob(url: string, filename: string): Promise<void> {
  const response = await api.get(url.replace(/^\/api/, ''), { responseType: 'blob' });
  downloadBlobCore(response.data as Blob, filename);
}

import {
  useSignageRepairActions,
  SignageRepairButton,
  SignageCompleteButton,
} from '../../components/SignageRepairActions';
import { useSignageRepairBadge } from '../../contexts/SignageRepairBadgeContext';

const RepairRecords: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<SignageRepairListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  const [keyword, setKeyword] = useState('');
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [party, setParty] = useState<'vendor' | 'engineering' | undefined>();
  const [supplierId, setSupplierId] = useState<number | undefined>();
  const [status, setStatus] = useState<'in_progress' | 'completed' | undefined>();
  const [exporting, setExporting] = useState(false);
  const [exportModal, setExportModal] = useState<{ open: boolean; format: 'xlsx' | 'csv' | null }>({ open: false, format: null });
  const [detail, setDetail] = useState<SignageRepairListItem | null>(null);

  useEffect(() => {
    getActiveSuppliers().then(setSuppliers).catch(() => setSuppliers([]));
  }, []);

  const buildParams = useCallback((): RepairListParams => ({
    keyword: keyword.trim() || undefined,
    start_date: range?.[0]?.format('YYYY-MM-DD'),
    end_date: range?.[1]?.format('YYYY-MM-DD'),
    repair_party: party,
    supplier_id: party === 'vendor' ? supplierId : undefined,
    status,
  }), [keyword, range, party, supplierId, status]);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getSignageRepairList({ page, page_size: pageSize, ...buildParams() });
      setItems(r.items);
      setTotal(r.total);
    } catch {
      message.error('获取维修记录失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, buildParams]);

  useEffect(() => { fetchList(); }, [fetchList]);

  const handleSearch = () => { setPage(1); fetchList(); };

  const handleReset = () => {
    setKeyword('');
    setRange(null);
    setParty(undefined);
    setSupplierId(undefined);
    setStatus(undefined);
    setPage(1);
  };

  const openExportModal = (format: 'xlsx' | 'csv') => {
    setExportModal({ open: true, format });
  };

  const [exportCount, setExportCount] = useState<number | null>(null);

  useEffect(() => {
    if (!exportModal.open) return;
    setExportCount(null);
    getSignageRepairCount(buildParams())
      .then((r) => setExportCount(r.total))
      .catch(() => setExportCount(null));
  }, [exportModal.open, buildParams]);

  const confirmExport = async () => {
    const format = exportModal.format;
    if (!format) return;
    setExporting(true);
    try {
      await downloadBlob(getRepairsExportUrl(buildParams(), format), `维修记录.${format}`);
      message.success('导出成功');
      setExportModal({ open: false, format: null });
    } catch {
      message.error('导出失败');
    } finally {
      setExporting(false);
    }
  };

  const { refresh: refreshRepairBadge } = useSignageRepairBadge();
  const { openRepair, openComplete, modals, submitting } = useSignageRepairActions({
    onStarted: () => { fetchList(); refreshRepairBadge(); setDetail(null); },
    onCompleted: () => { fetchList(); refreshRepairBadge(); setDetail(null); },
  });

  const columns = [
    {
      title: '标识编码', dataIndex: 'code', key: 'code', width: 140,
      render: (code?: string) => code || '-',
    },
    {
      title: '标识名称', dataIndex: 'name', key: 'name', width: 170,
      render: (name?: string) => (
        <Text ellipsis={{ tooltip: name }}>{name || '-'}</Text>
      ),
    },
    {
      title: '位置', key: 'location', width: 180,
      render: (_: unknown, r: SignageRepairListItem) => {
        const text = [r.campus, r.building, r.floor].filter(Boolean).join(' / ') || '-';
        return <Text ellipsis={{ tooltip: text }}>{text}</Text>;
      },
    },
    {
      title: '维修部门', dataIndex: 'party_label', key: 'party_label', width: 130,
      render: (v: string | undefined, r: SignageRepairListItem) => (
        v ? <span>{v}{r.supplier_name ? `（${r.supplier_name}）` : ''}</span> : <Text type="secondary">-</Text>
      ),
    },
    {
      title: '维修前照片', key: 'before', width: 90, align: 'center' as const,
      render: (_: unknown, r: SignageRepairListItem) => {
        const photo = r.repair_photo_before || r.inspection_photo;
        if (!photo) {
          return <span style={{ color: 'var(--text-3)', fontSize: 12 }}>暂无现场照片</span>;
        }
        return (
          <Image
            src={getOriginalUrl(photo) || ''}
            alt={r.repair_photo_before ? '维修前' : '巡检现场'}
            width={48}
            height={48}
            style={{ objectFit: 'cover', borderRadius: 4 }}
          />
        );
      },
    },
    {
      title: '状态', dataIndex: 'status_label', key: 'status', width: 100,
      render: (v: string, r: SignageRepairListItem) => (
        <Space direction="vertical" size={0}>
          <Tag color={r.status === 'completed' ? 'green' : 'processing'} style={{ marginInlineEnd: 0 }}>
            {v}
          </Tag>
          { }
          {r.status === 'pending' && r.signage_status_label && (
            <Text type="secondary" style={{ fontSize: 12 }}>{r.signage_status_label}</Text>
          )}
        </Space>
      ),
    },
    {
      title: '操作', key: 'actions', width: 180,
      render: (_: unknown, r: SignageRepairListItem) => (
        <Space size={4}>
          {r.status === 'pending' && (
            <SignageRepairButton
              onClick={() => openRepair({
                signage_id: r.signage_id || r.id,
                name: r.name,
                code: r.code,
              })}
              disabled={submitting}
            />
          )}
          {r.status === 'in_progress' && (
            <SignageCompleteButton
              onClick={() => openComplete({
                repair_id: r.id,
                signage_id: r.signage_id,
                name: r.name,
                code: r.code,
              })}
              disabled={submitting}
            />
          )}
          <Button size="small" onClick={() => setDetail(r)}>查看详情</Button>
        </Space>
      ),
    },
  ];

  const personTime = (time?: string, name?: string, id?: string) => {
    if (!time) return '-';
    const who = name || id;
    return who ? `${formatDateTimeStandard(time)}（${who}）` : formatDateTimeStandard(time);
  };

  return (
    <PageContainer>
      <PageHeader title="标识维修" />
      <div className="filters">
        <Space wrap>
          <Input
            allowClear
            placeholder="标识编码 / 名称"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onPressEnter={handleSearch}
            style={{ width: 200 }}
          />
          <RangePicker
            value={range}
            onChange={(d) => setRange(d as [Dayjs, Dayjs] | null)}
            placeholder={['发起时间起', '发起时间止']}
          />
          <Select
            allowClear
            placeholder="维修部门"
            style={{ width: 150 }}
            value={party}
            onChange={(v) => { setParty(v); if (v !== 'vendor') setSupplierId(undefined); }}
            options={[
              { value: 'engineering', label: '工程部维修' },
              { value: 'vendor', label: '供应商维修' },
            ]}
          />
          {party === 'vendor' && (
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="选择供应商"
              style={{ width: 200 }}
              value={supplierId}
              onChange={setSupplierId}
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
            />
          )}
          <Select
            allowClear
            placeholder="维修状态"
            style={{ width: 150 }}
            value={status}
            onChange={setStatus}
            options={[
              { value: 'in_progress', label: '维修处理中' },
              { value: 'completed', label: '已完成' },
            ]}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>查询</Button>
          <Button icon={<ReloadOutlined />} onClick={handleReset}>重置</Button>
          <Button icon={<FileExcelOutlined />} onClick={() => openExportModal('xlsx')}>导出 Excel</Button>
          <Button icon={<FileTextOutlined />} onClick={() => openExportModal('csv')}>导出 CSV</Button>
        </Space>
      </div>

      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">维修记录</span>
          <span className="panel__meta">共 {total} 条</span>
        </div>
        <div className="panel__body panel__body--flush">
        <Table
          columns={columns}
          dataSource={items}
          rowKey={(r) => `${r.status}-${r.id}`}
          loading={loading}
          tableLayout="fixed"
          pagination={{
            current: page, pageSize, total,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); },
            showTotal: (t) => `共 ${t} 条`,
          }}
        />
        </div>
      </section>

      { }
      <Drawer
        title={detail ? `维修详情 · ${detail.code || ''}` : '维修详情'}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={640}
        extra={detail ? (
          <Space>
            {detail.status === 'pending' && (
              <SignageRepairButton
                disabled={submitting}
                onClick={() => openRepair({
                  signage_id: detail.signage_id || detail.id,
                  name: detail.name,
                  code: detail.code,
                })}
              />
            )}
            {detail.status === 'in_progress' && (
              <SignageCompleteButton
                disabled={submitting}
                onClick={() => openComplete({
                  repair_id: detail.id,
                  signage_id: detail.signage_id,
                  name: detail.name,
                  code: detail.code,
                })}
              />
            )}
          </Space>
        ) : null}
      >
        {detail && (
          <>
            { }
            <Descriptions column={1} bordered size="small" styles={{ label: { width: 110 } }}>
              <Descriptions.Item label="标识编码">{detail.code || '-'}</Descriptions.Item>
              <Descriptions.Item label="标识名称">{detail.name || '-'}</Descriptions.Item>
              <Descriptions.Item label="标识分类">{detail.category || '-'}</Descriptions.Item>
              <Descriptions.Item label="位置">
                {[detail.campus, detail.building, detail.floor].filter(Boolean).join(' / ') || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="标识状态">{detail.signage_status_label || '-'}</Descriptions.Item>
              <Descriptions.Item label="维修状态">
                <Tag
                  color={detail.status === 'completed' ? 'green' : 'processing'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {detail.status_label}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="维修部门">{detail.party_label || '-'}</Descriptions.Item>
              <Descriptions.Item label="供应商">{detail.supplier_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="OA 单号">{detail.oa_number || '-'}</Descriptions.Item>
              <Descriptions.Item label="发起">
                {personTime(detail.started_at, detail.started_by_name, detail.started_by)}
              </Descriptions.Item>
              <Descriptions.Item label="完成">
                {personTime(detail.completed_at, detail.completed_by_name, detail.completed_by)}
              </Descriptions.Item>
              <Descriptions.Item label="维修时长">
                {detail.duration_hours === null || detail.duration_hours === undefined
                  ? '-'
                  : `${detail.duration_hours} 小时`}
              </Descriptions.Item>
            </Descriptions>

            { }
            <Divider orientation="left" plain>维修前照片</Divider>
            {detail.repair_photo_before ? (
              <>
                {detail.repair_photo_before_from_inspection && (
                  <Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                    来源：异常提交 / 巡检照片
                    {detail.inspection_date
                      ? `（${detail.inspection_date}${detail.inspection_inspector || detail.inspection_inspector_name ? ` · ${formatPersonLabel(detail.inspection_inspector_name, detail.inspection_inspector)}` : ''}）`
                      : ''}
                  </Text>
                )}
                <Image
                  src={getOriginalUrl(detail.repair_photo_before) || ''}
                  alt="维修前"
                  width={240}
                  style={{ borderRadius: 6, objectFit: 'cover' }}
                />
              </>
            ) : (
              <Text type="secondary">暂无现场照片</Text>
            )}

            <Divider orientation="left" plain>维修后照片</Divider>
            {detail.repair_photo ? (
              <Image
                src={getOriginalUrl(detail.repair_photo) || ''}
                alt="维修后"
                width={240}
                style={{ borderRadius: 6, objectFit: 'cover' }}
              />
            ) : (
              <Text type="secondary">暂无现场照片</Text>
            )}

            <Divider />
            <Link to={`/signages/${detail.signage_id}`}>查看该标识的完整信息</Link>
          </>
        )}
      </Drawer>

      { }
      {modals}

      { }
      <Modal
        title="确认导出范围"
        open={exportModal.open}
        onOk={confirmExport}
        onCancel={() => setExportModal({ open: false, format: null })}
        confirmLoading={exporting}
        okText="确认导出"
        cancelText="取消"
      >
        <p>将按当前筛选条件导出维修记录（{exportModal.format === 'xlsx' ? 'Excel' : 'CSV'}）：</p>
        <ul style={{ fontSize: 13, color: 'var(--text-2)' }}>
          <li>关键词：{keyword.trim() || '不限'}</li>
          <li>日期范围：{range ? `${range[0].format('YYYY-MM-DD')} ~ ${range[1].format('YYYY-MM-DD')}` : '不限'}</li>
          <li>维修部门：{party === 'vendor' ? `供应商维修${supplierId ? `（${suppliers.find((s) => s.id === supplierId)?.name || ''}）` : ''}` : party === 'engineering' ? '工程部维修' : '不限'}</li>
          <li>维修状态：{status === 'in_progress' ? '维修处理中' : status === 'completed' ? '已完成' : '不限'}</li>
        </ul>
        <p style={{ marginTop: 12 }}>
          预计导出条数：
          {exportCount === null ? <Spin size="small" /> : <b>{exportCount}</b>}
        </p>
      </Modal>
    </PageContainer>
  );
};

export default RepairRecords;
