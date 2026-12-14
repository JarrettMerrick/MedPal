
import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';
import { useAuth } from './AuthContext';
import { useFeatures } from './FeaturesContext';
import { hasPermission, PERM_MESSAGE_VIEW } from '../utils/permissions';
import { getUnreadCount } from '../api/messages';

const POLL_INTERVAL = 30000;

interface MessageUnreadState {
  unread: number;
  setUnread: React.Dispatch<React.SetStateAction<number>>;
  refresh: () => Promise<void>;
}

const MessageUnreadContext = createContext<MessageUnreadState>({
  unread: 0,
  setUnread: () => {},
  refresh: async () => {},
});

export const useMessageUnread = () => useContext(MessageUnreadContext);

export const MessageUnreadProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated, isPendingReview } = useAuth();
  const { isEnabled, loading: featuresLoading } = useFeatures();
  const [unread, setUnread] = useState(0);

  const canViewMessages = hasPermission(user, PERM_MESSAGE_VIEW)
    && !isPendingReview
    && !featuresLoading
    && isEnabled('messages');

  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!isAuthenticated || !canViewMessages) return;
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const { count } = await getUnreadCount();
      setUnread(count);
    } catch {
    } finally {
      inFlightRef.current = false;
    }
  }, [isAuthenticated, canViewMessages]);

  useEffect(() => {
    if (!isAuthenticated || !canViewMessages) {
      setUnread(0);
      return;
    }
    refresh();
  }, [isAuthenticated, canViewMessages, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewMessages) return;
    const timer = setInterval(() => { refresh(); }, POLL_INTERVAL);
    return () => clearInterval(timer);
  }, [isAuthenticated, canViewMessages, refresh]);

  useEffect(() => {
    if (!isAuthenticated || !canViewMessages) return;
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isAuthenticated, canViewMessages, refresh]);

  return (
    <MessageUnreadContext.Provider value={{ unread, setUnread, refresh }}>
      {children}
    </MessageUnreadContext.Provider>
  );
};

export default MessageUnreadProvider;
