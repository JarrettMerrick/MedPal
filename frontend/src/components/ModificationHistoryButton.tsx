
import React, { useCallback, useEffect, useState } from 'react';
import {
  App, Alert, Button, Empty, Modal, Skeleton, Space, Table, Tag, Typography, theme,
} from 'antd';
import { HistoryOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import {
  getModificationHistory,
  MODIFICATION_HISTORY_LIMIT,
  type ModificationFieldDiff,
  type ModificationHistoryItem,
} from '../api/modificationHistory';
import { formatDateTimeStandard } from '../utils/time';
import { getErrorMessage } from '../utils/format';

const { Text } = Typography;
const { useToken } = theme;

const VALUE_CELL_STYLE: React.CSSProperties = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
};

interface ModificationHistoryButtonProps {
  entityType: 'staff' | 'department';
  entityId: string | number;
  entityName?: string;
  size?: 'small' | 'middle' | 'large';
}

const ModificationHistoryButton: React.FC<ModificationHistoryButtonProps> = ({
  entityType, entityId, entityName, size,
}) => {
  const { message } = App.useApp();
  const { token } = useToken();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ModificationHistoryItem[]>([]);
  const [total, setTotal] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getModificationHistory(entityType, entityId, MODIFICATION_HISTORY_LIMIT);
      setItems(res.items || []);
      setTotal(res.total ?? (res.items?.length || 0));
    } catch (err) {
      setItems([]);
      setTotal(0);
      setError(getErrorMessage(err));
      message.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId, message]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const columns: ColumnsType<ModificationFieldDiff> = [
    {
      title: '修改字段',
      dataIndex: 'label',
      width: 120,
      render: (label: string) => <Text strong>{label}</Text>,
    },
    {
      title: '修改前',
      dataIndex: 'before',
      render: (value: string) => (
        <Text type="secondary" style={VALUE_CELL_STYLE}>{value || '（空）'}</Text>
      ),
    },
    {
      title: '修改后',
      dataIndex: 'after',
      render: (value: string) => (
        <Text strong style={{ ...VALUE_CELL_STYLE, color: token.colorSuccess }}>
          {value || '（空）'}
        </Text>
      ),
    },
  ];

  return (
    <>
      <Button icon={<HistoryOutlined />} size={size} onClick={() => setOpen(true)}>
        修改历史
      </Button>

      <Modal
        open={open}
        title={entityName ? `修改历史：${entityName}` : '修改历史'}
        onCancel={() => setOpen(false)}
        width={720}
        footer={[
          <Button key="refresh" icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>,
          <Button key="close" type="primary" onClick={() => setOpen(false)}>关闭</Button>,
        ]}
      >
        {loading ? (
          <Skeleton active paragraph={{ rows: 6 }} />
        ) : error ? (
          <Alert type="error" showIcon message="修改历史加载失败" description={error} />
        ) : items.length === 0 ? (
          <Empty description="暂无修改记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {total > items.length
                ? `该对象累计被修改 ${total} 次，为便于查看仅显示最近 ${items.length} 次`
                : `共 ${items.length} 次修改记录`}
            </Text>

            {items.map((item, index) => (
              <div
                key={item.id}
                style={{
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadiusLG,
                  padding: 12,
                  background: token.colorFillQuaternary,
                }}
              >
                { }
                <Space size={8} wrap style={{ marginBottom: item.fields.length ? 8 : 0 }}>
                  {index === 0 && <Tag color="blue" style={{ marginInlineEnd: 0 }}>最近一次</Tag>}
                  <Text strong>{formatDateTimeStandard(item.modified_at)}</Text>
                  <Text type="secondary">
                    操作人：{item.modified_by_name || item.modified_by || '系统'}
                    { }
                    {item.modified_by_name && item.modified_by && item.modified_by_name !== item.modified_by
                      ? `（${item.modified_by}）`
                      : ''}
                  </Text>
                </Space>

                { }
                {item.fields.length > 0 && (
                  <Table<ModificationFieldDiff>
                    columns={columns}
                    dataSource={item.fields}
                    rowKey={(_, rowIndex) => `${item.id}-${rowIndex}`}
                    size="small"
                    pagination={false}
                    bordered={false}
                  />
                )}

                { }
                {item.notes.length > 0 && (
                  <div style={{ marginTop: item.fields.length ? 8 : 0 }}>
                    {item.notes.map((note, noteIndex) => (
                      <Text
                        key={noteIndex}
                        type="secondary"
                        style={{ ...VALUE_CELL_STYLE, display: 'block', fontSize: 12 }}
                      >
                        {note}
                      </Text>
                    ))}
                  </div>
                )}

                { }
                {item.fields.length === 0 && item.notes.length === 0 && (
                  <Text type="secondary" style={VALUE_CELL_STYLE}>
                    {item.summary || '无字段变化'}
                  </Text>
                )}
              </div>
            ))}
          </Space>
        )}
      </Modal>
    </>
  );
};

export default ModificationHistoryButton;
