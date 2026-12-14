
import client from './client';

export interface RecipientRuleItem {
  type: string;
  value?: string[] | null;
  scope?: string | null;
}

export interface RecipientRules {
  include: RecipientRuleItem[];
  exclude_actor: boolean;
}

export interface NotificationVariable {
  name: string;
  desc: string;
}

export interface NotificationEventItem {
  code: string;
  module: string;
  label: string;
  description: string;
  default_enabled: boolean;
  enabled: boolean;
  customized: boolean;
  is_custom_title: boolean;
  is_custom_content: boolean;
  is_custom_recipients: boolean;
  default_recipient_hint: string;
  default_title: string;
  default_content: string;
  title_template: string;
  content_template: string;
  recipient_mode: string;
  recipient_rules: RecipientRules | null;
  variables: NotificationVariable[];
  sample: Record<string, string>;
  updated_by: string | null;
  updated_at: string | null;
}

export interface RecipientRuleType {
  type: string;
  label: string;
  needs_value: boolean;
  value_kind?: string;
  scope: boolean;
}

export interface NotificationSettingsResult {
  events: NotificationEventItem[];
  modules: string[];
  rule_types: RecipientRuleType[];
  limits: { title: number; content: number };
  permission: string;
}

export interface RecipientOptions {
  roles: Array<{ value: string; label: string }>;
  departments: Array<{ value: string; label: string }>;
  permissions: Array<{ value: string; label: string; category: string | null }>;
}

export interface NotificationRulePayload {
  enabled: boolean;
  title_template?: string | null;
  content_template?: string | null;
  recipient_mode: string;
  recipient_rules?: RecipientRules | null;
}

export interface NotificationPreviewPayload {
  title_template?: string | null;
  content_template?: string | null;
  recipient_mode?: string | null;
  recipient_rules?: RecipientRules | null;
  department?: string | null;
}

export interface NotificationPreviewResult {
  title: string;
  content: string;
  mode?: string;
  recipients: {
    total: number;
    preview: Array<{ employee_id: string; name: string; department: string | null }>;
  };
  error?: string;
}

export async function getNotificationSettings(): Promise<NotificationSettingsResult> {
  const res = await client.get('/notification-settings');
  return res.data;
}

export async function getRecipientOptions(): Promise<RecipientOptions> {
  const res = await client.get('/notification-settings/options');
  return res.data;
}

export async function saveNotificationRule(
  code: string,
  payload: NotificationRulePayload,
): Promise<{ ok: boolean; event_code: string; enabled: boolean; customized: boolean }> {
  const res = await client.put(`/notification-settings/${code}`, payload);
  return res.data;
}

export async function resetNotificationRule(
  code: string,
): Promise<{ ok: boolean; event_code: string; removed: boolean }> {
  const res = await client.post(`/notification-settings/${code}/reset`);
  return res.data;
}

export async function previewNotificationRule(
  code: string,
  payload: NotificationPreviewPayload,
): Promise<NotificationPreviewResult> {
  const res = await client.post(`/notification-settings/${code}/preview`, payload);
  return res.data;
}

export async function sendTestNotification(
  code: string,
): Promise<{ ok: boolean; title: string; content: string }> {
  const res = await client.post(`/notification-settings/${code}/test`);
  return res.data;
}
