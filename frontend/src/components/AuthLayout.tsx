
import React from 'react';

import { useBranding } from '../contexts/BrandingContext';
import BrandLogo from './BrandLogo';

interface AuthLayoutProps {
  children: React.ReactNode;
  formWidth?: number;
}

const AuthLayout: React.FC<AuthLayoutProps> = ({ children, formWidth = 400 }) => {
  const branding = useBranding();

  return (
    <div className="auth">
      <div className="auth__panel" style={{ maxWidth: formWidth }}>
        { }
        <div className="auth__brand">
          <BrandLogo height={32} style={{ flexShrink: 0, maxWidth: 96 }} />
          <div className="auth__brand-text">
            <div className="auth__org" title={branding.orgNameCn}>{branding.orgNameCn}</div>
            <div className="auth__system">{branding.systemName}</div>
            {branding.orgNameEn && <div className="auth__org-en">{branding.orgNameEn}</div>}
          </div>
        </div>

        {children}
      </div>

      { }
      {branding.slogan && <p className="auth__slogan">{branding.slogan}</p>}
    </div>
  );
};

export default AuthLayout;
