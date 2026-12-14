
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App, Button, Flex, Input, Segmented, Select, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import { BarChartOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useAuth } from '../../contexts/AuthContext';
import {
  PERM_TASK_CREATE, PERM_TASK_EDIT,
  hasPermission, isTaskManager,
} from '../../utils/permissions';
import { getOwnerOptions, getTasks } from '../../api/tasks';
import type { MemberOption } from '../../types/task';
import { TASK_STATUS_MAP, taskStatusLabel, taskTypeTag } from '../../constants/taskFields';
import type { DesignTask } from '../../types/task';
import PageContainer from '../../components/PageContainer';
import PersonName from '../../components/PersonName';
import PageHeader from '../../components/PageHeader';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;

const fmtDate = (value?: string | null): string => (value ? value.slice(0, 10) : '');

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
  const [statusGroup, setStatusGroup] = useState<TaskStatusGroup>('active');
  const [status, setStatus] = useState<string | undefined>();
  const [urgency, setUrgency] = useState<string | undefined>();
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [applicantFilter, setApplicantFilter] = useState<string | undefined>();
  const [applicantOptions, setApplicantOptions] = useState<MemberOption[]>([]);
  const [applicantSearching, setApplicantSearching] = useState(false);

  const canCreate = hasPermission(user, PERM_TASK_CREATE);
  const canEdit = hasPermission(user, PERM_TASK_EDIT);
  const isManager = isTaskManager(user);

  const load = useCallback(async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true);
    try {
      const data = await getTasks({
        page: nextPage,
        page_size: nextPageSize,
        keyword: keyword.trim() || undefined,
        status_group: statusGroup === 'all' ? undefined : statusGroup,
        status,
        urgency,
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
  }, [statusGroup, status, urgency, applicantFilter, onlyOverdue]);

  useEffect(() => {
    if (!canCreate && !canEdit) return;
    getOwnerOptions().then(setApplicantOptions).catch(() => setApplicantOptions([]));
  }, [user]);

  const columns: ColumnsType<DesignTask> = [
    {
      title: '排期',
      dataIndex: 'seq',
      width: 110,
      align: 'center',
      render: (seq: number | null, record) => {
        if (record.status === 'installed') return <Text type="secondary">已完成</Text>;
        if (record.status === 'cancelled') return <Text type="secondary">已作废</Text>;
        if (!seq) return <Text type="secondary">进行中</Text>;
        const ahead = record.queue_ahead ?? Math.max(seq - 1, 0);
        return (
          <Flex vertical gap={2} align="center">
            <Tooltip title="排队中的任务按需求时间由近到远排序，无需求时间的按录入先后排在后面">
              { }
              <span className={`task-seq${seq <= 3 ? ' task-seq--hot' : ''}`}>
                第 {seq} 位
              </span>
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
      title: '需求标题/编号',
      dataIndex: 'title',
      width: 300,
      render: (_: string, record) => (
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          { }
          <Flex gap={6} align="center" style={{ minWidth: 0 }}>
            { }
            <span className="task-type">{taskTypeTag(record.task_type).label}</span>
            <Text strong ellipsis={{ tooltip: record.title }}>{record.title}</Text>
          </Flex>
          <Text type="secondary" style={{ fontSize: 12 }} ellipsis={{ tooltip: record.oa_no }}>
            {record.oa_no}
          </Text>
        </Flex>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string, record) => {
        const meta = TASK_STATUS_MAP[value];
        return (
          <Flex vertical gap={2} align="flex-start">
            <Tag color={meta?.color || 'default'} style={{ marginInlineEnd: 0 }}>
              {taskStatusLabel(value)}
            </Tag>
            { }
            {(record.urgency === 'critical' || record.urgency === 'urgent' || record.is_overdue) && (
              <Flex gap={8} wrap>
                {record.urgency === 'critical' && <span className="queue__flag">十分紧急</span>}
                {record.urgency === 'urgent' && <span className="queue__flag--warn">紧急</span>}
                {record.is_overdue && <span className="queue__flag">已逾期</span>}
              </Flex>
            )}
          </Flex>
        );
      },
    },
    {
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
      title: '申请人',
      dataIndex: 'applicant_name',
      width: 140,
      render: (value: string | null, record) => (
        <PersonName name={value} employeeId={record.applicant_user_id} />
      ),
    },
  ];

  columns.push({
    title: '操作',
    key: 'action',
    width: 110,
    render: (_: unknown, record) => (
      <Space size={4}>
        <Button type="link" size="small" onClick={() => navigate(`/tasks/${record.id}`)}>查看</Button>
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

      { }
      <div className="filters filters--stacked">
        { }
        <Segmented
          value={statusGroup}
          onChange={(value) => {
            setStatusGroup(value as TaskStatusGroup);
            setStatus(undefined);
            setPage(1);
          }}
          options={STATUS_GROUP_OPTIONS}
        />

        { }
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
          { }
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
      </div>

      <section className="panel">
        <div className="panel__body panel__body--flush">
          <Table<DesignTask>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={items}
          tableLayout="fixed"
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
        </div>
      </section>
    </PageContainer>
  );
};

export default TaskList;
