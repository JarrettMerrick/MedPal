

import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { usePageParams } from '../../hooks/usePageParams';
import { useCompositionInput } from '../../hooks/useCompositionInput';
import { Table, Button, Input, Select, Tag, Typography, Space, Empty, App, Flex, theme } from 'antd';
import { PlusOutlined, EyeOutlined, EditOutlined, DeleteOutlined, LockOutlined, FilePdfOutlined } from '@ant-design/icons';
import { getRegulations, getCategories, deleteRegulation } from '../../api/regulations';
import type { Regulation, RegulationCategory } from '../../types/regulation';
import { pickRegulationPdf } from '../../utils/regulationFile';
import RegulationPdfPreview from '../../components/RegulationPdfPreview';
import { formatDateTime } from '../../utils/time';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission, PERM_REGULATION_VIEW, PERM_REGULATION_CREATE, PERM_REGULATION_EDIT, PERM_REGULATION_DELETE } from '../../utils/permissions';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text } = Typography;
const { useToken } = theme;
const PAGE_SIZE = 15;

const REVIEW_META: Record<string, { color: string; label: string; tip: string }> = {
  pending: { color: 'gold', label: '待审核', tip: '待制度来源人审核确认，确认通过后才发布' },
  approved: { color: 'green', label: '已发布', tip: '已通过制度来源人确认并发布' },
  rejected: { color: 'red', label: '已驳回', tip: '来源人驳回，创建人修改后重新提交' },
};

const RegulationList: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { message, modal } = App.useApp();
  const { token } = useToken();

  const [items, setItems] = useState<Regulation[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<RegulationCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<{ regulationId: number; fileId: number; name: string } | null>(null);

  const { params, setParam, setParams } = usePageParams({
    page: '1',
    keyword: '',
    category: '0',
  });

  const page = Number(params.page);
  const keyword = params.keyword;
  const categoryFilter = Number(params.category);

  const {
    value: keywordInputValue,
    handleChange: handleKeywordChange,
    handleCompositionStart,
    handleCompositionEnd,
  } = useCompositionInput(keyword, (v) => setParam('keyword', v));

  const canView = hasPermission(user, PERM_REGULATION_VIEW);
  const canCreate = hasPermission(user, PERM_REGULATION_CREATE);
  const canEdit = hasPermission(user, PERM_REGULATION_EDIT);
  const canDelete = hasPermission(user, PERM_REGULATION_DELETE);

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await getRegulations({ keyword, category_id: categoryFilter, page, page_size: PAGE_SIZE });
      setItems(res.items);
      setTotal(res.total);
    } finally { setLoading(false); }
  };

  useEffect(() => { getCategories().then(setCategories).catch(() => {}); }, []);
  useEffect(() => { fetchData(); }, [page, categoryFilter, keyword]);

  const handleDelete = (id: number, name: string) => {
    modal.confirm({
      title: '确定要删除该制度吗？',
      content: `「${name}」删除后不可恢复。`,
      okText: '确认删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try { await deleteRegulation(id); message.success('删除成功'); fetchData(); }
        catch { message.error('删除失败'); }
      },
    });
  };

  if (!canView) {
    return (
      <Flex vertical align="center" justify="center" style={{ padding: token.paddingXL * 2 }}>
        <LockOutlined style={{ fontSize: 48, color: token.colorTextQuaternary, marginBottom: token.marginMD }} />
        <Text type="secondary" style={{ display: 'block', fontSize: token.fontSizeLG }}>无访问权限</Text>
        <Text type="secondary">您没有制度管理模块的访问权限，请联系超级管理员授权。</Text>
      </Flex>
    );
  }

  const columns = [
    { title: '序号', width: 72, render: (_: unknown, __: unknown, idx: number) => (page - 1) * PAGE_SIZE + idx + 1 },
    {
      title: '制度名称',
      dataIndex: 'name',
      key: 'name',
      onCell: () => ({
        style: { whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 200 } as React.CSSProperties,
      }),
    },
    { title: '所属类别', dataIndex: 'category_name', key: 'category_name', width: 120, render: (v: string) => v ? <Tag color="blue">{v}</Tag> : '-' },
    {
      title: '状态', dataIndex: 'review_status', key: 'review_status', width: 90,
      render: (v: string | null) => {
        const meta = REVIEW_META[v || 'approved'] || REVIEW_META.approved;
        return <Tag color={meta.color} title={meta.tip}>{meta.label}</Tag>;
      },
    },
    { title: '版本', dataIndex: 'version', key: 'version', width: 90, render: (v: string) => v || '-' },
    { title: '创建人', dataIndex: 'created_by', key: 'created_by', width: 100, render: (v: string) => v || '-' },
    { title: '最后修改', dataIndex: 'updated_at', key: 'updated_at', width: 150, render: (v: string) => v ? formatDateTime(v) : '-' },
    {
      title: '操作', key: 'actions', width: 280,
      render: (_: unknown, record: Regulation) => {
        const pdf = pickRegulationPdf(record.files);
        return (
          <Space size={4} wrap>
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => navigate(`/regulations/view/${record.id}`, { state: { returnTo: location.pathname + location.search } })}>查看</Button>
            {pdf && (
              <Button
                type="link"
                size="small"
                icon={<FilePdfOutlined />}
                onClick={() => setPreviewTarget({
                  regulationId: record.id,
                  fileId: pdf.file_id,
                  name: pdf.name || `${record.name}.pdf`,
                })}
              >
                在线预览
              </Button>
            )}
            { }
            {canEdit && (record.review_status || 'approved') !== 'pending' && (
              <Button type="link" size="small" icon={<EditOutlined />} onClick={() => navigate(`/regulations/edit/${record.id}`, { state: { returnTo: location.pathname + location.search } })}>编辑</Button>
            )}
            {canDelete && <Button type="link" danger size="small" icon={<DeleteOutlined />} onClick={() => handleDelete(record.id, record.name)}>删除</Button>}
          </Space>
        );
      },
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="上墙制度"
        extra={canCreate ? <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/regulations/new', { state: { returnTo: location.pathname + location.search } })}>新增制度</Button> : undefined}
      />

      <div className="filters">
        <Space wrap>
          <Input.Search
            id="regulation-search"
            placeholder="搜索制度名称..."
            value={keywordInputValue} 
            onChange={handleKeywordChange}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onSearch={() => setParam('page', '1')} 
            style={{ width: 260 }} 
          />
          <Select
            value={categoryFilter}
            onChange={(v) => setParams({ category: String(v), page: '1' })}
            placeholder="全部类别"
            style={{ minWidth: 160 }}
            options={[{ value: 0, label: '全部类别' }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
          />
        </Space>
      </div>

      <section className="panel">
        <div className="panel__body panel__body--flush">
      <Table
        dataSource={items}
        columns={columns}
        rowKey="id"
        loading={loading}
        locale={{ emptyText: <Empty description="暂无制度数据" /> }}
        pagination={{
          current: page,
          total,
          pageSize: PAGE_SIZE,
          onChange: (p) => setParam('page', String(p)),
          showTotal: (t) => `共 ${t} 条`,
          showSizeChanger: false,
        }}
      />
        </div>
      </section>

      { }
      <RegulationPdfPreview
        open={previewTarget !== null}
        regulationId={previewTarget?.regulationId}
        fileId={previewTarget?.fileId}
        fileName={previewTarget?.name}
        onClose={() => setPreviewTarget(null)}
      />
    </PageContainer>
  );
};

export default RegulationList;
