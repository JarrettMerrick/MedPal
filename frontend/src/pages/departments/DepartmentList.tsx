// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 科室列表页（卡片式），支持搜索和分类展示。
 * 卡片包含科室名称、介绍、特色技术/设备统计、查看详情；整卡可点跳转详情。
 * [调整 2026-12-12] 「删除」操作移至详情页页头，卡片不再挂删除按钮。
 * 
 * 改造说明（v1.1.0）：
 * - [改进] 手写搜索 → Input.Search + Button
 * - [改进] 手写卡片 grid → Row/Col + Card
 * - [改进] 手写分页 → Pagination
 * - [改进] confirm/alert → Modal.confirm / message
 * - [改进] 内联 SVG → @ant-design/icons
 */

import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { usePageParams } from '../../hooks/usePageParams';
import { useCompositionInput } from '../../hooks/useCompositionInput';
import { Row, Col, Card, Input, Button, Typography, Pagination, Spin, Empty, Space, Flex, theme } from 'antd';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { getDepartments } from '../../api/departments';
import { useAuth } from '../../contexts/AuthContext';
import { useLayout } from '../../contexts/LayoutContext';
import type { Department } from '../../types/department';
import { DEPT_CATEGORY_HEX } from '../../types/staff';
import { hasPermission, PERM_DEPT_CREATE } from '../../utils/permissions';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text, Paragraph } = Typography;
const { useToken } = theme;
const PAGE_SIZE = 20;

const DepartmentList: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { sidebarCollapsed } = useLayout();
  const { token } = useToken();
  const [departments, setDepartments] = useState<Department[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const { params, setParam } = usePageParams({
    page: '1',
    search: '',
  });

  const page = Number(params.page);
  const search = params.search;

  // 使用 useCompositionInput 处理 IME 输入
  const {
    value: searchInputValue,
    handleChange: handleSearchChange,
    handleCompositionStart,
    handleCompositionEnd,
  } = useCompositionInput(search, (v) => setParam('search', v));

  const canCreate = hasPermission(user, PERM_DEPT_CREATE);

  const fetchData = async (p = page, s = search) => {
    setLoading(true);
    try {
      const res = await getDepartments({ page: p, page_size: PAGE_SIZE, search: s || undefined });
      setDepartments(res.items);
      setTotal(res.total);
    } finally { setLoading(false); }
  };

  useEffect(() => { fetchData(); }, [page, search]);

  const handleSearch = () => { setParam('page', '1'); };

  // 响应式列数（与侧边栏状态联动）
  const getColSpan = () => {
    if (sidebarCollapsed) return { xs: 24, sm: 12, lg: 8, xl: 6 };
    return { xs: 24, sm: 12, lg: 8, xl: 6, xxl: 6 };
  };

  return (
    <PageContainer>
      {/* 头部 */}
      <PageHeader
        title="科室介绍"
        extra={canCreate ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/departments/new', { state: { returnTo: location.pathname + location.search } })}>
            新增科室
          </Button>
        ) : undefined}
      />

      {/* 搜索 */}
      <Card style={{ marginBottom: token.marginLG }}>
        <Space.Compact style={{ width: '100%' }}>
          <Input
            // [修复 2026-09-05] 补充 id：消除「表单元素缺少 id/name」可访问性告警
            id="department-search"
            placeholder="搜索科室名称..."
            value={searchInputValue}
            onChange={handleSearchChange}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onPressEnter={handleSearch}
            prefix={<SearchOutlined />}
            allowClear
          />
          <Button type="primary" onClick={handleSearch}>搜索</Button>
        </Space.Compact>
      </Card>

      {/* 列表 */}
      {loading ? (
        <Flex justify="center" style={{ padding: token.paddingLG * 3 }}><Spin size="large" /></Flex>
      ) : departments.length === 0 ? (
        <Empty description="暂无数据" />
      ) : (
        <>
          <Row gutter={[token.marginMD, token.marginMD]}>
            {departments.map((d) => (
              <Col key={d.id} {...getColSpan()}>
                <Card
                  hoverable
                  /* [调整 2026-12-12] 点击卡片直接跳转详情页（与人员卡片交互一致） */
                  onClick={() => navigate(`/departments/view/${d.id}`, { state: { returnTo: location.pathname + location.search } })}
                  style={{ cursor: 'pointer' }}
                  styles={{ body: { padding: token.paddingMD } }}
                >
                  {/* [调整 2026-12-11] 去掉 4px 类别色条与彩底标签：
                      整页几十张卡片各带一条高饱和平色，是页面最吵的元素；
                      类别改为「圆点 + 文字」，颜色仍在，面积降到最小 */}
                  <span className="person-card__type" style={{ marginBottom: token.marginXS }}>
                    <i
                      className="person-card__dot"
                      style={{ background: DEPT_CATEGORY_HEX[d.category] || 'var(--text-3)' }}
                    />
                    {d.category}
                  </span>
                  <Text strong style={{ display: 'block', marginBottom: token.marginXS, fontSize: token.fontSizeLG }}>{d.name}</Text>
                  <Paragraph type="secondary" ellipsis={{ rows: 2 }} style={{ fontSize: token.fontSizeSM }}>
                    {d.description || '暂无介绍'}
                  </Paragraph>
                  <Space size={token.marginLG} style={{ marginBottom: token.marginSM }}>
                    {d.specialties?.length > 0 && <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{d.specialties.length} 项特色技术</Text>}
                    {d.equipments?.length > 0 && <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{d.equipments.length} 台特色设备</Text>}
                  </Space>
                  {/* [调整 2026-12-12] 「删除」按钮移至详情页（页头已有，权限口径不变）；
                      底栏只留「查看详情」，stopPropagation 避免与整卡点击重复跳转 */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: token.marginSM, paddingTop: token.marginXS, borderTop: '1px solid var(--line-softer)' }}>
                    <Button
                      type="link"
                      size="small"
                      style={{ paddingInline: 0 }}
                      onClick={(e) => { e.stopPropagation(); navigate(`/departments/view/${d.id}`, { state: { returnTo: location.pathname + location.search } }); }}
                    >
                      查看详情
                    </Button>
                  </div>
                </Card>
              </Col>
            ))}
          </Row>

          {total > PAGE_SIZE && (
            <Flex justify="center" style={{ marginTop: token.marginLG }}>
              <Pagination current={page} total={total} pageSize={PAGE_SIZE} onChange={(p) => setParam('page', String(p))} showTotal={(t) => `共 ${t} 条`} showSizeChanger={false} />
            </Flex>
          )}
        </>
      )}
    </PageContainer>
  );
};

export default DepartmentList;
