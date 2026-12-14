
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App, Button, Card, Col, DatePicker, Input, Modal, Popconfirm, Row, Select, Space, Table,
  Tag, Tooltip, Typography, Upload,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { UploadFile } from 'antd';
import {
  DeleteOutlined, DownloadOutlined, InboxOutlined, RollbackOutlined, SearchOutlined,
  StarFilled, StarOutlined, TagsOutlined, UploadOutlined,
} from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import { getErrorMessage } from '../../api/client';

import { useAuth } from '../../contexts/AuthContext';
import { useUploadProgress } from '../../contexts/UploadProgressContext';
import {
  hasPermission, PERM_FILE_DELETE, PERM_FILE_EDIT, PERM_FILE_UPLOAD, PERM_FILE_VIEW,
  PERM_FILE_VIEW_ALL, PERM_SIGNAGE_CATEGORY,
} from '../../utils/permissions';
import {
  batchDeleteFiles, batchPurgeFiles, batchRestoreFiles, batchSetCategory, batchSetStandard,
  batchSetTags, downloadFilesZip, getDesignFileSummary, listDesignFiles, listFileCategories,
  listFileTags, uploadDesignFiles,
} from '../../api/designFiles';
import type {
  DesignFileItem, DesignFileListParams, DesignFileSummary, FileCategoryItem, FileTag,
} from '../../api/designFiles';
import { downloadBlob, downloadDesignFile, fileExtLabel, formatFileSize } from '../../utils/fileUtils';
import { formatDateTimeStandard } from '../../utils/time';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import SafeImage from '../../components/SafeImage';
import CategoryTree from './components/CategoryTree';
import type { CategorySelection } from './components/CategoryTree';
import TagManagerModal from './components/TagManagerModal';
import CategoryManagerModal from './components/CategoryManagerModal';
import FileDetailDrawer from './components/FileDetailDrawer';

const { Text } = Typography;

async function readBlobErrorDetail(error: unknown): Promise<string> {
  const data = (error as { response?: { data?: unknown } } | undefined)?.response?.data;
  if (!(data instanceof Blob)) {
    const detail = (data as { detail?: unknown } | undefined)?.detail;
    return typeof detail === 'string' ? detail : '';
  }
  try {
    const parsed = JSON.parse(await data.text()) as { detail?: unknown };
    if (typeof parsed?.detail === 'string') return parsed.detail;
    if (Array.isArray(parsed?.detail)) {
      return parsed.detail
        .map((item: unknown) => (item as { msg?: unknown })?.msg)
        .filter((msg): msg is string => typeof msg === 'string')
        .join('；');
    }
  } catch {
  }
  return '';
}
const { RangePicker } = DatePicker;

