
let accessToken: string | null = null;
let fileToken: string | null = null;

export const getAccessToken = (): string | null => accessToken;

export const setAccessToken = (token: string | null): void => {
  accessToken = token;
};

export const getFileToken = (): string | null => fileToken;

export const setFileToken = (token: string | null): void => {
  fileToken = token;
};

export const clearTokens = (): void => {
  accessToken = null;
  fileToken = null;
};

const SESSION_HINT_COOKIE = 'mp_session';

export const hasSessionHint = (): boolean =>
  typeof document !== 'undefined' &&
  document.cookie.split('; ').some((c) => c.startsWith(`${SESSION_HINT_COOKIE}=`));

export const clearSessionHint = (): void => {
  if (typeof document === 'undefined') return;
  document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; path=/; SameSite=Lax`;
};
