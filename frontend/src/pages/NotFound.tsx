// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 404 页面。
 *
 * [新增 2026-11-30] 原实现用 `<Route path="*" element={<Navigate to="/dashboard" />} />`
 * 把任何未知路径静默重定向到工作台：用户手输/收藏了错误地址时看不到任何提示，
 * 只会莫名落到别的页面，排障时也无法区分"路径写错"与"页面被功能开关关掉"。
 * 改为显式 404 提示，并给出返回入口。
 */

import React from 'react';
import { Button, Result } from 'antd';
import { useNavigate } from 'react-router-dom';

const NotFound: React.FC = () => {
  const navigate = useNavigate();

  return (
    <Result
      status="404"
      title="404"
      subTitle="抱歉，你访问的页面不存在或已被移除。"
      extra={
        <Button type="primary" onClick={() => navigate('/dashboard', { replace: true })}>
          返回工作台
        </Button>
      }
    />
  );
};

export default NotFound;
