

import api from './client';

export type MessageType = 'system' | 'broadcast' | 'direct';
export type InboxBox = 'all' | 'unread' | 'starred' | 'archived';
export type BroadcastTarget = 'all' | 'departments' | 'roles' | 'permissions' | 'users';

export interface MessageItem {
  id: number;
  title: string;
  content: string | null;
  msg_type: MessageType;
  sender_id: string | null;
  sender_name: string | null;
  related_type: string | null;
  related_id: number | null;
  created_at: string;
  is_read: boolean;
  is_starred: boolean;
  is_archived: boolean;
}

export interface InboxResponse {
  items: MessageItem[];
  total: number;
  page: number;
  page_size: number;
  unread: number;
}

export interface SentItem {
  id: number;
  title: string;
  content: string | null;
  msg_type: MessageType;
  created_at: string;
  recipient_count: number;
  read_count: number;
}

export interface SentResponse {
  items: SentItem[];
  total: number;
  page: number;
  page_size: number;
}

export interface SentRecipient {
  employee_id: string;
  name: string | null;
  department: string | null;
  is_read: boolean;
  read_at: string | null;
}

export interface SentDetail extends SentItem {
  recipients: SentRecipient[];
}

export interface RecipientPreview {
  total: number;
  preview: { employee_id: string; name: string | null; department: string | null }[];
}

export interface SendMessagePayload {
  title: string;
  content: string;
  send_type: 'direct' | 'broadcast';
  recipients?: string[];
  target_type?: BroadcastTarget;
  target_values?: string[];
}


export const listInbox = (params: {
  page?: number;
  page_size?: number;
  box?: InboxBox;
  keyword?: string;
  msg_type?: MessageType;
}) => api.get<InboxResponse>('/messages', { params }).then((r) => r.data);

export const getUnreadCount = () =>
  api.get<{ count: number }>('/messages/unread-count').then((r) => r.data);

export const listSent = (params: { page?: number; page_size?: number; keyword?: string }) =>
  api.get<SentResponse>('/messages/sent', { params }).then((r) => r.data);

export const getSentDetail = (id: number) =>
  api.get<SentDetail>(`/messages/sent/${id}`).then((r) => r.data);

export const getMessageDetail = (id: number) =>
  api.get<MessageItem>(`/messages/${id}`).then((r) => r.data);

export interface MessageLink {
  text: string;
  type: 'department' | 'staff' | 'signage' | 'regulation';
  href: string;
  label: string;
}

export const getMessageLinks = (id: number) =>
  api.get<{ links: MessageLink[] }>(`/messages/${id}/links`).then((r) => r.data.links);


export const markRead = (id: number) => api.put(`/messages/${id}/read`).then((r) => r.data);

export const markReadBatch = (ids: number[], isRead = true) =>
  api.put('/messages/mark-read', { ids, is_read: isRead }).then((r) => r.data);

export const markAllRead = () => api.put('/messages/read-all').then((r) => r.data);

export const updateFlags = (payload: {
  ids: number[];
  is_starred?: boolean;
  is_archived?: boolean;
}) => api.put('/messages/flags', payload).then((r) => r.data);

export const bulkDelete = (ids: number[]) =>
  api.post('/messages/bulk-delete', { ids }).then((r) => r.data);

export const deleteMessage = (id: number) =>
  api.delete(`/messages/${id}`).then((r) => r.data);



export const previewRecipients = (target_type: BroadcastTarget, target_values: string[]) =>
  api
    .post<RecipientPreview>('/messages/recipients/preview', { target_type, target_values })
    .then((r) => r.data);

export const sendMessage = (payload: SendMessagePayload) =>
  api.post<{ message: string; id: number | null; recipient_count: number }>('/messages', payload).then((r) => r.data);
