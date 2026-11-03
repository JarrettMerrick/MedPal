// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 工作台仪表盘页面，登录后的默认首页。
 * 负责：
 * 1. 统计卡片（员工总数、个人信息）
 * 2. 公告栏（展示最新一条系统公告；与菜单「历史公告」同源，受公告开关统一控制）
 * 3. 30 秒轮询公告更新 + 页面可见性刷新
 * 
 * 改造说明（v1.1.0）：
 * - [改进] 手写 grid + card → Row/Col 栅格 + Card + Statistic 组件
 * - [改进] 手写按钮 → Button 组件
 * - [改进] 手写公告栏 → Card + Alert 样式优化
 * - RichTextEditor / DOMPurify 保留不变
 * - 业务逻辑不变：统计数据加载、公告轮询、权限判断
 */

import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Row, Col, Card, Statistic, Button, Typography, Spin, theme, Flex, Tag } from 'antd';
import { TeamOutlined, UserOutlined, MobileOutlined } from '@ant-design/icons';
import { useAuth } from '../contexts/AuthContext';
import { getStaffList, getStaff } from '../api/staff';
// [修复 2026-09-09] 统一富文本渲染容器：公告展示与编辑器预览、制度详情口径一致
import RichTextContent from '../components/RichTextContent';
// [新增 2026-09-08] 工作台新增标识巡检快捷卡片（权限与巡检页路由守卫一致）
import { hasPermission, PERM_SIGNAGE_INSPECTION, PERM_TASK_VIEW } from '../utils/permissions';
// [新增 2026-09-30] 协作需求卡片：我的任务（排期/状态/紧急度/预计完成）+ 品牌部概览
import { getTaskDashboard } from '../api/tasks';
import { taskUrgency } from '../constants/taskFields';
import type { DesignTask, TaskOverview } from '../types/task';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
// [修复 2026-09-17] 功能开关：快捷卡片需与菜单同口径判断，
// 避免「功能开关」关闭标识模块后，工作台仍残留「标识巡检」入口
import { useFeatures } from '../contexts/FeaturesContext';
// [新增 2026-10-21] 公告栏绑定系统公告：展示最近一次发布的公告
import { getLatestAnnouncement } from '../api/announcements';
import type { AnnouncementItem } from '../api/announcements';
import { formatDateTime } from '../utils/time';

const { Text } = Typography;
const { useToken } = theme;

interface Stats {
  totalStaff: number;
}

/**
 * [调整 2026-09-10] 公告栏占位文案。
 * 原先在「未配置公告」或「读取失败」时显示一段欢迎语，容易被误认为是真实公告；
 * 现统一显示「暂无公告」，空即是空。
 */
