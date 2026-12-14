

import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Popover, Badge, Button, List, Typography, Divider, theme } from 'antd';
import { BellOutlined, RightOutlined } from '@ant-design/icons';
import { listInbox, markRead, markAllRead } from '../api/messages';
import type { MessageItem } from '../api/messages';
import { useMessageUnread } from '../contexts/MessageUnreadContext';
import { useAuth } from '../contexts/AuthContext';
import { useFeatures } from '../contexts/FeaturesContext';
import { hasPermission, PERM_MESSAGE_VIEW } from '../utils/permissions';
import { timeAgo as formatTimeAgo } from '../utils/time';

const { Text } = Typography;
const { useToken } = theme;

const PAGE_SIZE = 5;

const NotificationBell: React.FC = () => {
  const { token } = useToken();
  const navigate = useNavigate();
  const { unread, setUnread } = useMessageUnread();
  const { user } = useAuth();
  const { isEnabled, loading: featuresLoading } = useFeatures();
  const canUseMessages = hasPermission(user, PERM_MESSAGE_VIEW)
    && !featuresLoading
    && isEnabled('messages');
  const [items, setItems] = useState<MessageItem[]>([]);
  const [open, setOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const fetchRecent = async () => {
    try {
      const data = await listInbox({ page: 1, page_size: PAGE_SIZE });
      setItems(data.items);
      setUnread(data.unread);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  };

  useEffect(() => {
    if (open) fetchRecent();
  }, [open]);

  if (!canUseMessages) return null;

  const handleMarkRead = async (id: number) => {
    try {
      await markRead(id);
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
      setUnread((u) => Math.max(0, u - 1));
    } catch {
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await markAllRead();
      setItems((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnread(0);
    } catch {
    }
  };

  const handleItemClick = (n: MessageItem) => {
    if (!n.is_read) handleMarkRead(n.id);
    setOpen(false);
    navigate(`/messages?id=${n.id}`);
  };

  const popoverContent = (
    <div style={{ width: 'min(340px, calc(100vw - 32px))' }}>
      { }
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: token.paddingXS,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          marginBottom: token.marginXS,
        }}
      >
        <Text strong>站内信</Text>
        {unread > 0 && (
          <Button type="link" size="small" onClick={handleMarkAllRead}>
            全部标为已读
          </Button>
        )}
      </div>

      { }
      {loadError ? (
        <div style={{ textAlign: 'center', padding: `${token.paddingLG}px 0` }}>
          <Text type="danger" style={{ display: 'block', marginBottom: token.marginXS }}>
            站内信加载失败
          </Text>
          <Button size="small" onClick={fetchRecent}>重试</Button>
        </div>
      ) : items.length === 0 ? (
        <div style={{ textAlign: 'center', padding: `${token.paddingLG}px 0` }}>
          <Text type="secondary">暂无站内信</Text>
        </div>
      ) : (
        <List
          dataSource={items}
          renderItem={(n) => (
            <div
              onClick={() => handleItemClick(n)}
              style={{
                padding: `${token.paddingXS}px ${token.paddingSM}px`,
                cursor: 'pointer',
                borderRadius: token.borderRadius,
                backgroundColor: !n.is_read ? token.colorPrimaryBg : 'transparent',
                transition: 'background-color 0.2s',
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.backgroundColor = token.colorFillQuaternary; }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLDivElement).style.backgroundColor = !n.is_read ? token.colorPrimaryBg : 'transparent';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: token.marginXS }}>
                {!n.is_read && (
                  <Badge status="processing" style={{ marginTop: token.marginXS, flexShrink: 0 }} />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    strong={!n.is_read}
                    style={{ fontSize: token.fontSize, display: 'block' }}
                    ellipsis
                  >
                    {n.title}
                  </Text>
                  {n.content && (
                    <Text
                      type="secondary"
                      style={{ fontSize: token.fontSizeSM, display: 'block', marginTop: token.marginXXS }}
                      ellipsis
                    >
                      {n.content.replace(/<[^>]*>/g, '')}
                    </Text>
                  )}
                  <Text type="secondary" style={{ fontSize: token.fontSizeSM, marginTop: token.marginXS, display: 'block' }}>
                    {formatTimeAgo(n.created_at)}
                  </Text>
                </div>
              </div>
            </div>
          )}
          style={{ maxHeight: 320, overflowY: 'auto' }}
        />
      )}

      <Divider style={{ margin: `${token.marginXS}px 0` }} />
      <div style={{ textAlign: 'center' }}>
        <Button
          type="link"
          size="small"
          onClick={() => { setOpen(false); navigate('/messages'); }}
        >
          查看全部站内信 <RightOutlined style={{ fontSize: 12 }} />
        </Button>
      </div>
    </div>
  );

  return (
    <Popover
      content={popoverContent}
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomRight"
      arrow={false}
    >
      <Badge count={unread} overflowCount={99} size="small" offset={[-2, 2]}>
        <Button
          type="text"
          icon={<BellOutlined />}
          aria-label="站内信"
          style={{ color: token.colorTextSecondary }}
        />
      </Badge>
    </Popover>
  );
};

export default NotificationBell;
