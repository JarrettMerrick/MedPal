

import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from 'antd';
import {
  MobileOutlined, TeamOutlined, BankOutlined, ScheduleOutlined,
  FolderOpenOutlined, TagsOutlined, NotificationOutlined, RightOutlined,
} from '@ant-design/icons';
import { useAuth } from '../contexts/AuthContext';
import { getStaffList, getStaff } from '../api/staff';
import RichTextContent from '../components/RichTextContent';
import {
  hasPermission, PERM_SIGNAGE_INSPECTION, PERM_TASK_VIEW,
  PERM_SIGNAGE_VIEW, PERM_FILE_VIEW,
} from '../utils/permissions';
import { getTaskDashboard } from '../api/tasks';
import { taskStatusLabel, taskUrgency } from '../constants/taskFields';
import type { DesignTask, TaskOverview } from '../types/task';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { useFeatures } from '../contexts/FeaturesContext';
import { getLatestAnnouncement } from '../api/announcements';
import type { AnnouncementItem } from '../api/announcements';
import { formatDateTime } from '../utils/time';

interface Stats {
  totalStaff: number;
}

const EMPTY_NOTICE_TEXT = '暂无公告';

interface OverviewItemProps {
  label: string;
  value: string | number;
  danger?: boolean;
}

const OverviewItem: React.FC<OverviewItemProps> = ({ label, value, danger }) => {
  const isZero = value === 0 || value === '0';
  const valueClass = danger
    ? 'overview__value overview__value--danger'
    : isZero
      ? 'overview__value overview__value--zero'
      : 'overview__value';

  return (
    <div className="overview__item">
      <span className="overview__label">{label}</span>
      <span className={valueClass}>{value}</span>
    </div>
  );
};

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { isEnabled } = useFeatures();
  const [stats, setStats] = useState<Stats>({ totalStaff: 0 });
  const [statsLoading, setStatsLoading] = useState(true);
  const [latestAnnouncement, setLatestAnnouncement] = useState<AnnouncementItem | null>(null);
  const [profilePath, setProfilePath] = useState<string>('/profile');
  const [taskMine, setTaskMine] = useState<DesignTask[]>([]);
  const [taskMineTotal, setTaskMineTotal] = useState(0);
  const [taskOverview, setTaskOverview] = useState<TaskOverview | null>(null);
  const [taskHint, setTaskHint] = useState<string>('');
  const [taskLoading, setTaskLoading] = useState(false);

  useEffect(() => {
    if (!isEnabled('tasks') || !hasPermission(user, PERM_TASK_VIEW)) return;
    setTaskLoading(true);
    getTaskDashboard()
      .then((data) => {
        setTaskMine(data.mine.items || []);
        setTaskMineTotal(data.mine.total ?? (data.mine.items?.length || 0));
        setTaskOverview(data.overview);
        setTaskHint(data.estimate_hint || '');
      })
      .catch(() => {  })
      .finally(() => setTaskLoading(false));
  }, [user]);

  const announcementEnabled = isEnabled('announcement');

  useEffect(() => {
    getStaffList({ page: 1, page_size: 1 })
      .then((res) => setStats({ totalStaff: res.total }))
      .finally(() => setStatsLoading(false));

    checkProfilePath();
  }, []);

  useEffect(() => {
    if (!announcementEnabled) {
      setLatestAnnouncement(null);
      return;
    }
    loadLatestAnnouncement();

    const noticeInterval = setInterval(loadLatestAnnouncement, 30000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') loadLatestAnnouncement();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(noticeInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [announcementEnabled]);

  const loadLatestAnnouncement = async () => {
    try {
      setLatestAnnouncement(await getLatestAnnouncement());
    } catch {
      setLatestAnnouncement(null);
    }
  };

  const checkProfilePath = async () => {
    if (!user?.employee_id) return;
    if (user.has_staff_record !== undefined) {
      setProfilePath(user.has_staff_record ? `/staff/view/${user.employee_id}` : '/profile');
      return;
    }
    try {
      await getStaff(user.employee_id);
      setProfilePath(`/staff/view/${user.employee_id}`);
    } catch {
      setProfilePath('/profile');
    }
  };

  const tasksVisible = isEnabled('tasks') && hasPermission(user, PERM_TASK_VIEW);
  const signageVisible = isEnabled('signage') && hasPermission(user, PERM_SIGNAGE_INSPECTION);

  const quickLinks = [
    { path: '/staff', label: '人员介绍', icon: <TeamOutlined />, visible: true },
    { path: '/departments', label: '科室介绍', icon: <BankOutlined />, visible: true },
    { path: '/tasks', label: '协作需求', icon: <ScheduleOutlined />, visible: tasksVisible },
    {
      path: '/design-files',
      label: '文件管理',
      icon: <FolderOpenOutlined />,
      visible: isEnabled('file') && hasPermission(user, PERM_FILE_VIEW),
    },
    {
      path: '/signages',
      label: '标识查询',
      icon: <TagsOutlined />,
      visible: isEnabled('signage') && hasPermission(user, PERM_SIGNAGE_VIEW),
    },
    {
      path: '/announcements',
      label: '历史公告',
      icon: <NotificationOutlined />,
      visible: isEnabled('announcement'),
    },
  ].filter((item) => item.visible);

  const dayOf = (value?: string | null) => (value ? value.slice(0, 10) : '');

  return (
    <PageContainer>
      <PageHeader
        title="工作面板"
        extra={(
          <div className="section__actions">
            {signageVisible && (
              <Button icon={<MobileOutlined />} onClick={() => navigate('/signage-mobile')}>
                标识巡检
              </Button>
            )}
            <Button onClick={() => navigate(profilePath)}>我的资料</Button>
          </div>
        )}
      />

      { }
      <section className="panel">
        <div className="panel__body">
          <div className="overview">
            <div className="overview__group">
              <OverviewItem label="员工总数" value={statsLoading ? '—' : stats.totalStaff} />
            </div>
            {tasksVisible && (
              <div className="overview__group">
                <OverviewItem label="我的需求" value={taskMineTotal} />
                {taskOverview && (
                  <>
                    <OverviewItem label="未完成合计" value={taskOverview.open_total} />
                    <OverviewItem
                      label="已逾期"
                      value={taskOverview.overdue}
                      danger={taskOverview.overdue > 0}
                    />
                  </>
                )}
              </div>
            )}
            {tasksVisible && taskOverview && (
              <p className="overview__hint">
                排队中 {taskOverview.queued} · 进行中 {taskOverview.active} · 采购中 {taskOverview.purchasing}
                {' · '}
                <span className={taskOverview.critical > 0 ? 'queue__flag' : undefined}>
                  十分紧急 {taskOverview.critical}
                </span>
              </p>
            )}
          </div>
        </div>
      </section>

      { }
      <div className={tasksVisible ? 'dash-grid' : undefined}>
        {tasksVisible && (
          <section className="panel">
            <div className="panel__head panel__head--tall">
              <div className="panel__heading">
                <span className="panel__title panel__title--lg">我的需求</span>
                <span className="panel__meta">
                  {taskMineTotal} 条未完成
                  {taskOverview && taskOverview.overdue > 0 && ` · ${taskOverview.overdue} 条已逾期`}
                </span>
              </div>
              <div className="panel__actions">
                {taskOverview && (
                  <Button type="link" size="small" onClick={() => navigate('/tasks/report')}>月度汇总</Button>
                )}
              </div>
            </div>

            {taskLoading ? (
              <div className="panel__empty">加载中…</div>
            ) : taskMine.length === 0 ? (
              <div className="panel__empty">
                <span>暂无与我关联的需求</span>
                <span className="panel__empty-sub">
                  提交协作需求后，这里会显示排队位置与预计完成时间
                </span>
                <Button
                  type="primary"
                  style={{ marginTop: 16 }}
                  onClick={() => navigate('/tasks')}
                >
                  查看全部需求
                </Button>
              </div>
            ) : (
              <div className="queue">
                {taskMine.map((item) => {
                  const urgency = taskUrgency(item.urgency);
                  const urgencyClass = item.urgency === 'critical'
                    ? 'queue__flag'
                    : 'queue__flag--warn';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="queue__row"
                      title={`${item.oa_no} · ${item.title}`}
                      onClick={() => navigate(`/tasks/${item.id}`)}
                    >
                      <span className={`queue__seq${item.seq ? '' : ' queue__seq--plain'}`}>
                        {item.seq ? `#${String(item.seq).padStart(2, '0')}` : '—'}
                      </span>
                      <span className="queue__title">{item.title}</span>
                      <span className="queue__meta">
                        { }
                        {item.is_overdue && <span className="queue__flag">已逾期</span>}
                        {item.urgency && item.urgency !== 'normal' && (
                          <span className={urgencyClass}>{urgency.label}</span>
                        )}
                        <span>{item.status_label || taskStatusLabel(item.status)}</span>
                        {item.demand_date && <span>需求 {dayOf(item.demand_date)}</span>}
                        {item.estimated_finish_date && (
                          <span>
                            {item.estimated ? '预计' : '计划'} {dayOf(item.estimated_finish_date)}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            { }
            {taskHint && taskMine.length > 0 && (
              <div className="panel__foot">
                预计完成日期依据：{taskHint}；实际以采购与安装进度为准
              </div>
            )}
          </section>
        )}

        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">常用入口</span>
          </div>
          <div className="quick-list">
            {quickLinks.map((item) => (
              <Link key={item.path} to={item.path} className="quick-list__item">
                <span className="quick-list__icon">{item.icon}</span>
                <span>{item.label}</span>
                <span className="quick-list__arrow"><RightOutlined /></span>
              </Link>
            ))}
          </div>
        </section>
      </div>

      { }
      {announcementEnabled && (
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">公告</span>
            <div className="panel__actions">
              <Button type="link" size="small" onClick={() => navigate('/announcements')}>查看全部</Button>
            </div>
          </div>

          {latestAnnouncement ? (
            <div className="panel__body">
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-1)' }}>
                  {latestAnnouncement.title}
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  {formatDateTime(latestAnnouncement.published_at)}
                </span>
              </div>
              <RichTextContent
                html={latestAnnouncement.content || ''}
                className="section__prose"
                style={{ fontSize: 13, lineHeight: 1.75, color: 'var(--text-2)' }}
              />
            </div>
          ) : (
            <div className="panel__empty panel__empty--compact">
              <span>{EMPTY_NOTICE_TEXT}</span>
              <span className="panel__empty-sub">管理员发布公告后，这里会显示最新一条</span>
            </div>
          )}
        </section>
      )}
    </PageContainer>
  );
};

export default Dashboard;