const EMPTY_NOTICE_TEXT = '暂无公告';

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  // [修复 2026-09-17] 功能开关（单位级）：与左侧菜单同口径，开关关闭时隐藏对应快捷入口
  const { isEnabled } = useFeatures();
  const { token } = useToken();
  const [stats, setStats] = useState<Stats>({ totalStaff: 0 });
  const [statsLoading, setStatsLoading] = useState(true);
  // [调整 2026-10-21] 公告栏改为展示「最近一次系统公告」（不再使用「数据同步说明」配置）
  const [latestAnnouncement, setLatestAnnouncement] = useState<AnnouncementItem | null>(null);
  const [profilePath, setProfilePath] = useState<string>('/profile');
  // [新增 2026-09-30] 协作需求卡片数据（我的任务 + 品牌部概览）
  const [taskMine, setTaskMine] = useState<DesignTask[]>([]);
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
        setTaskOverview(data.overview);
        setTaskHint(data.estimate_hint || '');
      })
      .catch(() => { /* 卡片加载失败不打断工作台其余区块 */ })
      .finally(() => setTaskLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // [调整 2026-10-21] 公告开关（单位级）：关闭时公告栏一并隐藏，与菜单「历史公告」同口径。
  // 开关状态是异步拉取的，因此作为依赖：由默认「启用」变为「停用」时立即清空并停止轮询。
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    // 仅当后端未返回该字段（has_staff_record === undefined，旧后端）时，回退到原探测逻辑。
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

  /** 获取角色中文名称 */
  const getRoleName = (role: string) => {
    const roleMap: Record<string, string> = {
      admin_manager: '超级管理员',
      dept_manager: '科室管理员',
      employee: '员工',
    };
    return roleMap[role] || role;
  };

  return (
    <PageContainer>
      {/* 欢迎区 */}
      <PageHeader title="工作台" />

      {/*
        统计卡片（[改进 2026-09-10]）
        - 调整到公告栏**上方**，进入工作台先看到关键数据与快捷入口；
        - 三张卡片等高：Col 设为 flex 容器、Card 用 flex:1 撑满，
          使高度统一由最高的一张决定，不再出现参差不齐；
        - 数值字号统一为 fontSizeHeading3（原先"员工总数"用默认 24px，明显小于另两张）。
      */}
      <Row gutter={[token.marginMD, token.marginMD]} style={{ marginBottom: token.marginLG }}>
        {/* 员工总数 */}
        <Col xs={24} md={12} lg={8} style={{ display: 'flex' }}>
          <Card
            hoverable
            onClick={() => navigate('/staff')}
            style={{ cursor: 'pointer', flex: 1 }}
          >
            {statsLoading ? (
              <Flex justify="center" style={{ padding: token.paddingMD }}><Spin /></Flex>
            ) : (
              <Statistic
                title="员工总数"
                value={stats.totalStaff}
                prefix={<TeamOutlined />}
                valueStyle={{ color: token.colorPrimary, fontSize: token.fontSizeHeading3 }}
              />
            )}
          </Card>
        </Col>

        {/* 个人信息 */}
        <Col xs={24} md={12} lg={8} style={{ display: 'flex' }}>
          <Card
            hoverable
            onClick={() => navigate(profilePath)}
            style={{ cursor: 'pointer', flex: 1 }}
          >
            <Statistic
              title="个人信息"
              value={user?.name || '--'}
              prefix={<UserOutlined />}
              valueStyle={{ color: token.purple6, fontSize: token.fontSizeHeading3 }}
            />
            {user?.employee_id && (
              <Text type="secondary" style={{ fontSize: token.fontSizeSM, display: 'block', marginTop: token.marginXS }}>
                {user.employee_id} · {getRoleName(user.role)}
              </Text>
            )}
          </Card>
        </Col>

        {/*
          [新增 2026-09-08] 标识巡检快捷卡片：点击进入标识巡检页。
          [修复 2026-09-17] 显示条件与左侧菜单保持一致：
            ① 单位级「标识平面与标识设置」开关启用（原实现漏判 → 开关关闭后卡片仍显示）；
            ② 该账号拥有标识巡检权限。
        */}
        {isEnabled('signage') && hasPermission(user, PERM_SIGNAGE_INSPECTION) && (
          <Col xs={24} md={12} lg={8} style={{ display: 'flex' }}>
            <Card
              hoverable
              onClick={() => navigate('/signage-mobile')}
              style={{ cursor: 'pointer', flex: 1 }}
            >
              <Statistic
                title="标识巡检"
                value="快捷进入"
                prefix={<MobileOutlined />}
                valueStyle={{ color: token.colorPrimary, fontSize: token.fontSizeHeading3 }}
              />
              <Text type="secondary" style={{ fontSize: token.fontSizeSM, display: 'block', marginTop: token.marginXS }}>
                扫码/输入标识编号，提交巡检结果与现场照片
              </Text>
            </Card>
          </Col>
        )}
      </Row>

      {/*
        [新增 2026-09-30] 协作需求卡片：
        - 「我的任务」：按排期顺序展示前 5 条（排期位置 / 状态 / 紧急度 / 需求时间），
          点击进入任务详情；预计完成日期标注「系统估算」，实际以采购与安装进度为准；
        - 「任务概览」：仅品牌部（拥有任一任务管理权限）可见的计数卡片。
        与左侧菜单同口径：单位级开关启用 + 拥有 task.view 权限才渲染。
      */}
      {isEnabled('tasks') && hasPermission(user, PERM_TASK_VIEW) && (
        <Row gutter={[token.marginMD, token.marginMD]} style={{ marginBottom: token.marginLG }}>
          {/* [调整 2026-10-05] 卡片宽度重新分配：任务列表是主体，给足宽度（16/24）；
              概览只有 6 个计数，窄栏（8/24）内改为 2 列 × 3 行，避免数字被挤换行。 */}
          <Col xs={24} lg={taskOverview ? 16 : 24} style={{ display: 'flex' }}>
            <Card
              title="我的任务"
              style={{ flex: 1 }}
              loading={taskLoading}
              extra={<Button type="link" size="small" onClick={() => navigate('/tasks')}>全部任务</Button>}
            >
              {taskMine.length === 0 ? (
                <Text type="secondary">暂无与我关联的任务</Text>
              ) : (
                <Flex vertical gap={2}>
                  {taskMine.map((item) => (
                    /* [调整 2026-10-05] 每条任务压成**一行**：
                       左侧「排期标签 + 标题」，右侧「紧急度/逾期/需求时间/预计完成」。
                       - 去掉 OA 单号（需求：仅显示标题），单号改为标题悬停提示里可见；
                       - wrap={false} + 标题 flex:1 + minWidth:0 + ellipsis：
                         空间不足时先压缩标题（省略号），右侧信息永不换行、也不被压缩，
                         保证每行高度一致、视觉整齐。 */
                    <Flex
                      key={item.id}
                      justify="space-between"
                      align="center"
                      gap={8}
                      wrap={false}
                      style={{ cursor: 'pointer', minWidth: 0, padding: '3px 0' }}
                      onClick={() => navigate(`/tasks/${item.id}`)}
                    >
                      <Flex align="center" gap={6} style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden' }}>
                        <Tag
                          color={item.seq === 1 ? 'red' : item.seq && item.seq <= 3 ? 'orange' : 'default'}
                          style={{ flex: '0 0 auto', marginInlineEnd: 0 }}
                        >
                          {item.seq ? `第 ${item.seq} 位` : item.status_label}
                        </Tag>
                        <Text
                          strong
                          ellipsis={{ tooltip: `${item.oa_no} · ${item.title}` }}
                          style={{ minWidth: 0 }}
                        >
                          {item.title}
                        </Text>
                      </Flex>
                      <Flex align="center" gap={4} style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>
                        <Tag color={taskUrgency(item.urgency).color} style={{ marginInlineEnd: 0 }}>
                          {taskUrgency(item.urgency).label}
                        </Tag>
                        {item.is_overdue && <Tag color="red" style={{ marginInlineEnd: 0 }}>已逾期</Tag>}
                        {item.demand_date && (
                          <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                            需求 {item.demand_date.slice(0, 10)}
                          </Text>
                        )}
                        {item.estimated_finish_date && (
                          <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                            {item.estimated ? '预计' : '计划'} {item.estimated_finish_date.slice(0, 10)}
                            {item.estimated ? '（估算）' : ''}
                          </Text>
                        )}
                      </Flex>
                    </Flex>
                  ))}
                  {taskHint && (
                    <Text
                      type="secondary"
                      style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      ellipsis={{ tooltip: `预计完成日期依据：${taskHint}；实际以采购与安装进度为准` }}
                    >
                      预计完成日期依据：{taskHint}；实际以采购与安装进度为准
                    </Text>
                  )}
                </Flex>
              )}
            </Card>
          </Col>
          {taskOverview && (
            <Col xs={24} lg={8} style={{ display: 'flex' }}>
              <Card
                title="任务概览"
                style={{ flex: 1 }}
                extra={<Button type="link" size="small" onClick={() => navigate('/tasks/report')}>月度汇总</Button>}
              >
                <Row gutter={[8, 8]}>
                  <Col span={12}><Statistic title="排队中" value={taskOverview.queued} /></Col>
                  <Col span={12}><Statistic title="进行中" value={taskOverview.active} /></Col>
                  <Col span={12}><Statistic title="采购中" value={taskOverview.purchasing} /></Col>
                  <Col span={12}><Statistic title="十分紧急" value={taskOverview.critical} valueStyle={{ color: '#cf1322' }} /></Col>
                  <Col span={12}><Statistic title="已逾期" value={taskOverview.overdue} valueStyle={{ color: '#cf1322' }} /></Col>
                  <Col span={12}><Statistic title="未完成合计" value={taskOverview.open_total} /></Col>
                </Row>
              </Card>
            </Col>
          )}
        </Row>
      )}

      {/*
        公告栏（[改进 2026-09-10] 调整到统计卡片**下方**：
        进入工作台优先呈现关键数据与快捷入口，公告作为补充信息置后）

        [调整 2026-10-21] 与系统公告绑定：
        - 展示**最近一次**发布的系统公告（标题 / 发布时间 / 正文），不再使用「数据同步说明」配置；
        - 受公告开关统一控制：关闭时公告栏与菜单「历史公告」一并隐藏；
        - 「查看全部」跳转到历史公告页（未读同样加粗）。
      */}
      {announcementEnabled && (
      <Card style={{ marginBottom: token.marginLG }}>
        {/* 公告栏内容块 */}
        <div
          style={{
            marginTop: token.marginMD,
            padding: `${token.paddingMD}px ${token.paddingLG}px`,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <Text strong style={{ fontSize: token.fontSizeLG }}>公告栏</Text>
            <Button
              type="link"
              size="small"
              onClick={() => navigate('/announcements')}
            >
              查看全部
            </Button>
          </div>
          {latestAnnouncement ? (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                <Text strong>{latestAnnouncement.title}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {formatDateTime(latestAnnouncement.published_at)}
                </Text>
              </div>
              <RichTextContent
                html={latestAnnouncement.content || ''}
                style={{ fontSize: token.fontSizeSM, lineHeight: 1.6, color: token.colorText, marginTop: 4 }}
              />
            </>
          ) : (
            <RichTextContent
              html={EMPTY_NOTICE_TEXT}
              style={{ fontSize: token.fontSizeSM, lineHeight: 1.6, color: token.colorTextSecondary, marginTop: 4 }}
            />
          )}
        </div>
      </Card>
      )}
    </PageContainer>
  );
};

export default Dashboard;
