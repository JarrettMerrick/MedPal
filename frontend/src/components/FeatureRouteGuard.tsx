
import React from 'react';
import { Spin } from 'antd';
import { Navigate, useLocation } from 'react-router-dom';

import { useFeatures } from '../contexts/FeaturesContext';
import type { FeatureKey } from '../api/features';

const FEATURE_PATH_PREFIXES: Array<{ prefix: string; feature: FeatureKey }> = [
  { prefix: '/signage', feature: 'signage' },
  { prefix: '/design-files', feature: 'file' },           
  { prefix: '/campus-management', feature: 'signage' },   
  { prefix: '/suppliers', feature: 'signage' },           
  { prefix: '/regulations', feature: 'regulation' },
  { prefix: '/messages', feature: 'messages' },
  { prefix: '/tasks', feature: 'tasks' },
  { prefix: '/announcements', feature: 'announcement' },
  { prefix: '/materials', feature: 'promo' },
];

const FeatureRouteGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  const { isEnabled, loading } = useFeatures();

  const hit = FEATURE_PATH_PREFIXES.find((item) => pathname.startsWith(item.prefix));

  if (hit && loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '64px 0' }}>
        <Spin />
      </div>
    );
  }

  if (hit && !isEnabled(hit.feature)) {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
};

export default FeatureRouteGuard;
