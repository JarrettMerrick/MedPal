
import React from 'react';
import { Badge } from 'antd';

const BADGE_STYLE: React.CSSProperties = {
  backgroundColor: '#FF4D4F',
  color: '#FFFFFF',
  boxShadow: 'none',
};

interface ReviewCountBadgeProps {
  count: number;
  offset?: [number, number];
  size?: 'small' | 'default';
  children?: React.ReactNode;
}

const ReviewCountBadge: React.FC<ReviewCountBadgeProps> = ({
  count, offset, size = 'default', children,
}) => {
  if (count <= 0) return <>{children}</>;
  return (
    <Badge
      count={count}
      overflowCount={99}
      showZero={false}
      size={size}
      offset={offset}
      style={BADGE_STYLE}
    >
      {children}
    </Badge>
  );
};

export default ReviewCountBadge;
