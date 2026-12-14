
import client from './client';

export type FeatureKey =
  | 'messages' | 'signage' | 'regulation' | 'tasks' | 'file' | 'announcement' | 'promo';

export type FeatureFlags = Record<FeatureKey, boolean>;

export async function getFeatureFlags(): Promise<FeatureFlags> {
  const res = await client.get('/public/features');
  return res.data;
}

export interface FeatureSettingItem {
  key: FeatureKey;
  config_key: string;
  label: string;
  applies_to: string;
  description: string;
  enabled: boolean;
}

export interface FeatureSettingsResult {
  permission: string;
  features: FeatureSettingItem[];
}

export async function getFeatureSettings(): Promise<FeatureSettingsResult> {
  const res = await client.get('/feature-settings');
  return { permission: res.data.permission, features: res.data.features };
}
