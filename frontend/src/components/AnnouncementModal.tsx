// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 系统公告弹窗（登录强制阅读 + 历史查阅共用）。
 *
 * [新增 2026-10-20]
 * 登录弹窗模式（requireComplete）：
 *   - 不可关闭（无右上角 X、点遮罩/按 ESC 均不关闭），必须先点「我已阅读」；
 *   - 「我已阅读」需同时满足：展示满 5 秒 + 内容已滚动到底部（内容不足一屏视为到底）；
 *   - 支持勾选「下次不再显示」，随确认一起提交。
 * 历史查阅模式（requireComplete=false）：
 *   - 可关闭，按钮始终可点；点击后记录已读并关闭。
 *
 * [调整 2026-11-30] 历史公告页改用右侧抽屉（asDrawer=true）：
 *   - 原 Modal 宽度 680、正文区限高 55vh，长公告显示不全；
 *   - 抽屉宽度取 760（与文件详情抽屉一致），正文不再限高，交由抽屉 body 滚动。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Checkbox, Drawer, Flex, Modal, Space, Typography } from 'antd';

import RichTextContent from './RichTextContent';
import { markAnnouncementRead } from '../api/announcements';
import type { AnnouncementItem } from '../api/announcements';
import { formatDateTime } from '../utils/time';
import { getErrorMessage } from '../utils/format';

const { Text } = Typography;

const COUNTDOWN_SECONDS = 5;
// [调整 2026-11-30] 抽屉宽度 760 → 960：与详情页阅读宽度（PageContainer maxWidth=960）一致，
// 长公告与富文本表格/图片显示更舒展
const DRAWER_WIDTH = 960;

interface AnnouncementModalProps {
  open: boolean;
  announcement: AnnouncementItem | null;
  /** true = 登录弹窗（5 秒 + 滚动到底 + 不可关闭） */
  requireComplete?: boolean;
  /** true = 右侧抽屉展示（历史公告查阅）；false = 居中弹窗（登录强制阅读） */
  asDrawer?: boolean;
  /** 确认阅读后回调（mute = 勾选了「下次不再显示」） */
  onConfirmed?: (mute: boolean) => void;
  /** 历史模式下的关闭 */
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

  // 打开 / 切换公告时重置状态并开始倒计时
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

  /** 判断是否已滚动到底（内容不足一屏时直接视为到底） */
  const checkBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const reached = el.scrollHeight <= el.clientHeight + 12
      || el.scrollTop + el.clientHeight >= el.scrollHeight - 12;
    setAtBottom(reached);
  }, []);

  // 打开后等排版完成再检测一次（短内容无需滚动）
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
        // [调整 2026-11-30] 抽屉模式不再限高/内滚，正文完整撑开，由抽屉 body 滚动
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

  // 历史公告查阅：右侧抽屉，宽度 960（与详情页阅读宽度一致），长公告不再被截断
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
      // [调整 2026-12-11] 登录公告弹窗宽度 680 → 1024：原宽度下正文与表格过于拥挤，
      // 至少 1024px 才接近正常阅读宽度（小屏由 antd 自动收缩适配）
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
