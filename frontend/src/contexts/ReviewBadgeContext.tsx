
import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';
import { useAuth } from './AuthContext';
import { useFeatures } from './FeaturesContext';
import {
  hasPermission, PERM_REGULATION_VIEW, PERM_STAFF_APPROVE, PERM_USER_APPROVE,
} from '../utils/permissions';
import { getRegistrationPendingCount } from '../api/registration';
import { getStaffChangePendingCount } from '../api/staffChanges';
import { getRegulationReviewPendingCount } from '../api/regulations';

const POLL_INTERVAL = 60000;

interface ReviewBadgeState {
  registerCount: number;
  changeCount: number;
  regulationCount: number;
  total: number;
  refresh: () => Promise<void>;
}

const ReviewBadgeContext = createContext<ReviewBadgeState>({
  registerCount: 0,
  changeCount: 0,
  regulationCount: 0,
  total: 0,
  refresh: async () => {},
});

export const useReviewBadge = () => useContext(ReviewBadgeContext);

export const ReviewBadgeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated } = useAuth();
  const { isEnabled, loading: featuresLoading } = useFeatures();
  const [registerCount, setRegisterCount] = useState(0);
  const [changeCount, setChangeCount] = useState(0);
  const [regulationCount, setRegulationCount] = useState(0);

  const canApproveRegister = hasPermission(user, PERM_USER_APPROVE);
  const canApproveChange = hasPermission(user, PERM_STAFF_APPROVE);
  const canReviewRegulation = hasPermission(user, PERM_REGULATION_VIEW)
    && !featuresLoading
    && isEnabled('regulation');

  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!isAuthenticated) return;
    if (!canApproveRegister && !canApproveChange && !canReviewRegulation) {
      setRegisterCount(0);
      setChangeCount(0);
      setRegulationCount(0);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const [reg, chg, rule] = await Promise.all([
        canApproveRegister ? getRegistrationPendingCount().catch(() => null) : Promise.resolve(null),
        canApproveChange ? getStaffChangePendingCount().catch(() => null) : Promise.resolve(null),
        canReviewRegulation ? getRegulationReviewPendingCount().catch(() => null) : Promise.resolve(null),
      ]);
      if (reg !== null) setRegisterCount(reg);
      if (chg !== null) setChangeCount(chg);
      if (rule !== null) setRegulationCount(rule);
    } finally {
      inFlightRef.current = false;
    }
  }, [isAuthenticated, canApproveRegister, canApproveChange, canReviewRegulation]);

  useEffect(() => {
    if (!canReviewRegulation) setRegulationCount(0);
  }, [canReviewRegulation]);

  useEffect(() => {
    if (!isAuthenticated) {
      setRegisterCount(0);
      setChangeCount(0);
      setRegulationCount(0);
      return;
    }
    refresh();
  }, [isAuthenticated, refresh]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = setInterval(() => { refresh(); }, POLL_INTERVAL);
    return () => clearInterval(timer);
  }, [isAuthenticated, refresh]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isAuthenticated, refresh]);

  const value: ReviewBadgeState = {
    registerCount,
    changeCount,
    regulationCount,
    total: registerCount + changeCount + regulationCount,
    refresh,
  };

  return <ReviewBadgeContext.Provider value={value}>{children}</ReviewBadgeContext.Provider>;
};

export default ReviewBadgeProvider;
