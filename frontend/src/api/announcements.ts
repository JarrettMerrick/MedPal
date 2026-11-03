// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 系统公告接口（登录弹窗 / 历史查阅 / 超管维护）。
 *
 * [新增 2026-10-20]
 */

import api from './client';

export interface AnnouncementItem {
  id: number;
  title: string;
  /** 列表接口不返回正文 */
  content?: string | null;
  published_at: string;
  /** 当前用户是否已读（列表/详情返回） */
  is_read?: boolean;
  is_muted?: boolean;
  created_by?: string | null;
  updated_by?: string | null;
  updated_at?: string;
}

export interface AnnouncementPayload {
  title: string;
  content: string;
}

/** 登录弹窗数据：仅最新一条公告 + 是否需要弹出 */
export const getAnnouncementPopup = () =>
  api.get<{ should_popup: boolean; announcement: AnnouncementItem | null }>('/announcements/popup')
    .then((r) => r.data);

/** [新增 2026-10-21] 工作台公告栏：最新一条公告（含正文，无公告时为 null） */
export const getLatestAnnouncement = () =>
  api.get<{ announcement: AnnouncementItem | null }>('/announcements/latest')
    .then((r) => r.data.announcement);

/** 历史公告列表（不含正文） */
export const listAnnouncements = () =>
  api.get<{ items: AnnouncementItem[] }>('/announcements').then((r) => r.data.items);

export const getAnnouncement = (id: number) =>
  api.get<AnnouncementItem>(`/announcements/${id}`).then((r) => r.data);

/** 我已阅读；mute=true 同时记录「下次不再显示」 */
export const markAnnouncementRead = (id: number, mute = false) =>
  api.post(`/announcements/${id}/read`, { mute }).then((r) => r.data);

/** 以下仅超级管理员可用 */
export const createAnnouncement = (data: AnnouncementPayload) =>
  api.post<AnnouncementItem>('/announcements', data).then((r) => r.data);

export const updateAnnouncement = (id: number, data: AnnouncementPayload) =>
  api.put<AnnouncementItem>(`/announcements/${id}`, data).then((r) => r.data);

export const deleteAnnouncement = (id: number) =>
  api.delete(`/announcements/${id}`).then((r) => r.data);
