
import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';
import type { UserInfo } from '../types/user';
import { login as apiLogin, demoLogin, getMe, logout as apiLogout } from '../api/auth';
import { getAccessToken, setAccessToken, setFileToken, clearTokens, hasSessionHint, clearSessionHint } from '../utils/tokenStore';

interface AuthState {
  user: UserInfo | null;
  token: string | null;
  isAuthenticated: boolean;
  isFirstLogin: boolean;
  isPendingReview: boolean;
  isLoading: boolean;
  login: (employeeId: string, password: string, rememberMe?: boolean) => Promise<UserInfo>;
  quickLogin: (employeeId: string) => Promise<UserInfo>;
  logout: () => void;
  setUser: (user: UserInfo) => void;
  applyAuthTokens: (accessToken: string, fileToken?: string) => void;
}

const AuthContext = createContext<AuthState>(null!);

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [token, setToken] = useState<string | null>(getAccessToken());
  const [isLoading, setIsLoading] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      if (!hasSessionHint()) {
        setIsLoading(false);
        return;
      }
      try {
        const res = await axios.post('/api/auth/refresh', {}, { withCredentials: true });
        const accessToken = res.data?.access_token;
        if (!accessToken) {
          if (!cancelled) setIsLoading(false);
          return;
        }
        setAccessToken(accessToken);
        if (res.data?.file_token) setFileToken(res.data.file_token);
        if (cancelled) return;
        setToken(accessToken);
        const me = res.data?.user ?? (await getMe());
        if (cancelled) return;
        setUser(me);
      } catch {
        clearTokens();
        clearSessionHint();
        if (!cancelled) {
          setToken(null);
          setUser(null);
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const applySession = (res: Awaited<ReturnType<typeof apiLogin>>) => {
    setAccessToken(res.access_token);
    if (res.file_token) setFileToken(res.file_token);
    setToken(res.access_token);
    setUser(res.user);
    return res.user;
  };

  const login = async (employeeId: string, password: string, rememberMe: boolean = false) => {
    const res = await apiLogin(employeeId, password, rememberMe);
    return applySession(res);
  };

  const quickLogin = async (employeeId: string) => {
    const res = await demoLogin(employeeId);
    return applySession(res);
  };

  const applyAuthTokens = (accessToken: string, fileToken?: string) => {
    setAccessToken(accessToken);
    if (fileToken) setFileToken(fileToken);
    setToken(accessToken);
  };

  const logout = () => {
    apiLogout(undefined, getAccessToken() ?? undefined).catch(() => {
    });
    clearTokens();
    clearSessionHint();
    setToken(null);
    setUser(null);
    setIsLoading(false);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token && !!user,
        isFirstLogin: !!user?.must_change_password,
        isPendingReview: user?.review_status === 'pending',
        isLoading,
        login,
        quickLogin,
        logout,
        setUser,
        applyAuthTokens,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