const DesignFileManager: React.FC = () => {
  const { user } = useAuth();
  const canView = hasPermission(user, PERM_FILE_VIEW);
  const canUpload = hasPermission(user, PERM_FILE_UPLOAD);
  const canEdit = hasPermission(user, PERM_FILE_EDIT);
  const canDelete = hasPermission(user, PERM_FILE_DELETE);
  const canViewAllFiles = hasPermission(user, PERM_FILE_VIEW_ALL);
  const canManageCategory = hasPermission(user, PERM_SIGNAGE_CATEGORY);
  const { message, modal } = App.useApp();
  const { trackUpload } = useUploadProgress();

  const [selection, setSelection] = useState<CategorySelection>({ kind: 'all' });
  const [keyword, setKeyword] = useState('');
  const [tagFilter, setTagFilter] = useState<number[]>([]);
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [items, setItems] = useState<DesignFileItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [categories, setCategories] = useState<FileCategoryItem[]>([]);
  const [tags, setTags] = useState<FileTag[]>([]);
  const [summary, setSummary] = useState<DesignFileSummary | null>(null);

  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>([]);
  const [zipping, setZipping] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [detailFileId, setDetailFileId] = useState<number | null>(null);

  const [uploadFiles, setUploadFiles] = useState<UploadFile[]>([]);
  const [uploadCategoryId, setUploadCategoryId] = useState<number | undefined>(undefined);
  const [uploadStandard, setUploadStandard] = useState(false);
  const [uploading, setUploading] = useState(false);

  const isTrash = selection.kind === 'trash';

  const buildParams = useCallback((): DesignFileListParams => {
    const params: DesignFileListParams = {
      page,
      page_size: pageSize,
      keyword: keyword.trim() || undefined,
      tag_ids: tagFilter.length ? tagFilter : undefined,
      only_deleted: isTrash,
    };
    if (selection.kind === 'category') params.category_id = selection.id;
    if (selection.kind === 'uncategorized') params.uncategorized = true;
    if (selection.kind === 'standard') params.is_standard = true;
    if (range?.[0]) params.start_date = range[0].format('YYYY-MM-DD');
    if (range?.[1]) params.end_date = range[1].format('YYYY-MM-DD');
    return params;
  }, [page, pageSize, keyword, tagFilter, selection, range, isTrash]);

  const fetchFiles = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listDesignFiles(buildParams());
      setItems(data.items);
      setTotal(data.total);
    } catch {
      message.error('获取文件列表失败');
    } finally {
      setLoading(false);
    }
  }, [buildParams, message]);

  const fetchTaxonomy = useCallback(async () => {
    try {
      const [categoryRes, tagRes, summaryRes] = await Promise.all([
        listFileCategories(), listFileTags(), getDesignFileSummary(),
      ]);
      setCategories(categoryRes.items);
      setTags(tagRes.items);
      setSummary(summaryRes);
    } catch {
    }
  }, []);

  useEffect(() => { if (canView) fetchFiles(); }, [canView, fetchFiles]);
  useEffect(() => { if (canView) fetchTaxonomy(); }, [canView, fetchTaxonomy]);

  useEffect(() => {
    setPage(1);
    setSelectedKeys([]);
  }, [selection, keyword, tagFilter, range]);

  const refreshAll = () => {
    fetchFiles();
    fetchTaxonomy();
  };

  const categoryOptions = useMemo(
    () => categories.map((category) => ({
      value: category.id,
      label: category.is_active ? category.name : `${category.name}（已禁用）`,
    })),
    [categories],
  );

  const tagOptions = useMemo(
    () => tags.map((tag) => ({ value: tag.id, label: `${tag.group_name}：${tag.name}` })),
    [tags],
  );

  const currentCategoryName = useMemo(() => {
    if (selection.kind !== 'category') return null;
    const found = categoryOptions.find((option) => option.value === selection.id);
    return found ? found.label.trim() : null;
  }, [selection, categoryOptions]);


  const ids = selectedKeys.map((key) => Number(key));

  const handleBatchCategory = async (categoryId: number) => {
    if (!ids.length) return;
    try {
      const result = await batchSetCategory(ids, categoryId);
      message.success(`已将 ${result.updated} 个文件移动到新分类`);
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '批量移动失败'));
    }
  };

  const handleBatchTags = async (tagIds: number[]) => {
    if (!ids.length || !tagIds.length) return;
    try {
      const result = await batchSetTags(ids, tagIds, []);
      message.success(`已为 ${ids.length} 个文件新增 ${result.added} 个标签关联`);
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '批量打标签失败'));
    }
  };

  const handleBatchStandard = async (isStandard: boolean) => {
    if (!ids.length) return;
    try {
      const result = await batchSetStandard(ids, isStandard);
      message.success(`已${isStandard ? '标记' : '取消标记'} ${result.updated} 个文件`);
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '操作失败'));
    }
  };

  const handleBatchDelete = async () => {
    if (!ids.length) return;
    try {
      const result = await batchDeleteFiles(ids);
      if (result.blocked.length) {
        message.warning(
          `${result.deleted} 个文件已移入回收站；${result.blocked.length} 个文件被标识引用，未删除`,
        );
      } else {
        message.success(`已将 ${result.deleted} 个文件移入回收站`);
      }
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '批量删除失败'));
    }
  };

  const handleBatchRestore = async () => {
    if (!ids.length) return;
    try {
      const result = await batchRestoreFiles(ids);
      message.success(`已恢复 ${result.restored} 个文件`);
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '批量恢复失败'));
    }
  };

  const handleBatchPurge = async () => {
    if (!ids.length) return;
    try {
      const result = await batchPurgeFiles(ids);
      if (result.blocked.length) {
        message.warning(
          `${result.purged} 个文件已彻底删除；${result.blocked.length} 个被标识引用，未删除`,
        );
      } else {
        message.success(`已彻底删除 ${result.purged} 个文件`);
      }
      setSelectedKeys([]);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '批量彻底删除失败'));
    }
  };

  const handleBatchDownload = async () => {
    if (!ids.length) return;
    setZipping(true);
    try {
      const result = await downloadFilesZip(ids);
      downloadBlob(result.blob, result.filename);
      if (result.skipped > 0) {
        message.warning(
          `已打包 ${result.packed} 个文件；${result.skipped} 个文件在服务器上缺失，已跳过`,
        );
      } else {
        message.success(`已打包 ${result.packed} 个文件，开始下载`);
      }
    } catch (error) {
      message.error((await readBlobErrorDetail(error)) || '打包下载失败');
    } finally {
      setZipping(false);
    }
  };


  const handleUpload = async () => {
    const files = uploadFiles
      .map((item) => item.originFileObj as File | undefined)
      .filter((file): file is File => Boolean(file));
    if (!files.length) {
      message.warning('请先选择要上传的文件');
      return;
    }
    setUploading(true);
    try {
      const result = await trackUpload(
        files.length === 1 ? files[0].name : `${files.length} 个文件`,
        (onProgress) => uploadDesignFiles(files, {
          category_id: uploadCategoryId,
          is_standard: uploadStandard,
          onProgress,
        }),
      );
      if (result.errors.length) {
        modal.warning({
          title: `上传完成：成功 ${result.total} 个，失败 ${result.errors.length} 个`,
          content: (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {result.errors.map((err, index) => (
                <li key={index}>{err.filename || '未知文件'}：{err.detail}</li>
              ))}
            </ul>
          ),
        });
      } else {
        message.success(`已上传 ${result.total} 个文件`);
      }
      setUploadOpen(false);
      setUploadFiles([]);
      setUploadStandard(false);
      setUploadCategoryId(undefined);
      refreshAll();
    } catch (error) {
      message.error(getErrorMessage(error, '上传失败'));
    } finally {
      setUploading(false);
    }
  };


  const columns: ColumnsType<DesignFileItem> = [
    {
      title: '预览', key: 'thumbnail', width: 80, align: 'center',
      render: (_, record) => {
        const thumb = record.thumbnail_path;
        if (record.preview_type === 'image' && thumb) {
          return (
            <div className="file-thumb">
              <SafeImage
                src={thumb}
                alt={record.name}
                useThumbnail={false}
                preview={false}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                wrapperStyle={{ width: '100%', height: '100%' }}
              />
            </div>
          );
        }
        return (
          <div className="file-thumb file-thumb--ext">
            <span>{fileExtLabel(record.file_ext)}</span>
          </div>
        );
      },
    },
    {
      title: '文件名称', key: 'name',
      render: (_, record) => (
        <div className="file-name-cell" style={{ minWidth: 0 }}>
          <a
            onClick={() => setDetailFileId(record.id)}
            title={record.name}
            style={{
              display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
          >
            {record.name}
          </a>
          <Space size={4} style={{ marginTop: 2 }} wrap>
            {record.is_standard && (
              <Tag color="gold" icon={<StarFilled />} style={{ marginInlineEnd: 0 }}>标准</Tag>
            )}
            {record.ref_count > 0 && (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>引用 {record.ref_count}</Tag>
            )}
            <Text type="secondary" style={{ fontSize: 12 }}>{fileExtLabel(record.file_ext)}</Text>
          </Space>
        </div>
      ),
    },
    {
      title: '分类', key: 'category', width: 110,
      render: (_, record) => record.category_name
        ? (
          <Tag style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', marginInlineEnd: 0 }}>
            {record.category_name}
          </Tag>
        )
        : <Text type="secondary">未分类</Text>,
    },
    {
      title: '标签', key: 'tags', width: 130,
      render: (_, record) => {
        if (!record.tags.length) return <Text type="secondary">-</Text>;
        const shown = record.tags.slice(0, 2);
        const rest = record.tags.slice(2);
        return (
          <Space size={4} wrap>
            {shown.map((tag) => (
              <Tag key={tag.id} color={tag.color || 'default'} style={{ marginInlineEnd: 0 }}>
                {tag.name}
              </Tag>
            ))}
            {rest.length > 0 && (
              <Tooltip title={rest.map((t) => t.name).join('、')}>
                <Tag style={{ marginInlineEnd: 0 }}>+{rest.length}</Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: '大小', dataIndex: 'file_size', key: 'size', width: 80,
      render: (value: number | null) => formatFileSize(value),
    },
    {
      title: '上传', key: 'uploader', width: 140,
      render: (_, record) => (
        <div style={{ fontSize: 12, lineHeight: 1.6, minWidth: 0 }}>
          <Text
            style={{ display: 'block', fontSize: 12 }}
            ellipsis={{ tooltip: record.uploader_name || record.uploader_id || '未知' }}
          >
            {record.uploader_name || record.uploader_id || '未知'}
          </Text>
          <Text
            type="secondary"
            style={{ display: 'block', fontSize: 12 }}
            ellipsis={{ tooltip: record.created_at ? formatDateTimeStandard(record.created_at) : '-' }}
          >
            {record.created_at ? formatDateTimeStandard(record.created_at) : '-'}
          </Text>
        </div>
      ),
    },
    {
      title: '操作', key: 'actions', width: 110,
      render: (_, record) => (
        <Space size={2}>
          <Button type="link" size="small" style={{ paddingInline: 4 }} onClick={() => setDetailFileId(record.id)}>
            详情
          </Button>
          <Tooltip title="下载">
            <Button
              type="link" size="small" icon={<DownloadOutlined />}
              onClick={() => downloadDesignFile(record.id, record.name)}
            />
          </Tooltip>
        </Space>
      ),
    },
  ];

  if (!canView) {
    return (
      <PageContainer>
        <PageHeader title="文件管理" />
        <Card><Text type="secondary">你没有文件库的查看权限（file.view），请联系管理员分配。</Text></Card>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="文件管理"
        extra={
          <Space>
            <Button icon={<TagsOutlined />} onClick={() => setTagManagerOpen(true)}>
              标签管理
            </Button>
            {canUpload && (
              <Button type="primary" icon={<UploadOutlined />} onClick={() => setUploadOpen(true)}>
                上传文件
              </Button>
            )}
          </Space>
        }
      />

      { }
      {!canViewAllFiles && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="当前仅展示与你相关的文件"
          description="未授予「查看全部文件」权限时，只能看到本人上传的文件，以及被制度、宣传物料引用的文件。需要查看全部请联系系统管理员在角色管理中授权。"
        />
      )}

      <Row gutter={16} align="stretch">
        { }
        <Col xs={24} lg={6} xl={5}>
          <Card size="small" className="file-category-card">
            { }
            <CategoryTree
              categories={categories}
              selection={selection}
              onSelect={setSelection}
              summary={summary}
              canManageCategory={canManageCategory}
              onManage={() => setCategoryManagerOpen(true)}
            />
          </Card>
        </Col>

        { }
        <Col xs={24} lg={18} xl={19}>
          <Card size="small">
            <Space wrap style={{ marginBottom: 12 }}>
              <Input
                allowClear
                placeholder="搜索文件名 / 备注 / 引用该文件的标识"
                prefix={<SearchOutlined />}
                style={{ width: 260 }}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onPressEnter={() => fetchFiles()}
              />
              <Select
                mode="multiple"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="按标签筛选（多选为「同时包含」）"
                style={{ minWidth: 220, maxWidth: 360 }}
                value={tagFilter}
                onChange={setTagFilter}
                options={tagOptions}
              />
              <RangePicker
                value={range}
                onChange={(value) => setRange(value as [Dayjs, Dayjs] | null)}
                placeholder={['上传起', '上传止']}
              />
              <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchFiles()}>查询</Button>
              <Button
                onClick={() => { setKeyword(''); setTagFilter([]); setRange(null); setSelection({ kind: 'all' }); }}
              >
                重置
              </Button>
            </Space>

            <div className="file-list__meta">
              <Text type="secondary">
                {selection.kind === 'trash' && '回收站：'}
                {selection.kind === 'standard' && '标准设计文件：'}
                {selection.kind === 'uncategorized' && '未分类：'}
                {currentCategoryName ? `${currentCategoryName}：` : ''}
                共 {total} 个文件
                {summary ? ` · 占用 ${formatFileSize(summary.total_size)}` : ''}
              </Text>
            </div>

            { }
            {selectedKeys.length > 0 && (
              <div className="file-batch-bar">
                <Text strong>已选 {selectedKeys.length} 项</Text>
                {isTrash ? (
                  <>
                    <Popconfirm
                      title={`恢复选中的 ${selectedKeys.length} 个文件？`}
                      okText="确认恢复" cancelText="取消" onConfirm={handleBatchRestore}
                    >
                      <Button size="small" icon={<RollbackOutlined />} disabled={!canDelete}>恢复</Button>
                    </Popconfirm>
                    <Popconfirm
                      title={`彻底删除选中的 ${selectedKeys.length} 个文件？`}
                      description="将删除全部历史版本与磁盘文件，不可恢复。"
                      okText="彻底删除" cancelText="取消" okButtonProps={{ danger: true }}
                      onConfirm={handleBatchPurge}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} disabled={!canDelete}>彻底删除</Button>
                    </Popconfirm>
                  </>
                ) : (
                  <>
                    <Select
                      placeholder="移动到分类"
                      style={{ width: 170 }}
                      disabled={!canEdit}
                      options={categoryOptions}
                      value={undefined}
                      onChange={handleBatchCategory}
                    />
                    <Select
                      mode="multiple"
                      placeholder="批量打标签"
                      style={{ minWidth: 190, maxWidth: 280 }}
                      disabled={!canEdit}
                      options={tagOptions}
                      value={[]}
                      onChange={handleBatchTags}
                    />
                    <Button
                      size="small" icon={<StarOutlined />} disabled={!canEdit}
                      onClick={() => handleBatchStandard(true)}
                    >
                      标记标准
                    </Button>
                    <Button
                      size="small" disabled={!canEdit}
                      onClick={() => handleBatchStandard(false)}
                    >
                      取消标准
                    </Button>
                    { }
                    <Button
                      size="small" icon={<DownloadOutlined />}
                      loading={zipping}
                      onClick={handleBatchDownload}
                    >
                      批量下载
                    </Button>
                    <Popconfirm
                      title={`将选中的 ${selectedKeys.length} 个文件移入回收站？`}
                      description="被标识引用的文件会被自动跳过。"
                      okText="移入回收站" cancelText="取消"
                      onConfirm={handleBatchDelete}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} disabled={!canDelete}>删除</Button>
                    </Popconfirm>
                  </>
                )}
                <Button size="small" type="text" onClick={() => setSelectedKeys([])}>取消选择</Button>
              </div>
            )}

            <Table<DesignFileItem>
              rowKey="id"
              size="small"
              loading={loading}
              dataSource={items}
              columns={columns}
              tableLayout="fixed"
              rowSelection={{
                selectedRowKeys: selectedKeys,
                onChange: setSelectedKeys,
              }}
              onRow={(record) => ({
                onDoubleClick: () => setDetailFileId(record.id),
              })}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                showTotal: (value) => `共 ${value} 条`,
                onChange: (nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); },
              }}
            />
          </Card>
        </Col>
      </Row>

      { }
      <Modal
        title="上传文件到文件库"
        open={uploadOpen}
        onOk={handleUpload}
        onCancel={() => setUploadOpen(false)}
        confirmLoading={uploading}
        okText="开始上传"
        cancelText="取消"
        width={640}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Upload.Dragger
            multiple
            fileList={uploadFiles}
            beforeUpload={() => false}
            onChange={({ fileList }) => setUploadFiles(fileList)}
            accept=".jpg,.jpeg,.png,.webp,.ai,.pdf,.psd,.cdr,.eps,.zip"
          >
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">点击或拖拽文件到此处（支持多选）</p>
            <p className="ant-upload-hint">
              支持 JPG / PNG / WebP / AI / PDF / PSD / CDR / EPS / ZIP，单文件不超过 20MB
            </p>
          </Upload.Dragger>

          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>所属分类</Text>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="未分类（可稍后整理）"
              style={{ width: '100%' }}
              value={uploadCategoryId}
              onChange={setUploadCategoryId}
              options={categoryOptions}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Text strong>标记为标准设计文件</Text>
            <Select
              style={{ width: 120 }}
              value={uploadStandard ? 'yes' : 'no'}
              onChange={(value) => setUploadStandard(value === 'yes')}
              options={[
                { value: 'no', label: '否' },
                { value: 'yes', label: '是' },
              ]}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              标记后可在标识编辑页搜索复用（引用共享，不复制文件）
            </Text>
          </div>
        </Space>
      </Modal>

      { }
      <TagManagerModal
        open={tagManagerOpen}
        tags={tags}
        canEdit={canEdit}
        onClose={() => setTagManagerOpen(false)}
        onChanged={() => { fetchTaxonomy(); fetchFiles(); }}
      />

      { }
      <CategoryManagerModal
        open={categoryManagerOpen}
        categories={categories}
        onClose={() => setCategoryManagerOpen(false)}
        onChanged={() => { fetchTaxonomy(); fetchFiles(); }}
      />

      { }
      <FileDetailDrawer
        fileId={detailFileId}
        open={detailFileId !== null}
        canEdit={canEdit}
        canDelete={canDelete}
        categories={categories}
        tags={tags}
        onClose={() => setDetailFileId(null)}
        onChanged={refreshAll}
      />
    </PageContainer>
  );
};

export default DesignFileManager;
