// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 工作台仪表盘页面，登录后的默认首页。
 * 负责：
 * 1. 关键指标条（员工总数 / 我的需求 / 需求各状态计数）
 * 2. 我的需求队列（排期位置、状态、紧急度、日期）
 * 3. 公告栏（展示最新一条系统公告；与菜单「历史公告」同源，受公告开关统一控制）
 * 4. 30 秒轮询公告更新 + 页面可见性刷新
 *
 * [改造 2026-12-11] 版面重构（业务逻辑与数据请求完全未变）：
 * - 三张等宽统计卡片 → 一行「指标条」（.metric-strip）：数字直接排开，
 *   不再有卡片边框与图标，一屏能同时看到"有多少人、我有几件事、积压几何"；
 * - 「个人信息」卡片 → 页面头部「我的资料」按钮（身份信息在顶栏用户菜单里已有）；
 * - 「标识巡检」卡片 → 页面头部快捷按钮（它是一次动作，不是一个指标）；
 * - 「需求概览」六格统计 → 并入指标条；「我的需求」因此获得整行宽度，一行一条更易扫读；
 * - 公告栏由"卡片套边框"改为页面级区块（.section），标题、时间、正文三级；
 * - 状态标签由彩底 Tag 改为文字 + 圆点，只有逾期/十分紧急才上色：
 *   颜色必须说明问题，而不是给每一行都配一个色块。
 */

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

/**
 * [调整 2026-09-10] 公告栏占位文案。
 * 原先在「未配置公告」或「读取失败」时显示一段欢迎语，容易被误认为是真实公告；
 * 现统一显示「暂无公告」，空即是空。
 */
const EMPTY_NOTICE_TEXT = '暂无公告';

/** 概览中的主数字：标签在上、数值在下。
 *  0 值一律弱化为次级文字色 —— 一屏里只有"真的有数"的指标才配得上黑色大字 */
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
  // [修复 2026-09-17] 功能开关（单位级）：与左侧菜单同口径，开关关闭时隐藏对应区块
  const { isEnabled } = useFeatures();
  const [stats, setStats] = useState<Stats>({ totalStaff: 0 });
  const [statsLoading, setStatsLoading] = useState(true);
  const [latestAnnouncement, setLatestAnnouncement] = useState<AnnouncementItem | null>(null);
  const [profilePath, setProfilePath] = useState<string>('/profile');
  const [taskMine, setTaskMine] = useState<DesignTask[]>([]);
  // [新增 2026-12-11] 我的需求总数：列表只取前若干条，指标条必须用后端给的总数，
  // 否则会把"我有关联 8 件"显示成"5 件"
  const [taskMineTotal, setTaskMineTotal] = useState(0);
  const [taskOverview, setTaskOverview] = useState<TaskOverview | null>(null);
  const [taskHint, setTaskHint] = useState<string>('');
  const [taskLoading, setTaskLoading] = useState(false);

  useEffect(() => {
    // 功能开关关闭或无权查看时不请求（与左侧菜单同口径）
    if (!isEnabled('tasks') || !hasPermission(user, PERM_TASK_VIEW)) return;
    setTaskLoading(true);
    getTaskDashboard()
      .then((data) => {
        setTaskMine(data.mine.items || []);
        setTaskMineTotal(data.mine.total ?? (data.mine.items?.length || 0));
        setTaskOverview(data.overview);
        setTaskHint(data.estimate_hint || '');
      })
      .catch(() => { /* 卡片加载失败不打断工作台其余区块 */ })
      .finally(() => setTaskLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // [调整 2026-10-21] 公告开关（单位级）：关闭时公告栏一并隐藏，与菜单「历史公告」同口径。
  const announcementEnabled = isEnabled('announcement');

  useEffect(() => {
    // 加载统计数据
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

    // 30 秒轮询公告（保持原节奏：管理员发布/修改后无需刷新页面即可看到）
    const noticeInterval = setInterval(loadLatestAnnouncement, 30000);

    // 页面可见性变化时刷新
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
      // 读取失败视为「暂无公告」，不打断工作台其余区块
      setLatestAnnouncement(null);
    }
  };

  const checkProfilePath = async () => {
    if (!user?.employee_id) return;
    // [改进] 优先使用后端返回的 has_staff_record 判断是否有员工记录，避免对无员工记录的
    // 账号（如纯管理员 admin）发起 getStaff 探测请求造成无害 404 噪音。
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

  /**
   * [新增 2026-12-11] 常用入口：右栏的快捷启动区。
   * 门禁与左侧菜单严格同口径（同样的 feature 开关 + 权限点），
   * 没有权限的入口不渲染，绝不产生点了之后 403 的死链。
   */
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

  /** 日期只显示到日，避免一行里出现两次时分秒 */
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

      {/* 概览：四个主数字 + 一行次要统计（不再通栏铺满 8 个 0） */}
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

      {/* 两栏：左「我的需求」主体，右「常用入口」；公告独立放在整页最下方 */}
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
                        {/* 只有逾期与紧急才用颜色；普通与常态是中性文字 */}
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

            {/* 估算口径只在"确有需求"时才有意义，无需求时不占行 */}
            {taskHint && taskMine.length > 0 && (
              <div className="panel__foot">
                预计完成日期依据：{taskHint}；实际以采购与安装进度为准
              </div>
            )}
          </section>
        )}

        {/* 常用入口：右栏快捷启动，门禁与左侧菜单同口径 */}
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

      {/* 公告：整页最下方，全宽 */}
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
