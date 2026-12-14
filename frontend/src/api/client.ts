
import axios from 'axios';
import type { AxiosInstance, AxiosError } from 'axios';
import { getAccessToken, setAccessToken, setFileToken, clearTokens, clearSessionHint } from '../utils/tokenStore';

const api = axios.create({
  baseURL: '/api',
  timeout: 10000,
  withCredentials: true,
});

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (error: unknown) => void;
}> = [];

const processQueue = (error: unknown, token: string | null) => {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error);
    } else {
      resolve(token!);
    }
  });
  failedQueue = [];
};

const logoutAndRedirect = () => {
  clearTokens();
  clearSessionHint();
  try {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('file_token');
    localStorage.removeItem('user');
  } catch {
  }
  if (window.location.pathname !== '/login') {
    window.location.href = '/login';
  }
};

const tryRefreshToken = async (): Promise<string | null> => {
  try {
    const response = await axios.post(
      '/api/auth/refresh',
      {},
      { withCredentials: true },
    );
    const newAccessToken = response.data.access_token;
    if (!newAccessToken) return null;
    setAccessToken(newAccessToken);
    if (response.data.file_token) {
      setFileToken(response.data.file_token);
    }
    return newAccessToken;
  } catch {
    return null;
  }
};

function normalizeErrorDetail(error: unknown): void {
  const data = (error as AxiosError<{ detail?: unknown }> | undefined)?.response?.data;
  if (!data || !Array.isArray(data.detail)) return;

  const text = (data.detail as unknown[])
    .map((item) => {
      const rec = item as { loc?: unknown; msg?: unknown };
      const loc = Array.isArray(rec.loc)
        ? (rec.loc as unknown[]).filter(
            (key) => key !== 'body' && key !== 'query' && key !== 'path',
          )
        : [];
      const field = loc.length ? loc.join('.') : '';
      const msg = typeof rec.msg === 'string' ? rec.msg : '';
      if (!msg) return '';
      return field ? `${field}: ${msg}` : msg;
    })
    .filter(Boolean)
    .join('；');
  (data as { detail?: unknown }).detail = text || '请求参数有误';
}

function getRequestId(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const headers = error.response?.headers as unknown as
    | Record<string, unknown>
    | undefined;
  const value = headers?.['x-request-id'];
  return typeof value === 'string' && value ? value : null;
}

function resolveBaseMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const detail = (error.response?.data as { detail?: unknown } | undefined)?.detail;
    if (typeof detail === 'string' && detail) return detail;
    if (error.response?.status === 401) return '登录状态已失效，请重新登录';
    if (error.response?.status === 403) return '没有执行该操作的权限';
    if (error.response?.status === 404) return '请求的资源不存在';
    if (error.code === 'ECONNABORTED') return '请求超时，请稍后重试';
    if (!error.response) return '网络连接失败，请检查网络后重试';
  }
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

export function getErrorMessage(error: unknown, fallback = '操作失败'): string {
  const message = resolveBaseMessage(error, fallback);
  const requestId = getRequestId(error);
  return requestId ? `${message}（请求号 ${requestId}）` : message;
}

function registerAuthInterceptors(instance: AxiosInstance): void {
  instance.interceptors.request.use((config) => {
    const token = getAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config;

      normalizeErrorDetail(error);

      if (error.response?.status === 401 && !originalRequest._retry && !originalRequest.url?.includes('/auth/refresh')) {
        if (isRefreshing) {
          return new Promise((resolve, reject) => {
            failedQueue.push({ resolve, reject });
          }).then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return instance(originalRequest);
          });
        }

        originalRequest._retry = true;
        isRefreshing = true;

        const newToken = await tryRefreshToken();
        if (newToken) {
          processQueue(null, newToken);
          isRefreshing = false;
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
          return instance(originalRequest);
        }

        processQueue(new Error('refresh_failed'), null);
        isRefreshing = false;
        logoutAndRedirect();
        return Promise.reject(error);
      }

      return Promise.reject(error);
    }
  );
}

registerAuthInterceptors(api);

export default api;

export const uploadApi = axios.create({
  baseURL: '/api',
  timeout: 300000,
  withCredentials: true,
});

registerAuthInterceptors(uploadApi);
