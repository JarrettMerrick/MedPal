
import client, { uploadApi } from './client';

export interface BrandingInfo {
  org_name_cn: string;
  org_name_en: string;
  system_name: string;
  logo_url: string;
  slogan: string;
  updated_at: string | null;
}

export async function getBranding(): Promise<BrandingInfo> {
  const res = await client.get('/public/branding');
  return res.data;
}

export async function uploadBrandLogo(
  file: File,
): Promise<{ logo_url: string; updated_at: string | null }> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await uploadApi.post('/branding/logo', formData);
  return res.data;
}

export async function resetBrandLogo(): Promise<{ logo_url: string; updated_at: string | null }> {
  const res = await client.delete('/branding/logo');
  return res.data;
}
