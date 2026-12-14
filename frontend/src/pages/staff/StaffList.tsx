// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 员工列表页（卡片式），支持工种/科室筛选和关键词搜索。
 * 12 条/页，卡片布局含照片缩略图、基本信息、"查看详情"入口。
 *
 * [改造 2026-12-11] 版面与交互重构（筛选、分页、权限、URL 参数逻辑未变）：
 * - 筛选区不再套一层 Card：改为页面级筛选条（.filters），底部一根发丝线与列表分界；
 * - 卡片去掉 4px 彩色左边框与彩底 Tag：工种改为「6px 圆点 + 文字」，
 *   避免整页 4 种色块抢走注意力（工种色仍是业务语义色，只降低面积）；
 * - 姓氏首字头像由白字实底块改为浅底中性字，不再与工种色冲突；
 * - 新增右侧抽屉「人员简介」：点卡片即可就地查看照片、身份与专业方向，
 *   需要编辑、追认、修改记录时再进完整资料页（原"查看详情"仍然保留）。
 */

import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { usePageParams } from '../../hooks/usePageParams';
import { useCompositionInput } from '../../hooks/useCompositionInput';
import {
  Row, Col, Input, Select, Button, Pagination, Spin, Empty, Space,
  Flex, Segmented, Tooltip,
} from 'antd';
import { PlusOutlined, SearchOutlined, ClearOutlined } from '@ant-design/icons';
import { useAuth } from '../../contexts/AuthContext';
import { getStaffList } from '../../api/staff';
import { getDepartmentsByCategory } from '../../api/departments';
import type { Staff } from '../../types/staff';
import { WORK_TYPE_OPTIONS, WORK_TYPE_LABELS, WORK_TYPE_DEPT_CATEGORY, WORK_TYPE_HEX } from '../../types/staff';
import { getThumbnailUrl } from '../../utils/imageUtils';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { hasPermission, PERM_STAFF_CREATE } from '../../utils/permissions';

const PAGE_SIZE = 12;

