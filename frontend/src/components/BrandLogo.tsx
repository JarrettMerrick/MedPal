
import React from 'react';

import { useBranding } from '../contexts/BrandingContext';
import { BRAND } from '../theme/tokens';

interface BrandLogoProps {
  height: number;
  style?: React.CSSProperties;
  className?: string;
  alt?: string;
}

const DefaultLogo: React.FC<Required<Pick<BrandLogoProps, 'height'>> & Omit<BrandLogoProps, 'height'>> = ({
  height,
  style,
  className,
  alt = '单位 Logo',
}) => (
  <svg
    viewBox="0 0 32 32"
    width={height}
    height={height}
    className={className}
    role="img"
    aria-label={alt}
    style={{ display: 'block', flexShrink: 0, ...style }}
  >
    <rect width="32" height="32" rx="9" fill={BRAND.primary} />
    <path d="M14 6.6h4v7.4h7.4v4H18v7.4h-4V18H6.6v-4H14z" fill="#FFFFFF" />
  </svg>
);

const BrandLogo: React.FC<BrandLogoProps> = ({ height, style, className, alt = '单位 Logo' }) => {
  const { logoUrl } = useBranding();

  if (!logoUrl) {
    return <DefaultLogo height={height} style={style} className={className} alt={alt} />;
  }

  return (
    <img
      src={logoUrl}
      alt={alt}
      className={className}
      style={{
        height,
        width: 'auto',
        maxWidth: '100%',
        objectFit: 'contain',
        display: 'block',
        ...style,
      }}
    />
  );
};

export default BrandLogo;
