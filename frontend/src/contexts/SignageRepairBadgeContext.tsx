
import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';

import { useAuth } from './AuthContext';
import { useFeatures } from './FeaturesContext';
import { hasPermission, PERM_SIGNAGE_REPAIR } from '../utils/permissions';
import { getSignageRepairPendingCount } from '../api/signage';

const POLL_INTERVAL = 60000;

interface SignageRepairBadgeState {
  pending: number;
  refresh: () => Promise<void>;
}

const SignageRepairBadgeContext = createContext<SignageRepairBadgeState>({
  pending: 0,
  refresh: async () => {},
});

export const useSignageRepairBadge = () => useContext(SignageRepairBadgeContext);

export const SignageRepairBadgeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated, isPendingReview } = useAuth();
  const { isEnabled } = useFeatures();
  const [pending, setPending] = useState(0);

  const canViewRepairs = hasPermission(user, PERM_SIGNAGE_REPAIR)
    && !isPendingReview
    && isEnabled('signage');

  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!isAuthenticated || !canViewRepairs) return;
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const { total } = await getSignageRepairPendingCount();
      setPending(total);
    } catch {
    } finally {
      inFlightRef.current = false;
    }
  }, [isAuthenticated, canViewRepairs]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) {
      setPending(0);
      return;
    }
    refresh();
  }, [isAuthenticated, canViewRepairs, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) return;
    const timer = setInterval(() => { refresh(); }, POLL_INTERVAL);
    return () => clearInterval(timer);
  }, [isAuthenticated, canViewRepairs, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewRepairs) return;
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isAuthenticated, canViewRepairs, refresh]);

  return (
    <SignageRepairBadgeContext.Provider value={{ pending, refresh }}>
      {children}
    </SignageRepairBadgeContext.Provider>
  );
};

export default SignageRepairBadgeProvider;
