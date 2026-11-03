// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求列表
 *
 * [新增 2026-09-30] 三种视图共用一份数据，差异只在默认筛选与列表内容：
 *   - 品牌部（拥有任一任务管理权限）：默认「全部」，看得到排期序号与全部任务；
 *   - 普通员工：接口层已限定为「与本人关联的任务」，页面不额外过滤；
 *   - 金额相关列/字段按 task.view_amount 显隐（后端不返回时前端也无从展示）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  // [修复 2026-10-05] 筛选区改用 Flex 单行布局后，Row / Col 在本页已无引用，故移除
  App, Button, Card, Flex, Input, Segmented, Select, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import { BarChartOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useAuth } from '../../contexts/AuthContext';
import {
  PERM_TASK_CREATE, PERM_TASK_EDIT, TASK_MANAGER_PERMS,
  hasAnyPermission, hasPermission,
} from '../../utils/permissions';
import { getOwnerOptions, getTasks } from '../../api/tasks';
import type { MemberOption } from '../../types/task';
import { TASK_STATUS_MAP, taskStatusLabel, taskTypeTag, taskUrgency } from '../../constants/taskFields';
import type { DesignTask } from '../../types/task';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;

/**
 * [修复 2026-10-05] 日期只取「年月日」。
 * 后端 demand_date / planned_finish_date 以 ISO 时间串返回（如 2026-10-05T00:00:00），
 * 直接渲染会把 T00:00:00 也显示出来。
 */
const fmtDate = (value?: string | null): string => (value ? value.slice(0, 10) : '');

/**
 * [新增 2026-10-20] 顶部需求分组页签。
 * 未完成 = 除「任务完成 / 已作废」以外的全部状态；已完成 / 已作废分别对应终态。
 */
type TaskStatusGroup = 'all' | 'active' | 'completed' | 'cancelled';

const STATUS_GROUP_OPTIONS: { value: TaskStatusGroup; label: string }[] = [
  { value: 'all', label: '所有需求' },
  { value: 'active', label: '未完成需求' },
  { value: 'completed', label: '已完成需求' },
  { value: 'cancelled', label: '已作废需求' },
];

