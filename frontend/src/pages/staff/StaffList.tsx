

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

  const {
    value: searchInputValue,
    handleChange: handleSearchChange,
    handleCompositionStart,
    handleCompositionEnd,
  } = useCompositionInput(search, (v) => setParam('search', v));

  const canAddNew = hasPermission(user, PERM_STAFF_CREATE);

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
    } catch {  } finally { setLoading(false); }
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

  const returnState = { returnTo: location.pathname + location.search };

  const hasFilter = Boolean(search || workTypeFilter || deptFilter);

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

      { }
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

      { }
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

                    { }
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
                      { }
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
