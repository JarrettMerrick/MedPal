

import api from './client';

export interface AnnouncementItem {
  id: number;
  title: string;
  content?: string | null;
  published_at: string;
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

export const getAnnouncementPopup = () =>
  api.get<{ should_popup: boolean; announcement: AnnouncementItem | null }>('/announcements/popup')
    .then((r) => r.data);

export const getLatestAnnouncement = () =>
  api.get<{ announcement: AnnouncementItem | null }>('/announcements/latest')
    .then((r) => r.data.announcement);

export const listAnnouncements = () =>
  api.get<{ items: AnnouncementItem[] }>('/announcements').then((r) => r.data.items);

export const getAnnouncement = (id: number) =>
  api.get<AnnouncementItem>(`/announcements/${id}`).then((r) => r.data);

export const markAnnouncementRead = (id: number, mute = false) =>
  api.post(`/announcements/${id}/read`, { mute }).then((r) => r.data);

export const createAnnouncement = (data: AnnouncementPayload) =>
  api.post<AnnouncementItem>('/announcements', data).then((r) => r.data);

export const updateAnnouncement = (id: number, data: AnnouncementPayload) =>
  api.put<AnnouncementItem>(`/announcements/${id}`, data).then((r) => r.data);

export const deleteAnnouncement = (id: number) =>
  api.delete(`/announcements/${id}`).then((r) => r.data);