const TaskList: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { message } = App.useApp();

  const [items, setItems] = useState<DesignTask[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);

  const [keyword, setKeyword] = useState('');
  // [新增 2026-10-20] 默认只看未完成需求（进行中的工作最需要关注）
  const [statusGroup, setStatusGroup] = useState<TaskStatusGroup>('active');
  const [status, setStatus] = useState<string | undefined>();
  const [urgency, setUrgency] = useState<string | undefined>();
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  // [调整 2026-10-20] 列表与筛选由「项目负责人」改为「申请人」：
  // 需求归属人是提出需求的人，负责人属于指派结果，放在列表首屏价值较低。
  const [applicantFilter, setApplicantFilter] = useState<string | undefined>();
  const [applicantOptions, setApplicantOptions] = useState<MemberOption[]>([]);
  const [applicantSearching, setApplicantSearching] = useState(false);

  const canCreate = hasPermission(user, PERM_TASK_CREATE);
  const canEdit = hasPermission(user, PERM_TASK_EDIT);
  const isManager = hasAnyPermission(user, ...TASK_MANAGER_PERMS);

  const load = useCallback(async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true);
    try {
      const data = await getTasks({
        page: nextPage,
        page_size: nextPageSize,
        keyword: keyword.trim() || undefined,
        // [新增 2026-10-20] 页签分组（all 时不传，等价于不加分组条件）
        status_group: statusGroup === 'all' ? undefined : statusGroup,
        status,
        urgency,
        // [调整 2026-10-20] 按申请人筛选（后端 applicant 参数）
        applicant: applicantFilter,
        overdue: onlyOverdue ? true : undefined,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, keyword, statusGroup, status, urgency, applicantFilter, onlyOverdue, message]);

  useEffect(() => {
    load(1, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusGroup, status, urgency, applicantFilter, onlyOverdue]);

  useEffect(() => {
    // 候选人接口需要 task.create / task.edit 权限；无权限者不请求（避免无谓的 403）
    if (!canCreate && !canEdit) return;
    // [调整 2026-10-20] 复用 owner-options（后端返回的是**全部启用账号**，不限角色），
    // 作为「申请人」筛选的候选；接口语义是"可选人员"，用于申请人与负责人均成立。
    getOwnerOptions().then(setApplicantOptions).catch(() => setApplicantOptions([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // [调整 2026-10-20] 导出入口已迁至「数据管理 → 协作需求导出」，
  // 在那里可以配置更完整的筛选条件与日期区间，列表页只保留查看/新增/月度汇总。

  /**
   * [调整 2026-10-20] 列宽预算：合计 890px
   * （排期 150 + 编号/标题 230 + 状态 140 + 时间 150 + 申请人 100 + 操作 110），
   * 在 1280px 屏幕（Card 内可用 ≈940px）下也能单屏铺满，不产生横向滚动。
   *
   * 关键取舍：
   *   1) 「关联人数」「安装总价」移出列表——关联信息在需求详情查看，金额按权限在详情查看；
   *   2) 「紧急度」并入「状态」列（状态 Tag + 紧急度 Tag + 逾期 Tag 两行）；
   *   3) 「时间」压成两行（需求时间 / 剩余工作日 · 预计完成），完整文案进 tooltip；
   *   4) 表格使用 tableLayout="fixed"，不再设置 scroll.x（设了就会强制出滚动条）。
   */
  const columns: ColumnsType<DesignTask> = [
    {
      title: '排期',
      dataIndex: 'seq',
      // [调整 2026-10-20] 两行展示（第 N 位 + 排队号），「前方还有 X 个」收进 tooltip，
      // 列宽由 170 收窄到 150，避免挤压其它列
      width: 150,
      align: 'center',
      render: (seq: number | null, record) => {
        if (record.status === 'installed') return <Text type="secondary">已完成</Text>;
        if (record.status === 'cancelled') return <Text type="secondary">已作废</Text>;
        if (!seq) return <Text type="secondary">进行中</Text>;
        // 前方排队数由后端按全量排队任务计算（不按可见性裁剪），前端仅做兜底
        const ahead = record.queue_ahead ?? Math.max(seq - 1, 0);
        return (
          <Flex vertical gap={2} align="center">
            <Tooltip title="排队中的任务按需求时间由近到远排序，无需求时间的按录入先后排在后面">
              <Tag
                color={seq === 1 ? 'red' : seq <= 3 ? 'orange' : 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                第 {seq} 位
              </Tag>
            </Tooltip>
            {record.queue_no && (
              <Tooltip
                title={(
                  <span>
                    您的排队号为：{record.queue_no}
                    <br />
                    前方还有 {ahead} 个任务正在排队
                  </span>
                )}
              >
                <Text strong style={{ fontSize: 12, letterSpacing: 0.4 }}>
                  排队号 {record.queue_no}
                </Text>
              </Tooltip>
            )}
          </Flex>
        );
      },
    },
    {
      title: '需求编号 / 标题',
      dataIndex: 'oa_no',
      // [调整 2026-10-20] 240 → 230，为状态/时间列腾出空间
      width: 230,
      render: (_: string, record) => (
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Text strong ellipsis={{ tooltip: record.oa_no }}>{record.oa_no}</Text>
          {/* [新增 2026-10-05] 类型以小标签形式跟在标题前，不单独占一列（省宽度） */}
          <Flex gap={4} align="center" style={{ minWidth: 0 }}>
            <Tag color={taskTypeTag(record.task_type).color} style={{ marginInlineEnd: 0, flex: '0 0 auto' }}>
              {taskTypeTag(record.task_type).label}
            </Tag>
            {/* [调整 2026-10-20] 申请人已单独成列，标题行不再重复展示 */}
            <Text type="secondary" style={{ fontSize: 12 }} ellipsis={{ tooltip: record.title }}>
              {record.title}
            </Text>
          </Flex>
        </Flex>
      ),
    },
    {
      // [调整 2026-10-20] 合并「紧急度」列：状态 / 紧急度 / 逾期同格两行展示，省下一整列宽度
      title: '状态',
      dataIndex: 'status',
      width: 140,
      render: (value: string, record) => {
        const meta = TASK_STATUS_MAP[value];
        return (
          <Flex vertical gap={2} align="flex-start">
            <Tag color={meta?.color || 'default'} style={{ marginInlineEnd: 0 }}>
              {taskStatusLabel(value)}
            </Tag>
            <Flex gap={4} wrap>
              <Tag color={taskUrgency(record.urgency).color} style={{ marginInlineEnd: 0 }}>
                {taskUrgency(record.urgency).label}
              </Tag>
              {record.is_overdue && <Tag color="red" style={{ marginInlineEnd: 0 }}>已逾期</Tag>}
            </Flex>
          </Flex>
        );
      },
    },
    {
      // [调整 2026-10-20] 时间列压缩：第一行需求时间，第二行「剩余工作日 · 预计完成」，
      // 完整文案进 tooltip，避免三行把行高撑高、也避免占 205px 拖出横向滚动。
      title: '时间',
      key: 'time',
      width: 150,
      render: (_: unknown, record) => {
        const left = record.workdays_left;
        const leftText = (left === null || left === undefined || !record.demand_date)
          ? ''
          : left < 0 ? `超期${Math.abs(left)}工作日` : `剩 ${left} 工作日`;
        const planText = record.estimated_finish_date
          ? `${record.estimated ? '预计' : '计划'} ${fmtDate(record.estimated_finish_date)}`
          : '';
        const secondLine = [leftText, planText].filter(Boolean).join(' · ') || '—';
        return (
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Text ellipsis={{ tooltip: record.demand_date ? fmtDate(record.demand_date) : '无固定需求时间' }}>
              {record.demand_date ? fmtDate(record.demand_date) : '无固定需求时间'}
            </Text>
            <Text
              type={left !== null && left !== undefined && left < 0 ? 'danger' : 'secondary'}
              style={{ fontSize: 12 }}
              ellipsis={{ tooltip: secondLine }}
            >
              {secondLine}
            </Text>
          </Flex>
        );
      },
    },
    {
      // [调整 2026-10-20] 原「项目负责人」列改为「申请人」：
      // 列表首屏更需要看到"谁提的需求"，负责人可在详情页查看。
      title: '申请人',
      dataIndex: 'applicant_name',
      width: 100,
      render: (value: string | null, record) => (
        value ? (
          <Text ellipsis={{ tooltip: value }}>{value}</Text>
        ) : (
          <Text type="secondary" ellipsis={{ tooltip: record.applicant_user_id || '' }}>
            {record.applicant_user_id || '—'}
          </Text>
        )
      ),
    },
  ];

  // [调整 2026-10-20] 操作列不再 fixed：表格本身已无横向滚动，固定列只会在窄屏遮挡内容；
  // 「关联人数」「安装总价」两列移出列表（关联看详情，金额按权限看详情）。
  columns.push({
    title: '操作',
    key: 'action',
    width: 110,
    render: (_: unknown, record) => (
      <Space size={4}>
        <Button type="link" size="small" onClick={() => navigate(`/tasks/${record.id}`)}>查看</Button>
        {canEdit && (
          <Button type="link" size="small" onClick={() => navigate(`/tasks/edit/${record.id}`)}>编辑</Button>
        )}
      </Space>
    ),
  });

  return (
    <PageContainer>
      <PageHeader
        title="协作需求"
        extra={
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={() => load()} loading={loading}>刷新</Button>
            {isManager && (
              <Button icon={<BarChartOutlined />} onClick={() => navigate('/tasks/report')}>月度汇总</Button>
            )}
            {canCreate && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/tasks/new')}>
                新增需求
              </Button>
            )}
          </Space>
        }
      />

      <Card style={{ marginBottom: 16 }}>
        {/* [新增 2026-10-20] 需求分组页签：所有 / 未完成（默认）/ 已完成 / 已作废。
            切换页签时清空「状态」精确筛选，避免「已完成 + 状态=排队」这类组合筛出空列表。 */}
        <Segmented
          value={statusGroup}
          onChange={(value) => {
            setStatusGroup(value as TaskStatusGroup);
            setStatus(undefined);
            setPage(1);
          }}
          options={STATUS_GROUP_OPTIONS}
          style={{ marginBottom: 12 }}
        />

        {/* [修复 2026-10-05] 筛选区改为「始终占一行」：
            原用 Row/Col 24 栅格，sm 断点下各列 span 总和为 36（>24），在 IDE 预览、
            分屏或窗口宽度 < 768px 时会换到第二行；这里改为 Flex + wrap={false}，
            各控件按 flex 基准**等比压缩**而不是掉行，窄窗口下同样保持一行。 */}
        <Flex gap={12} wrap={false} align="center">
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <Input.Search
              placeholder="需求编号 / 标题"
              allowClear
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onSearch={() => load(1, pageSize)}
            />
          </div>
          <div style={{ flex: '0 1 130px', minWidth: 0 }}>
            <Select
              placeholder="状态" allowClear style={{ width: '100%' }}
              value={status} onChange={(v) => { setStatus(v); setPage(1); }}
              options={Object.entries(TASK_STATUS_MAP).map(([value, meta]) => ({ value, label: meta.label }))}
            />
          </div>
          <div style={{ flex: '0 1 120px', minWidth: 0 }}>
            <Select
              placeholder="紧急度" allowClear style={{ width: '100%' }}
              value={urgency} onChange={(v) => { setUrgency(v); setPage(1); }}
              options={[
                { value: 'critical', label: '十分紧急' },
                { value: 'urgent', label: '紧急' },
                { value: 'normal', label: '普通' },
              ]}
            />
          </div>
          {/* [调整 2026-10-20] 筛选条件由「项目负责人」改为「申请人」，
              与列表列保持一致（候选人接口返回全院启用账号，可搜索）；
              无管理权限者不展示该筛选 */}
          {(canCreate || canEdit) && (
            <div style={{ flex: '0 1 150px', minWidth: 0 }}>
              <Select
                placeholder="申请人"
                allowClear
                showSearch
                optionFilterProp="label"
                style={{ width: '100%' }}
                value={applicantFilter}
                loading={applicantSearching}
                onSearch={(value) => {
                  setApplicantSearching(true);
                  getOwnerOptions(value)
                    .then(setApplicantOptions)
                    .catch(() => setApplicantOptions([]))
                    .finally(() => setApplicantSearching(false));
                }}
                onChange={(value) => { setApplicantFilter(value); setPage(1); }}
                options={applicantOptions.map((item) => ({
                  value: item.employee_id,
                  label: `${item.name}（${item.employee_id}）`,
                }))}
              />
            </div>
          )}
          <div style={{ flex: '0 0 auto' }}>
            <Space size={6}>
              <Switch checked={onlyOverdue} onChange={(checked) => { setOnlyOverdue(checked); setPage(1); }} />
              <Text style={{ whiteSpace: 'nowrap' }}>只看已逾期</Text>
            </Space>
          </div>
        </Flex>
      </Card>

      <Card>
        <Table<DesignTask>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={items}
          // [调整 2026-10-20] 不再设置 scroll.x：列宽合计（880px）小于容器可用宽度，
          // 固定布局即可单屏完整展示；此前的「scroll.x = 列宽和」会强制出现横向滚动条。
          tableLayout="fixed"
          // [调整 2026-10-20] 关联信息默认不在列表展示，整行点击进入详情查看
          // （操作列内的按钮/链接不触发行跳转）
          onRow={(record) => ({
            style: { cursor: 'pointer' },
            onClick: (event) => {
              const target = event.target as HTMLElement;
              if (target.closest('button, a')) return;
              navigate(`/tasks/${record.id}`);
            },
          })}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (value) => `共 ${value} 个任务`,
            onChange: (nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
              load(nextPage, nextSize);
            },
          }}
        />
      </Card>
    </PageContainer>
  );
};

export default TaskList;
