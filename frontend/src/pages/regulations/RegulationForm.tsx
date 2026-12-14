

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { Alert, Form, Input, Select, Button, Modal, Card, Space, App, Flex, theme, List, Typography, Tag } from 'antd';
import { DeleteOutlined, LinkOutlined } from '@ant-design/icons';
import {
  createCategory, createRegulation, deleteCategory, getCategories, getRegulation,
  getRegulationSourceOptions, updateCategory, updateRegulation,
} from '../../api/regulations';
import type { RegulationCategory, RegulationReviewStatus, RegulationSourceOption } from '../../types/regulation';
import { getErrorMessage } from '../../utils/format';
import RichTextEditor from '../../components/RichTextEditor';
import { isPdfExt } from '../../utils/regulationFile';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import TaskFilePicker from '../../components/TaskFilePicker';
import type { PickedFile } from '../../components/TaskFilePicker';

const { Text } = Typography;

const { useToken } = theme;

interface RegulationFormValues {
  name: string;
  category_id?: number;
  version?: string;
  content?: string;
  source_user_id: string;
}

const RegulationForm: React.FC = () => {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const location = useLocation();
  const { message } = App.useApp();
  const { token } = useToken();
  const [form] = Form.useForm();

  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;

  const [categories, setCategories] = useState<RegulationCategory[]>([]);
  const [saving, setSaving] = useState(false);
  const [showCatModal, setShowCatModal] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatCode, setNewCatCode] = useState('');
  const [catSaving, setCatSaving] = useState(false);
  const [editingCatId, setEditingCatId] = useState<number | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [editingCatCode, setEditingCatCode] = useState('');
  const [linkedFiles, setLinkedFiles] = useState<PickedFile[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [sourceOptions, setSourceOptions] = useState<RegulationSourceOption[]>([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<RegulationReviewStatus | null>(null);
  const [currentSource, setCurrentSource] = useState<RegulationSourceOption | null>(null);
  const sourceSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchCategories = async () => {
    try { setCategories(await getCategories()); } catch {  }
  };

  useEffect(() => { fetchCategories(); }, []);

  const fetchSourceOptions = async (keyword?: string) => {
    setSourceLoading(true);
    try {
      setSourceOptions(await getRegulationSourceOptions(keyword));
    } catch {
      setSourceOptions([]);
    } finally {
      setSourceLoading(false);
    }
  };

  useEffect(() => {
    fetchSourceOptions();
    return () => {
      if (sourceSearchTimer.current) clearTimeout(sourceSearchTimer.current);
    };
  }, []);

  const handleSourceSearch = (keyword: string) => {
    if (sourceSearchTimer.current) clearTimeout(sourceSearchTimer.current);
    sourceSearchTimer.current = setTimeout(() => { fetchSourceOptions(keyword.trim() || undefined); }, 300);
  };

  useEffect(() => {
    if (isEdit && id) {
      getRegulation(Number(id)).then((res) => {
        form.setFieldsValue({
          name: res.name,
          category_id: res.category_id || undefined,
          version: res.version || '',
          content: res.content || '',
          source_user_id: res.source_user_id || undefined,
        });
        setReviewStatus((res.review_status as RegulationReviewStatus) || 'approved');
        setCurrentSource(res.source_user_id ? {
          employee_id: res.source_user_id,
          name: res.source_name || res.source_user_id,
          department: '',
        } : null);
        setLinkedFiles((res.files || []).map((row) => ({
          id: row.file_id,
          name: row.name || `文件 #${row.file_id}`,
          file_ext: row.file_ext ?? null,
          is_deleted: row.is_deleted ?? false,
        })));
      });
    }
  }, [id, isEdit, form]);

  const handleSave = async (values: RegulationFormValues) => {
    setSaving(true);
    try {
      const data: Record<string, unknown> = {
        ...values,
        category_id: values.category_id || null,
        version: values.version?.trim() || null,
        content: values.content?.trim() || null,
        file_ids: linkedFiles.map((item) => item.id),
      };
      if (values.category_id) {
        const cat = categories.find((c) => c.id === values.category_id);
        data.category_name = cat?.name || null;
      }
      if (isEdit && id) await updateRegulation(Number(id), data);
      else await createRegulation(data);
      message.success(
        isEdit
          ? (reviewStatus === 'rejected' ? '已重新提交，待制度来源人确认后发布' : '修改成功')
          : '已提交，待制度来源人审核确认后发布',
      );
      navigate(returnTo || '/regulations');
    } catch (err) { message.error(getErrorMessage(err, '保存失败')); }
    finally { setSaving(false); }
  };

  const sourceSelectOptions = (() => {
    const map = new Map(sourceOptions.map((item) => [item.employee_id, item]));
    if (currentSource && !map.has(currentSource.employee_id)) {
      map.set(currentSource.employee_id, currentSource);
    }
    return Array.from(map.values()).map((item) => ({
      value: item.employee_id,
      label: `${item.name}（${item.employee_id}）${item.department ? ` · ${item.department}` : ''}`,
    }));
  })();

  const handleAddCategory = async () => {
    if (!newCatName.trim()) { message.warning('请输入类别名称'); return; }
    if (!/^[A-Z]{3}$/.test(newCatCode)) { message.warning('类别代码必须为3位大写英文字母'); return; }
    setCatSaving(true);
    try {
      const newCat = await createCategory(newCatName.trim(), newCatCode);
      setCategories((prev) => [...prev, newCat]);
      form.setFieldsValue({ category_id: newCat.id });
      setNewCatName(''); setNewCatCode('');
      setShowCatModal(false);
      message.success('类别添加成功');
    } catch { message.error('添加类别失败'); }
    finally { setCatSaving(false); }
  };

  const handleStartEditCategory = (cat: RegulationCategory) => {
    setEditingCatId(cat.id);
    setEditingCatName(cat.name);
    setEditingCatCode(cat.code || '');
  };

  const handleSaveEditCategory = async (catId: number) => {
    if (!editingCatName.trim()) { message.warning('类别名称不能为空'); return; }
    if (!/^[A-Z]{3}$/.test(editingCatCode)) { message.warning('类别代码必须为3位大写英文字母'); return; }
    setCatSaving(true);
    try {
      const updated = await updateCategory(catId, { name: editingCatName.trim(), code: editingCatCode });
      setCategories((prev) => prev.map((c) => (c.id === catId ? updated : c)));
      setEditingCatId(null);
      message.success('类别已更新');
    } catch { message.error('编辑类别失败'); }
    finally { setCatSaving(false); }
  };

  const handleCancelEdit = () => setEditingCatId(null);

  const hasPdf = linkedFiles.some(
    (item) => !item.is_deleted && (isPdfExt(item.file_ext) || isPdfExt(item.name)),
  );

  const validateContent = (_: unknown, value?: string) => {
    const text = String(value || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    return text
      ? Promise.resolve()
      : Promise.reject(new Error('未关联 PDF 制度文件时必须填写制度内容'));
  };

  return (
    <PageContainer maxWidth={800}>
      <PageHeader
        title={isEdit ? '编辑制度' : '新增制度'}
        onBack={() => navigate(returnTo || '/regulations')}
      />

      <Card>
        { }
        {reviewStatus === 'pending' && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="该制度待制度来源人审核确认"
            description="审核通过后才会发布，届时才可继续修改。"
          />
        )}
        <Form form={form} layout="vertical" onFinish={handleSave}>
          <Form.Item name="name" label="制度名称" rules={[{ required: true, message: '请输入制度名称' }]}>
            <Input placeholder="请输入制度名称" />
          </Form.Item>

          <Form.Item label="所属类别">
            <Space.Compact style={{ width: '100%' }}>
              <Form.Item name="category_id" noStyle>
                <Select placeholder="请选择类别" allowClear style={{ flex: 1 }} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
              </Form.Item>
              <Button type="primary" ghost onClick={() => setShowCatModal(true)}>管理类别</Button>
            </Space.Compact>
            <Form.Item shouldUpdate noStyle>
              {({ getFieldValue }) => {
                const catId = getFieldValue('category_id');
                if (!catId) return null;
                return (
                  <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-3)' }}>当前：{categories.find((c) => c.id === catId)?.name}</span>
                    <Button type="link" danger size="small" onClick={async () => {
                      try { await deleteCategory(catId); setCategories((p) => p.filter((c) => c.id !== catId)); form.setFieldsValue({ category_id: undefined }); message.success('已删除'); }
                      catch { message.error('删除失败'); }
                    }}>删除该类别</Button>
                  </div>
                );
              }}
            </Form.Item>
          </Form.Item>

          { }
          <Form.Item
            name="source_user_id"
            label="制度来源"
            rules={[{ required: true, message: '请选择制度来源人' }]}
            extra="制度来源人对制度内容负责：新增后需由其审核确认，确认通过后才会发布并可修改"
          >
            <Select
              showSearch
              allowClear
              placeholder="搜索工号或姓名"
              filterOption={false}
              onSearch={handleSourceSearch}
              loading={sourceLoading}
              options={sourceSelectOptions}
            />
          </Form.Item>

          { }
          { }
          {hasPdf ? (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
              message="制度内容以 PDF 文件为准"
              description="已关联 PDF 制度文件：上墙制度页直接展示该 PDF 的首页截图，无需再填写富文本内容。"
            />
          ) : (
            <Form.Item name="content" label="制度内容" rules={[{ validator: validateContent }]}>
              <RichTextEditor placeholder="请输入制度内容，支持从Word粘贴表格、图片等内容..." />
            </Form.Item>
          )}

          { }
          <Form.Item label="关联制度文件">
            <Space direction="vertical" style={{ width: '100%' }} size={8}>
              <Button icon={<LinkOutlined />} onClick={() => setFilePickerOpen(true)}>
                从文件管理关联设计文件
              </Button>
              {linkedFiles.length === 0 ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  暂无关联文件（可关联制度牌、制度手册等设计源文件）
                </Text>
              ) : (
                <List
                  size="small"
                  dataSource={linkedFiles}
                  renderItem={(item) => (
                    <List.Item
                      actions={[
                        <Button
                          key="remove"
                          type="link"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() => setLinkedFiles((prev) => prev.filter((row) => row.id !== item.id))}
                        >
                          移除
                        </Button>,
                      ]}
                    >
                      <Space size={8} wrap>
                        <Text>{item.name}</Text>
                        <Tag>文件库</Tag>
                        {(isPdfExt(item.file_ext) || isPdfExt(item.name)) && <Tag color="red">PDF</Tag>}
                        {item.is_deleted && <Tag color="orange">已进回收站</Tag>}
                      </Space>
                    </List.Item>
                  )}
                />
              )}
            </Space>
          </Form.Item>

          <Flex justify="flex-end" gap={12} style={{ paddingTop: 16, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
            <Button onClick={() => navigate(returnTo || '/regulations')}>取消</Button>
            <Button type="primary" htmlType="submit" loading={saving} disabled={reviewStatus === 'pending'}>保存</Button>
          </Flex>
        </Form>
      </Card>

      { }
      <TaskFilePicker
        open={filePickerOpen}
        title="从文件管理关联制度文件"
        excludeIds={linkedFiles.map((item) => item.id)}
        onCancel={() => setFilePickerOpen(false)}
        onOk={(files) => {
          setLinkedFiles((prev) => [...prev, ...files]);
          setFilePickerOpen(false);
        }}
      />

      { }
      <Modal
        open={showCatModal}
        title="管理制度类别"
        onCancel={() => { setShowCatModal(false); setEditingCatId(null); setNewCatName(''); setNewCatCode(''); }}
        footer={null}
        width={520}
      >
        { }
        <Space style={{ width: '100%', marginBottom: 12 }}>
          <Input placeholder="类别名称" value={newCatName} onChange={e => setNewCatName(e.target.value)} style={{ width: 180 }} />
          <Input
            placeholder="3位代码"
            value={newCatCode}
            onChange={e => setNewCatCode(e.target.value.toUpperCase())}
            maxLength={3}
            style={{ width: 100, fontFamily: 'monospace', textTransform: 'uppercase' }}
            onPressEnter={handleAddCategory}
          />
          <Button type="primary" onClick={handleAddCategory} loading={catSaving}>添加</Button>
        </Space>

        { }
        {categories.length === 0 ? (
          <div style={{ color: token.colorTextQuaternary, fontSize: token.fontSizeSM, textAlign: 'center', padding: 16 }}>暂无类别，请添加</div>
        ) : (
          <div style={{ maxHeight: 300, overflowY: 'auto' }}>
            {categories.map(cat => (
              <div key={cat.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                {editingCatId === cat.id ? (
                  <>
                    <Input size="small" value={editingCatName} onChange={e => setEditingCatName(e.target.value)} style={{ flex: 2 }} />
                    <Input size="small" value={editingCatCode} onChange={e => setEditingCatCode(e.target.value.toUpperCase())} maxLength={3} style={{ flex: 1, fontFamily: 'monospace' }} />
                    <Button size="small" type="link" onClick={() => handleSaveEditCategory(cat.id)} loading={catSaving}>保存</Button>
                    <Button size="small" type="link" onClick={handleCancelEdit}>取消</Button>
                  </>
                ) : (
                  <>
                    <span style={{ flex: 2 }}>{cat.name}</span>
                    <span style={{ flex: 1, fontFamily: 'monospace', color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{cat.code || '-'}</span>
                    <Button size="small" type="link" onClick={() => handleStartEditCategory(cat)}>编辑</Button>
                    <Button size="small" type="link" danger onClick={async () => {
                      try { await deleteCategory(cat.id); setCategories(p => p.filter(c => c.id !== cat.id)); message.success('已删除'); } catch { message.error('删除失败（可能有关联制度）'); }
                    }}>删除</Button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </PageContainer>
  );
};

export default RegulationForm;
