

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Checkbox, Drawer, Flex, Modal, Space, Typography } from 'antd';

import RichTextContent from './RichTextContent';
import { markAnnouncementRead } from '../api/announcements';
import type { AnnouncementItem } from '../api/announcements';
import { formatDateTime } from '../utils/time';
import { getErrorMessage } from '../utils/format';

const { Text } = Typography;

const COUNTDOWN_SECONDS = 5;
const DRAWER_WIDTH = 960;

interface AnnouncementModalProps {
  open: boolean;
  announcement: AnnouncementItem | null;
  requireComplete?: boolean;
  asDrawer?: boolean;
  onConfirmed?: (mute: boolean) => void;
  onClose?: () => void;
}

const AnnouncementModal: React.FC<AnnouncementModalProps> = ({
  open,
  announcement,
  requireComplete = false,
  asDrawer = false,
  onConfirmed,
  onClose,
}) => {
  const { message } = App.useApp();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [seconds, setSeconds] = useState(COUNTDOWN_SECONDS);
  const [atBottom, setAtBottom] = useState(false);
  const [mute, setMute] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMute(false);
    setAtBottom(false);
    if (!requireComplete) {
      setSeconds(0);
      return;
    }
    setSeconds(COUNTDOWN_SECONDS);
    const timer = setInterval(() => {
      setSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [open, requireComplete, announcement?.id, announcement?.updated_at]);

  const checkBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const reached = el.scrollHeight <= el.clientHeight + 12
      || el.scrollTop + el.clientHeight >= el.scrollHeight - 12;
    setAtBottom(reached);
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(checkBottom, 120);
    return () => clearTimeout(timer);
  }, [open, announcement?.id, checkBottom]);

  const timeUp = !requireComplete || seconds === 0;
  const canConfirm = timeUp && atBottom;

  const hint = !requireComplete
    ? ''
    : !timeUp && !atBottom
      ? `请阅读 ${seconds} 秒并滚动到底部`
      : !timeUp
        ? `还需等待 ${seconds} 秒`
        : !atBottom
          ? '请滚动到底部'
          : '';

  const handleConfirm = async () => {
    if (!announcement) return;
    setSubmitting(true);
    try {
      await markAnnouncementRead(announcement.id, requireComplete ? mute : false);
      onConfirmed?.(requireComplete ? mute : false);
    } catch (err) {
      message.error(getErrorMessage(err, '提交失败，请重试'));
    } finally {
      setSubmitting(false);
    }
  };

  const panelContent = announcement && (
    <>
      <Text type="secondary" style={{ fontSize: 12 }}>
        发布时间：{formatDateTime(announcement.published_at)}
      </Text>
      <div
        ref={scrollRef}
        onScroll={checkBottom}
        style={asDrawer
          ? { marginTop: 12 }
          : {
            marginTop: 12,
            maxHeight: '55vh',
            overflowY: 'auto',
            border: '1px solid var(--line-soft)',
            borderRadius: 8,
            padding: '12px 16px',
          }}
      >
        <RichTextContent html={announcement.content || ''} />
      </div>
    </>
  );

  const panelFooter = (
    <Flex justify="space-between" align="center" gap={12} wrap>
      <Checkbox checked={mute} onChange={(e) => setMute(e.target.checked)}>
        下次不再显示
      </Checkbox>
      <Space size={12}>
        {hint && <Text type="secondary" style={{ fontSize: 12 }}>{hint}</Text>}
        <Button type="primary" disabled={!canConfirm} loading={submitting} onClick={handleConfirm}>
          我已阅读
        </Button>
      </Space>
    </Flex>
  );

  if (asDrawer) {
    return (
      <Drawer
        open={open}
        title={announcement?.title || '历史公告'}
        placement="right"
        width={DRAWER_WIDTH}
        closable={!requireComplete}
        maskClosable={!requireComplete}
        keyboard={!requireComplete}
        onClose={requireComplete ? undefined : onClose}
        destroyOnHidden
        footer={panelFooter}
      >
        {panelContent}
      </Drawer>
    );
  }

  return (
    <Modal
      open={open}
      title={announcement?.title || '历史公告'}
      width={1024}
      centered
      closable={!requireComplete}
      maskClosable={!requireComplete}
      keyboard={!requireComplete}
      onCancel={requireComplete ? undefined : onClose}
      destroyOnHidden
      footer={panelFooter}
    >
      {panelContent}
    </Modal>
  );
};

export default AnnouncementModal;
