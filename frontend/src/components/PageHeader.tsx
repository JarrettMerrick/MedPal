

import React from 'react';
import { Button, Flex, Space, Typography } from 'antd';
import { LeftOutlined } from '@ant-design/icons';
import { LAYOUT } from '../theme/tokens';

const { Title } = Typography;

interface PageHeaderProps {
  title: string;
  onBack?: () => void;
  extra?: React.ReactNode;
}

const PageHeader: React.FC<PageHeaderProps> = ({ title, onBack, extra }) => {
  return (
    <Flex
      justify="space-between"
      align="center"
      wrap="wrap"
      gap={LAYOUT.HEADER.gap}
      style={{ marginBottom: LAYOUT.HEADER.marginBottom }}
    >
      <Space size={LAYOUT.HEADER.gap} align="center">
        {onBack && (
          <Button type="text" icon={<LeftOutlined />} onClick={onBack}>
            返回
          </Button>
        )}
        <Title level={4} style={{ margin: 0, fontSize: 20, lineHeight: 1.4 }}>{title}</Title>
      </Space>
      {extra && <Space>{extra}</Space>}
    </Flex>
  );
};

export default PageHeader;
