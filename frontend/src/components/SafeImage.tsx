import { setFileToken } from '../utils/tokenStore';


import React from 'react';
import { Image, theme } from 'antd';
import { PictureOutlined } from '@ant-design/icons';
import { getThumbnailUrl, getOriginalUrl } from '../utils/imageUtils';

const { useToken } = theme;

const missingFileCache = new Set<string>();

let lastTokenRefreshAt = 0;
let refreshInFlight: Promise<boolean> | null = null;

async function refreshFileTokenOnce(): Promise<boolean> {
  if (Date.now() - lastTokenRefreshAt < 30_000) return true;
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const resp = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({}),
        });
        if (!resp.ok) return false;
        const data = await resp.json();
        if (data?.file_token) {
          setFileToken(data.file_token);
          lastTokenRefreshAt = Date.now();
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export interface SafeImageRef {
  preview: () => void;
}

interface SafeImageProps {
  src: string | null;
  alt: string;
  className?: string;
  hideOnError?: boolean;
  style?: React.CSSProperties;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement, Event>) => void;
  emptyText?: string;
  preview?: boolean;
  wrapperStyle?: React.CSSProperties;
  useThumbnail?: boolean;
}

const SafeImage = React.forwardRef<SafeImageRef, SafeImageProps>(
  ({ src, alt, className, hideOnError = false, style, wrapperStyle, onLoad, emptyText, preview = true,
    useThumbnail = true }, ref) => {
    const { token } = useToken();

    const isKnownMissing = !!src && missingFileCache.has(src);
    const thumbUrl = src && useThumbnail ? getThumbnailUrl(src) : null;
    const originalUrl = src ? getOriginalUrl(src) : null;
    const [failed, setFailed] = React.useState(isKnownMissing);
    const [imgSrc, setImgSrc] = React.useState<string | undefined>(
      isKnownMissing ? undefined : (thumbUrl || originalUrl || ''),
    );
    const triedRefresh = React.useRef(isKnownMissing);
    const lastSrcRef = React.useRef(src);
    const [previewOpen, setPreviewOpen] = React.useState(false);
    const [previewSrc, setPreviewSrc] = React.useState<string | undefined>(undefined);

    React.useImperativeHandle(ref, () => ({
      preview: () => {
        if (failed) return;
        setPreviewSrc(originalUrl || imgSrc);
        setPreviewOpen(true);
      },
    }));

    React.useEffect(() => {
      if (lastSrcRef.current === src) return;
      lastSrcRef.current = src;
      const missing = !!src && missingFileCache.has(src);
      setFailed(missing);
      triedRefresh.current = missing;
      setImgSrc(
        missing
          ? undefined
          : ((useThumbnail ? getThumbnailUrl(src) : null) || getOriginalUrl(src) || ''),
      );
    }, [src, useThumbnail]);

    const handleError = React.useCallback(async () => {
      const markFailed = (cache: boolean) => {
        if (cache && src) missingFileCache.add(src);
        setFailed(true);
        setImgSrc(undefined);
      };
      if (imgSrc === thumbUrl && originalUrl) {
        setImgSrc(originalUrl);
        return;
      }
      if (!triedRefresh.current) {
        triedRefresh.current = true;
        const ok = await refreshFileTokenOnce();
        if (ok) {
          const retryUrl = getOriginalUrl(src) || getThumbnailUrl(src) || '';
          if (retryUrl === imgSrc) {
            markFailed(true);
            return;
          }
          setImgSrc(retryUrl);
          return;
        }
        markFailed(false);
        return;
      }
      markFailed(true);
    }, [imgSrc, thumbUrl, originalUrl, src]);

    if (!src) {
      if (!emptyText) return null;
      return (
        <div
          className={className}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: token.colorFillQuaternary,
            border: `1px dashed ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadius,
            color: token.colorTextQuaternary,
            fontSize: token.fontSizeSM,
            padding: `${token.paddingMD}px ${token.paddingSM}px`,
            ...style,
          }}
        >
          <PictureOutlined style={{ fontSize: 28, color: token.colorBorder, marginBottom: token.marginXS }} />
          <span>{emptyText}</span>
        </div>
      );
    }

    if (failed) {
      if (hideOnError) return null;
      return (
        <div
          className={className}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: token.colorFillQuaternary,
            border: `1px dashed ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadius,
            color: token.colorTextQuaternary,
            fontSize: token.fontSizeSM,
            padding: `${token.paddingMD}px ${token.paddingSM}px`,
            ...style,
          }}
        >
          <PictureOutlined style={{ fontSize: 28, color: token.colorBorder, marginBottom: token.marginXS }} />
          <span>文件已丢失</span>
          <span style={{ fontSize: token.fontSizeSM, marginTop: token.marginXXS, color: token.colorTextQuaternary }}>请重新上传</span>
        </div>
      );
    }

    return (
      <Image
        src={imgSrc}
        alt={alt}
        className={className}
        style={style}
        wrapperStyle={wrapperStyle}
        onLoad={onLoad}
        onError={handleError}
        preview={preview === false ? false : {
          visible: previewOpen,
          src: previewSrc,
          onVisibleChange: (v) => setPreviewOpen(v),
        }}
      />
    );
  }
);

SafeImage.displayName = 'SafeImage';

export default SafeImage;
