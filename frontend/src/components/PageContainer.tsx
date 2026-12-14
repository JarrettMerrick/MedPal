

import React from 'react';

interface PageContainerProps {
  maxWidth?: number;
  children: React.ReactNode;
}

const PageContainer: React.FC<PageContainerProps> = ({ maxWidth, children }) => {
  const style: React.CSSProperties = maxWidth
    ? { maxWidth, margin: '0 auto', width: '100%' }
    : { width: '100%' };

  return <div style={style}>{children}</div>;
};

export default PageContainer;
