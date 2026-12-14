
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getBranding, type BrandingInfo } from '../api/branding';

export const DEFAULT_SYSTEM_NAME = 'MedPal信息管理系统';
export const NOT_SET_TEXT = '未设置';

interface BrandingState {
  loading: boolean;
  orgNameCn: string;
  orgNameEn: string;
  systemName: string;
  logoUrl: string;
  slogan: string;
  raw: BrandingInfo | null;
  refresh: () => Promise<void>;
}

const BrandingContext = createContext<BrandingState>(null!);

export const useBranding = () => useContext(BrandingContext);

const DEFAULT_FAVICON_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%230E7F8A'/%3E%3Cpath d='M14 6.6h4v7.4h7.4v4H18v7.4h-4V18H6.6v-4H14z' fill='%23ffffff'/%3E%3C/svg%3E";

const DEFAULT_FAVICON =
  typeof document !== 'undefined'
    ? document.querySelector('link[rel="icon"]')?.getAttribute('href') || DEFAULT_FAVICON_DATA_URI
    : DEFAULT_FAVICON_DATA_URI;

function withVersion(url: string, updatedAt: string | null): string {
  if (!url) return '';
  if (!updatedAt) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${encodeURIComponent(updatedAt)}`;
}

export const BrandingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [raw, setRaw] = useState<BrandingInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const info = await getBranding();
      setRaw(info);
    } catch (err) {
      console.error('[branding] 获取品牌信息失败:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const rawOrgNameCn = raw?.org_name_cn?.trim() || '';
  const rawOrgNameEn = raw?.org_name_en?.trim() || '';
  const orgNameCn = rawOrgNameCn || NOT_SET_TEXT;
  const orgNameEn = rawOrgNameEn || NOT_SET_TEXT;
  const systemName = raw?.system_name?.trim() || DEFAULT_SYSTEM_NAME;
  const logoUrl = useMemo(() => withVersion(raw?.logo_url || '', raw?.updated_at ?? null), [raw]);
  const slogan = raw?.slogan?.trim() || '';

  const pageTitle = useMemo(
    () => (rawOrgNameCn && !systemName.includes(rawOrgNameCn) ? `${rawOrgNameCn} · ${systemName}` : systemName),
    [rawOrgNameCn, systemName],
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = pageTitle;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = logoUrl || DEFAULT_FAVICON;
  }, [pageTitle, logoUrl]);

  useEffect(() => {
    if (typeof document === 'undefined' || loading || !raw) return;
    try {
      localStorage.setItem('mp-system-name', systemName);
    } catch {
    }
    const splashName = document.querySelector('.mp-splash__name');
    if (splashName) splashName.textContent = systemName;
  }, [systemName, loading, raw]);

  const value: BrandingState = {
    loading,
    orgNameCn,
    orgNameEn,
    systemName,
    logoUrl,
    slogan,
    raw,
    refresh,
  };

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
};