const StaffList: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [departments, setDepartments] = useState<{ id: number; name: string }[]>([]);

  const { params, setParam, setParams } = usePageParams({
    page: '1',
    search: '',
    work_type: '',
    dept: '',
  });

  const page = Number(params.page);
  const search = params.search;
  const workTypeFilter = params.work_type;
  const deptFilter = params.dept;

  // 使用 useCompositionInput 处理 IME 输入
  const {
    value: searchInputValue,
    handleChange: handleSearchChange,
    handleCompositionStart,
    handleCompositionEnd,
  } = useCompositionInput(search, (v) => setParam('search', v));

  const canAddNew = hasPermission(user, PERM_STAFF_CREATE);

  // 工种变化时加载对应科室列表
  useEffect(() => {
    const category = workTypeFilter ? WORK_TYPE_DEPT_CATEGORY[workTypeFilter] || '' : '';
    if (category) {
      getDepartmentsByCategory(category).then(setDepartments);
    } else {
      setDepartments([]);
    }
  }, [workTypeFilter]);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string | number> = { page, page_size: PAGE_SIZE, status: 'active' };
      if (search) params.search = search;
      if (workTypeFilter) params.work_type = workTypeFilter;
      if (deptFilter) params.department = deptFilter;
      const data = await getStaffList(params);
      setStaffList(data.items);
      setTotal(data.total);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [page, search, workTypeFilter, deptFilter]);

  useEffect(() => { loadStaff(); }, [loadStaff]);

  const handleSearch = () => { setParam('page', '1'); };

  const handleWorkTypeChange = (value: string) => {
    setParams({ work_type: value, dept: '', page: '1' });
  };

  const handleClear = () => {
    setParams({ page: '1', search: '', work_type: '', dept: '' });
    setDepartments([]);
  };

  /** 完整资料页的返回路径：从列表进入详情后，「返回」回到当前筛选结果 */
  const returnState = { returnTo: location.pathname + location.search };

  const hasFilter = Boolean(search || workTypeFilter || deptFilter);

  /** 列表项照片：优先侧面照（竖版），退回正面照；无照片时返回空串 */
  const photoOf = (staff: Staff): string => (
    getThumbnailUrl(staff.side_photo) ? (staff.side_photo ?? '') : (staff.front_photo ?? '')
  );

  return (
    <PageContainer>
      <PageHeader
        title="人员介绍"
        extra={canAddNew ? (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => navigate('/staff/new', { state: returnState })}
          >
            新增员工
          </Button>
        ) : undefined}
      />

      {/* 筛选条：一行完成搜索、工种、科室与结果计数 */}
      <div className="filters">
        <Space.Compact style={{ width: 320 }}>
          <Input
            placeholder="按工号或姓名搜索"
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

        <Segmented
          size="small"
          value={workTypeFilter || '__all__'}
          onChange={(v) => handleWorkTypeChange(v === '__all__' ? '' : v as string)}
          options={[
            { label: '全部', value: '__all__' },
            ...WORK_TYPE_OPTIONS,
          ]}
        />

        <Select
          value={deptFilter || undefined}
          onChange={(v: string) => { setParams({ dept: v, page: '1' }); }}
          placeholder={workTypeFilter === 'nurse' ? '全部病区' : '全部科室'}
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 168 }}
          options={departments.map((d) => ({ value: d.name, label: d.name }))}
        />

        {hasFilter && (
          <Button type="text" icon={<ClearOutlined />} onClick={handleClear}>清空</Button>
        )}

        <span className="filters__count">
          共 {total} 名
          {workTypeFilter && ` · ${WORK_TYPE_LABELS[workTypeFilter]}`}
          {deptFilter && ` · ${deptFilter}`}
        </span>
      </div>

      {/* 列表 */}
      {loading ? (
        <Flex justify="center" style={{ padding: 72 }}><Spin size="large" /></Flex>
      ) : staffList.length === 0 ? (
        <Empty description="暂无数据" />
      ) : (
        <>
          <Row gutter={[16, 16]}>
            {staffList.map((staff) => {
              const photo = photoOf(staff);
              return (
                <Col key={staff.employee_id} xs={24} sm={12} lg={8} xl={6}>
                  <div className="person-card">
                    <button
                      type="button"
                      className="person-card__body"
                      /* [调整 2026-12-12] 点击卡片直接跳转完整资料页（原打开「简介」抽屉已下线） */
                      onClick={() => navigate(`/staff/${staff.employee_id}`, { state: returnState })}
                      aria-label={`查看 ${staff.name} 的完整资料`}
                    >
                      <div className="person-card__photo">
                        {photo ? (
                          <SafeImage
                            src={photo}
                            alt={staff.name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        ) : (
                          <span className="person-card__initial">{staff.name.charAt(0)}</span>
                        )}
                      </div>

                      <div className="person-card__info">
                        <span className="person-card__name">{staff.name}</span>
                        <span className="person-card__type">
                          <i
                            className="person-card__dot"
                            style={{ background: WORK_TYPE_HEX[staff.work_type] || 'var(--text-3)' }}
                          />
                          {WORK_TYPE_LABELS[staff.work_type] || staff.work_type}
                        </span>
                        <span className="person-card__id">{staff.employee_id}</span>
                        {staff.department && (
                          <span className="person-card__meta">{staff.department}</span>
                        )}
                        {staff.title && (
                          <span className="person-card__meta">{staff.title}</span>
                        )}
                      </div>
                    </button>

                    {/* [新增 2026-09-11] 待审核变更提示：原文案保留，改为一行弱化文字 */}
                    {staff.pending_change && (
                      <Tooltip
                        title={`由 ${staff.pending_change.submitted_by_name || '本人'} 提交：${staff.pending_change.change_summary || ''}`}
                      >
                        <span className="person-card__pending">
                          {staff.pending_change.level_label}未审核
                          {staff.pending_change.changed_labels?.length
                            ? ` · ${staff.pending_change.changed_labels.join('、')}`
                            : ''}
                        </span>
                      </Tooltip>
                    )}

                    <div className="person-card__foot">
                      {/* [调整 2026-12-12] 「简介」按钮删除（原抽屉预览一并下线），
                          「完整资料」更名「查看详情」，与科室卡片口径一致 */}
                      <Button
                        type="text"
                        size="small"
                        onClick={() => navigate(`/staff/${staff.employee_id}`, { state: returnState })}
                      >
                        查看详情
                      </Button>
                    </div>
                  </div>
                </Col>
              );
            })}
          </Row>

          {total > PAGE_SIZE && (
            <Flex justify="center" style={{ marginTop: 24 }}>
              <Pagination
                current={page}
                total={total}
                pageSize={PAGE_SIZE}
                onChange={(p) => setParam('page', String(p))}
                showTotal={(t) => `共 ${t} 条`}
                showSizeChanger={false}
              />
            </Flex>
          )}
        </>
      )}
    </PageContainer>
  );
};

export default StaffList;
