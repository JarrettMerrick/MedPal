
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getFeatureFlags, type FeatureFlags, type FeatureKey } from '../api/features';

const DEFAULT_FLAGS: FeatureFlags = {
  messages: true, signage: false, regulation: true, tasks: false, file: false,
  announcement: false, promo: false,
};

interface FeaturesState {
  flags: FeatureFlags;
  loading: boolean;
  isEnabled: (key: FeatureKey) => boolean;
  refresh: () => Promise<void>;
}

const FeaturesContext = createContext<FeaturesState>(null!);

export const useFeatures = () => useContext(FeaturesContext);

export const FeaturesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [flags, setFlags] = useState<FeatureFlags>(DEFAULT_FLAGS);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await getFeatureFlags();
      setFlags({ ...DEFAULT_FLAGS, ...data });
    } catch (err) {
      console.error('[features] 获取功能开关失败:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const value: FeaturesState = {
    flags,
    loading,
    isEnabled: (key: FeatureKey) => flags[key] === true,
    refresh,
  };

  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
};
