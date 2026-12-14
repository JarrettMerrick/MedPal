
import React, { useCallback, useEffect, useState } from 'react';
import { App, Empty, Input, List, Modal, Select, Space, Spin, Tag, Typography } from 'antd';
import { SearchOutlined, StarFilled } from '@ant-design/icons';

import { getStandardFileOptions, listFileCategories } from '../../../api/designFiles';
import type { FileCategoryItem, StandardFileOption } from '../../../api/designFiles';
import { fileExtLabel } from '../../../utils/fileUtils';
import SafeImage from '../../../components/SafeImage';

const { Text } = Typography;

interface StandardFilePickerProps {
  open: boolean;
  onClose: () => void;
  onSelect: (file: StandardFileOption) => void;
  categoryName?: string;
}

const StandardFilePicker: React.FC<StandardFilePickerProps> = ({
  open, onClose, onSelect, categoryName,
}) => {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [categoryId, setCategoryId] = useState<number | undefined>(undefined);
  const [items, setItems] = useState<StandardFileOption[]>([]);
  const [categories, setCategories] = useState<FileCategoryItem[]>([]);
  const limitToCategory = !!categoryName;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getStandardFileOptions({
        keyword: keyword.trim() || undefined,
        category_id: limitToCategory ? undefined : categoryId,
        category_name: limitToCategory ? categoryName : undefined,
      });
      setItems(result.items);
    } catch {
      message.error('获取标准设计文件失败');
    } finally {
      setLoading(false);
    }
  }, [keyword, categoryId, limitToCategory, categoryName, message]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  useEffect(() => {
    if (!open || limitToCategory) return;
    listFileCategories()
      .then((res) => setCategories(res.items))
      .catch(() => setCategories([]));
  }, [open, limitToCategory]);

  const categoryOptions = React.useMemo(
    () => categories.map((category) => ({
      value: category.id,
      label: category.is_active ? category.name : `${category.name}（已禁用）`,
    })),
    [categories],
  );

  return (
    <Modal
      title="从标准库选择设计文件"
      open={open}
      onCancel={onClose}
      footer={null}
      width={720}
      destroyOnHidden
    >
      { }
      <div className="filters">
        <Input
          allowClear
          placeholder="搜索标准设计文件名"
          prefix={<SearchOutlined />}
          style={{ width: 240 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={() => load()}
        />
        { }
        {limitToCategory ? (
          <Tag style={{ marginInlineEnd: 0 }}>
            仅限「{categoryName}」分类
          </Tag>
        ) : (
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="按分类筛选"
            style={{ width: 200 }}
            value={categoryId}
            onChange={setCategoryId}
            options={categoryOptions}
          />
        )}
        <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          共 {items.length} 个标准文件
        </Text>
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>
      ) : items.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={limitToCategory
            ? `暂无「${categoryName}」分类的标准设计文件；请先在「文件管理」中把该分类的文件标记为标准（星标）`
            : '暂无标准设计文件；可在「文件管理」中将常用文件标记为标准（星标）'}
        />
      ) : (
        <List
          size="small"
          style={{ maxHeight: 420, overflowY: 'auto' }}
          dataSource={items}
          renderItem={(item) => (
            <List.Item
              style={{ cursor: 'pointer' }}
              onClick={() => { onSelect(item); onClose(); }}
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {item.ref_count > 0 ? `已被 ${item.ref_count} 条标识引用` : '尚未被引用'}
                </Text>
              }
            >
              <List.Item.Meta
                avatar={
                  item.preview_type === 'image' && item.thumbnail_path ? (
                    <div className="file-thumb">
                      <SafeImage
                        src={item.thumbnail_path}
                        alt={item.name}
                        useThumbnail={false}
                        preview={false}
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        wrapperStyle={{ width: '100%', height: '100%' }}
                      />
                    </div>
                  ) : (
                    <div className="file-thumb file-thumb--ext"><span>{fileExtLabel(item.file_ext)}</span></div>
                  )
                }
                title={(
                  <Space size={6} wrap>
                    <StarFilled style={{ color: 'var(--warn)' }} />
                    <span>{item.name}</span>
                    <Tag style={{ marginInlineEnd: 0 }}>{fileExtLabel(item.file_ext)}</Tag>
                    { }
                    {item.category_name && <Tag style={{ marginInlineEnd: 0 }}>{item.category_name}</Tag>}
                  </Space>
                )}
                description={
                  item.tags.length ? (
                    <Space size={4} wrap>
                      {item.tags.map((tag) => (
                        <Tag key={tag.id} color={tag.color || 'default'} style={{ marginInlineEnd: 0 }}>
                          {tag.name}
                        </Tag>
                      ))}
                    </Space>
                  ) : <Text type="secondary">未设置标签</Text>
                }
              />
            </List.Item>
          )}
        />
      )}
    </Modal>
  );
};

export default StandardFilePicker;
