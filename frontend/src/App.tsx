// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Spin } from 'antd';
import { AuthProvider } from './contexts/AuthContext';
import { BrandingProvider } from './contexts/BrandingContext';
// [新增 2026-09-14] 功能开关 Provider（单位级功能启停，供菜单与入口显隐）
import { FeaturesProvider } from './contexts/FeaturesContext';
// [新增 2026-09-15] 待审核数量 Provider：左侧「信息审核」菜单角标 + 页内 Tab 角标共用
import { ReviewBadgeProvider } from './contexts/ReviewBadgeContext';
// [新增 2026-09-15] 站内信未读数 Provider：左侧「站内信」菜单红点 + 顶栏铃铛 + 站内信页共用
import { MessageUnreadProvider } from './contexts/MessageUnreadContext';
// [新增 2026-10-20] 标识维修待处理数量 Provider：左侧「标识维修」菜单红点唯一数据源
import { SignageRepairBadgeProvider } from './contexts/SignageRepairBadgeContext';
import ProtectedRoute from './components/ProtectedRoute';
import RoleGuard from './components/RoleGuard';
// [新增 2026-11-03] 渲染期异常边界：页面崩溃时不再整页白屏（RCT-09）
import ErrorBoundary from './components/ErrorBoundary';
import PageTransition from './components/PageTransition';
import { StaffProfileProvider } from './contexts/StaffProfileContext';
// [新增 2026-11-04] 全局上传进度弹窗：所有附件上传的统一进度展示入口
import { UploadProgressProvider } from './contexts/UploadProgressContext';
// [新增 2026-09-17] 功能开关路由守卫：单位级开关关闭后拦截页面直达（与左侧菜单同口径）
import FeatureRouteGuard from './components/FeatureRouteGuard';
import {
  PERM_USER_VIEW,
  PERM_DATA_EXPORT,
  PERM_STAFF_VIEW_RESIGNED,
  PERM_ROLE_VIEW,
  PERM_SYSTEM_CONFIG,
  PERM_USER_APPROVE,
  // [新增 2026-09-11] 人员信息变更审核（信息审核 → 信息变更审核 Tab）
  PERM_STAFF_APPROVE,
  // [新增 2026-09-11] 站内信
  PERM_MESSAGE_VIEW,
  PERM_STAFF_CREATE,
  PERM_STAFF_EDIT,
  PERM_DEPT_CREATE,
  PERM_DEPT_EDIT,
  PERM_REGULATION_CREATE,
  PERM_REGULATION_EDIT,
  // [新增 2026-11-05] 制度审核：能够查看制度的账号都可能是制度来源人
  PERM_REGULATION_VIEW,
  // [新增 2026-09-18] 标识总览独立权限
  // [调整 2026-11-05] 默认仅品牌部员工与超级管理员
  PERM_SIGNAGE_OVERVIEW,
  PERM_SIGNAGE_CREATE,
  PERM_SIGNAGE_EDIT,
  // [修复 2026-09-07] 标识细粒度权限：子页面路由守卫按「标识平面/标识设置」细分
  PERM_SIGNAGE_MARKER,
  // [调整 2026-09-17] 移除 PERM_SIGNAGE_ALERT：「标识预警」页已下线
  PERM_SIGNAGE_INSPECTION,
  // [新增 2026-09-09] 维修记录（查看全部标识维修记录并导出）
  PERM_SIGNAGE_REPAIR,
  // [新增 2026-09-17] 文件库（设计文件集中管理）
  PERM_FILE_VIEW,
  // [新增 2026-10-21] 宣传物料（默认全员可查看与下载）
  PERM_PROMO_VIEW,
  PERM_SIGNAGE_FLOORPLAN,
  PERM_SIGNAGE_CAMPUS,
  PERM_SIGNAGE_CATEGORY,
  PERM_SIGNAGE_SUPPLIER,
  // [新增 2026-09-15] 通知设置访问权限（角色管理中位于「系统设置」分类）
  PERM_FEATURE_NOTIFICATION,
  // [新增 2026-10-16] 自动运维访问权限（沿用「数据备份」权限点）
  PERM_SYSTEM_BACKUP,
  // [新增 2026-09-30] 协作需求排期（查看默认全员；录入/编辑需对应权限）
  PERM_TASK_VIEW,
  // [新增 2026-11-05] 查看全部任务（月度汇总等「看全部」的能力按此门禁）
  PERM_TASK_VIEW_ALL,
  PERM_TASK_CREATE,
  PERM_TASK_EDIT,
} from './utils/permissions';
// [优化 2026-10-17] 以下三个是首屏必需模块，保持静态引入：
//   - Layout：已登录页面的公共壳层（侧边菜单/顶栏），任何业务页都依赖它，懒加载只会多一跳；
//   - Login / Register：未登录时的落地页，必须与入口同时就绪，否则首屏还要等一次网络往返。
import Layout from './components/Layout';
import Login from './pages/login/Login';
import Register from './pages/register/Register';

/**
 * [优化 2026-10-17] 路由级代码分割（Route-level code splitting）。
 *
 * 改造前：全部页面静态 import，入口 chunk 达 975 KB（gzip 292 KB），且富文本编辑器
 * （wangeditor 790 KB）与图表库（recharts 381 KB）被判为首屏静态依赖，由 Vite 注入
 * modulepreload —— 用户哪怕只是打开登录页，也要下载 1.1 MB（gzip）JS 中的绝大部分。
 *
 * 改造后：业务页面各自成 chunk，按访问路由按需加载；editor / charts 随之降级为
 * 异步依赖，只有进入「制度牌编辑」「标识总览」等页面时才会下载。
 * 首次进入某页面多一次网络往返，换取登录页与工作台的显著提速。
 */
const Dashboard = lazy(() => import('./pages/Dashboard'));
// [新增 2026-09-30] 协作需求排期（列表 / 详情 / 录入 / 月度汇总）
const TaskList = lazy(() => import('./pages/tasks/TaskList'));
const TaskDetail = lazy(() => import('./pages/tasks/TaskDetail'));
const TaskForm = lazy(() => import('./pages/tasks/TaskForm'));
const TaskReport = lazy(() => import('./pages/tasks/TaskReport'));
const DepartmentList = lazy(() => import('./pages/departments/DepartmentList'));
const DepartmentForm = lazy(() => import('./pages/departments/DepartmentForm'));
const DepartmentDetail = lazy(() => import('./pages/departments/DepartmentDetail'));
const UserManage = lazy(() => import('./pages/users/UserManage'));
const DataManage = lazy(() => import('./pages/data/DataManage'));
const StaffRestArea = lazy(() => import('./pages/staff/StaffRestArea'));
// [新增 2026-09-11] 站内信（统一消息中心）
const Messages = lazy(() => import('./pages/messages/Messages'));
// [新增 2026-10-20] 系统公告（历史查阅 + 超管维护）
const AnnouncementList = lazy(() => import('./pages/announcements/AnnouncementList'));
const StaffList = lazy(() => import('./pages/staff/StaffList'));
const StaffForm = lazy(() => import('./pages/staff/StaffForm'));
const StaffDetail = lazy(() => import('./pages/staff/StaffDetail'));
const Profile = lazy(() => import('./pages/Profile'));
const RegulationList = lazy(() => import('./pages/regulations/RegulationList'));
const RegulationForm = lazy(() => import('./pages/regulations/RegulationForm'));
const RegulationDetail = lazy(() => import('./pages/regulations/RegulationDetail'));
const RoleList = lazy(() => import('./pages/roles/RoleList'));
const SystemSettings = lazy(() => import('./pages/settings/SystemSettings'));
// [新增 2026-09-14] 功能开关（单位级功能启停配置）
const FeatureSettings = lazy(() => import('./pages/settings/FeatureSettings'));
// [新增 2026-09-15] 通知设置（按业务事件配置系统站内信的开关 / 文案 / 收件人）
const NotificationSettings = lazy(() => import('./pages/settings/NotificationSettings'));
// [新增 2026-10-16] 自动运维（定时运维任务清单 + 手动执行）
const AutoOpsSettings = lazy(() => import('./pages/settings/AutoOpsSettings'));
// [新增 2026-09-10] 账号设置、自助注册、信息审核
const AccountSettings = lazy(() => import('./pages/account-settings/AccountSettings'));
const RegistrationReview = lazy(() => import('./pages/registration-review/RegistrationReview'));
const SignageList = lazy(() => import('./pages/signages/SignageList'));
const SignageForm = lazy(() => import('./pages/signages/SignageForm'));
const SignageDetail = lazy(() => import('./pages/signages/SignageDetail'));
// [修复 2026-09-05] 标识标记页面（重构自原平面图编辑）
const MarkerEditor = lazy(() => import('./pages/signages/MarkerEditor'));
// [修复 2026-09-05] 平面设置页面
const PlanSettings = lazy(() => import('./pages/signages/PlanSettings'));
const SignageHistoryPage = lazy(() => import('./pages/signages/SignageHistoryPage'));
const SignageMobile = lazy(() => import('./pages/signages/SignageMobile'));
// [删除 2026-09-17] 「标识预警」页已下线：状态异常标识与维修统一在「标识维修」页处理
// [新增 2026-09-09] 标识总览页（点击「标识平面」进入）与维修记录页
const SignageOverview = lazy(() => import('./pages/signages/SignageOverview'));
const RepairRecords = lazy(() => import('./pages/signages/RepairRecords'));
// [新增 2026-09-17] 文件管理（设计文件集中管理：检索 / 分类 / 标签 / 版本 / 标准设计文件）
const DesignFileManager = lazy(() => import('./pages/files/DesignFileManager'));
// [新增 2026-10-21] 宣传物料（品牌协作 → 宣传物料：视频/折页/手册/Logo/PPT/照片）
const PromoMaterialList = lazy(() => import('./pages/materials/PromoMaterialList'));
const SignageExport = lazy(() => import('./pages/signages/SignageExport'));
const CampusManagement = lazy(() => import('./pages/campus/CampusManagement'));
// [修复 2026-09-04] 导入标识分类设置和供应商设置页面
const SignageCategorySettings = lazy(() => import('./pages/signages/SignageCategorySettings'));
const SupplierSettings = lazy(() => import('./pages/signages/SupplierSettings'));
// [新增 2026-11-30] 404 页面：未知路径不再静默重定向工作台
const NotFound = lazy(() => import('./pages/NotFound'));

/**
 * [优化 2026-10-17] 页面 chunk 加载占位。
 * 放在 Layout 内部作为 Suspense fallback，使切换路由时侧边栏/顶栏保持可交互，
 * 只有内容区出现 loading，不会整页白屏。
 */
const RouteLoading: React.FC = () => (
  <div className="flex items-center justify-center" style={{ minHeight: '60vh' }}>
    <Spin size="large" />
  </div>
);

const App: React.FC = () => {
  return (
    <BrowserRouter>
      {/* [新增 2026-09-10] 品牌 Provider 覆盖登录页（未认证）与所有已登录页面 */}
      <BrandingProvider>
        <AuthProvider>
          {/* [新增 2026-09-14] 功能开关 Provider：供给所有已登录页面的菜单与入口显隐判断 */}
          <FeaturesProvider>
          {/* [新增 2026-09-15] 待审核数量 Provider：信息审核菜单角标 + 页内 Tab 角标共用同一数据源 */}
          <ReviewBadgeProvider>
          {/* [新增 2026-09-15] 站内信未读数 Provider：菜单红点 / 顶栏铃铛 / 站内信页共用同一数据源 */}
          <MessageUnreadProvider>
          {/* [新增 2026-10-20] 标识维修待处理数量：菜单红点，维修操作后可通过 refresh 立即刷新 */}
          <SignageRepairBadgeProvider>
          {/* [新增 2026-11-04] 上传进度弹窗：包裹全部路由，任何页面的附件上传共用同一个进度弹窗 */}
          <UploadProgressProvider>
          {/* [新增 2026-12-11] 人员简介弹窗：全站姓名可点击查看，单例挂在最外层 */}
          <StaffProfileProvider>
          {/* [新增 2026-11-03] 整站兜底：登录页 / 布局本身崩溃时给出可操作页面而非白屏 */}
          <ErrorBoundary title="系统出错了">
          <Routes>
          <Route path="/login" element={<Login />} />
          {/* [新增 2026-09-10] 登录页自助注册（公开路由，是否开放由账号设置开关决定） */}
          <Route path="/register" element={<Register />} />
          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <Layout>
                  {/* [新增 2026-09-17] 功能开关路由守卫：被关闭的模块（标识平面/标识设置、制度牌、站内信）
                      不可通过直接输入 URL 进入，与左侧菜单隐藏保持同一口径 */}
                  <FeatureRouteGuard>
                  {/* [优化 2026-10-17] Suspense 边界放在 Layout 内部：
                      懒加载页面下载期间侧边栏与顶栏保持渲染，仅内容区显示 loading。
                      若放到 Layout 外层，整页（含菜单）都会被 fallback 替换，体感更差。 */}
                  <Suspense fallback={<RouteLoading />}>
                  {/* [新增 2026-11-03] 内容区兜底：单个页面崩溃时保留侧边栏与顶栏，
                      用户可切换到其它页面继续工作，而不是整站白屏（RCT-09） */}
                  <ErrorBoundary>
                  <PageTransition>
                  <Routes>
                    {/* [修复 2026-12-10] 根路径 "/" 显式重定向到工作台：
                        此前没有 "/" 路由，已登录（含刷新令牌自动恢复会话）时打开站点根
                        地址会直接命中下方通配 "*" 的 404 页。未登录时仍由
                        ProtectedRoute 先行拦截并跳转 /login。 */}
                    <Route path="/" element={<Navigate to="/dashboard" replace />} />
                    <Route path="/dashboard" element={<Dashboard />} />
                    {/* [新增 2026-09-11] 站内信（系统通知 + 群发/私发统一收件箱） */}
                    <Route
                      path="/messages"
                      element={
                        <RoleGuard permissions={[PERM_MESSAGE_VIEW]}>
                          <Messages />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-10-20] 历史公告：所有登录用户可查看；超管维护入口在页内按角色显示。
                        [调整 2026-10-21] 由 FeatureRouteGuard 按公告开关统一拦截（关闭时重定向工作台） */}
                    <Route path="/announcements" element={<AnnouncementList />} />
                    <Route path="/profile" element={<Profile />} />
                    <Route path="/staff" element={<StaffList />} />
                    {/* [修复] 写操作路由补充 RoleGuard：原先仅登录即可访问，靠页面内按钮隐藏，
                        无权限用户可构造请求直达写页面；allowSelf 保留「本人编辑自己」场景 */}
                    <Route
                      path="/staff/new"
                      element={
                        <RoleGuard permissions={[PERM_STAFF_CREATE]}>
                          <StaffForm />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/staff/edit/:id"
                      element={
                        <RoleGuard permissions={[PERM_STAFF_EDIT]} allowSelf>
                          <StaffForm />
                        </RoleGuard>
                      }
                    />
                    <Route path="/staff/:id" element={<StaffDetail />} />
                    <Route path="/staff/view/:id" element={<StaffDetail />} />
                    <Route path="/departments" element={<DepartmentList />} />
                    <Route
                      path="/departments/new"
                      element={
                        <RoleGuard permissions={[PERM_DEPT_CREATE]}>
                          <DepartmentForm />
                        </RoleGuard>
                      }
                    />
                    <Route path="/departments/view/:id" element={<DepartmentDetail />} />
                    <Route
                      path="/departments/edit/:id"
                      element={
                        <RoleGuard permissions={[PERM_DEPT_EDIT]}>
                          <DepartmentForm />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/users"
                      element={
                        <RoleGuard permissions={[PERM_USER_VIEW]}>
                          <UserManage />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/data"
                      element={
                        <RoleGuard permissions={[PERM_DATA_EXPORT]}>
                          <DataManage />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/staff-rest-area"
                      element={
                        <RoleGuard permissions={[PERM_STAFF_VIEW_RESIGNED]}>
                          <StaffRestArea />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/roles"
                      element={
                        <RoleGuard permissions={[PERM_ROLE_VIEW]}>
                          <RoleList />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-09-10] 单位设置（单位 Logo / 单位名称 / 系统名称） */}
                    <Route
                      path="/system-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <SystemSettings />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-09-14] 功能开关（单位级功能启停；与角色管理中的 feature.* 权限两层控制） */}
                    <Route
                      path="/feature-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <FeatureSettings />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-09-15] 通知设置（按业务事件配置开关 / 文案 / 收件人） */}
                    {/* [调整 2026-09-15] 门禁由 system.config 改为独立权限点 feature.notification，
                        与角色管理「系统设置」分类下的「通知设置」权限项一一对应 */}
                    <Route
                      path="/notification-settings"
                      element={
                        <RoleGuard permissions={[PERM_FEATURE_NOTIFICATION]}>
                          <NotificationSettings />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-10-16] 自动运维（系统设置）：定时运维任务清单 + 手动补跑 +
                        运行健康概览。门禁沿用 system.backup（与「数据管理」的备份操作同一权限点，
                        默认仅超管），不新增权限点以免管理员多维护一个开关 */}
                    <Route
                      path="/auto-ops"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_BACKUP]}>
                          <AutoOpsSettings />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-09-10] 账号设置（默认密码规则 / 登录页注册开关） */}
                    <Route
                      path="/account-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <AccountSettings />
                        </RoleGuard>
                      }
                    />
                    {/* [调整 2026-09-11] 信息审核：账号注册审核（user.approve）+
                        信息变更审核（staff.approve），具备任一权限即可进入（页内按权限显示 Tab）
                        [调整 2026-11-05] 新增制度审核：制度来源人可能没有其它审核权限，
                        因此「能查看制度」（regulation.view）也可进入（页内仍按身份过滤数据） */}
                    <Route
                      path="/registration-review"
                      element={
                        <RoleGuard permissions={[PERM_USER_APPROVE, PERM_STAFF_APPROVE, PERM_REGULATION_VIEW]}>
                          <RegistrationReview />
                        </RoleGuard>
                      }
                    />
                    <Route path="/regulations" element={<RegulationList />} />
                    {/* [修复] 制度写操作路由补充 RoleGuard */}
                    <Route
                      path="/regulations/new"
                      element={
                        <RoleGuard permissions={[PERM_REGULATION_CREATE]}>
                          <RegulationForm />
                        </RoleGuard>
                      }
                    />
                    <Route path="/regulations/view/:id" element={<RegulationDetail />} />
                    <Route
                      path="/regulations/edit/:id"
                      element={
                        <RoleGuard permissions={[PERM_REGULATION_EDIT]}>
                          <RegulationForm />
                        </RoleGuard>
                      }
                    />
                    {/* [新增 2026-09-03] 标识管理路由 */}
                    <Route path="/signages" element={<SignageList />} />
                    {/* [新增 2026-09-09] 标识总览与维修记录（signage.repair） */}
                    {/* [调整 2026-09-18] 总览门禁由 signage.view 改为独立的 signage.overview：
                        默认仅科室管理员与超级管理员拥有，普通员工访问会被守卫弹回工作台 */}
                    <Route path="/signage-overview" element={<RoleGuard permissions={[PERM_SIGNAGE_OVERVIEW]}><SignageOverview /></RoleGuard>} />
                    <Route path="/signage-repairs" element={<RoleGuard permissions={[PERM_SIGNAGE_REPAIR]}><RepairRecords /></RoleGuard>} />
                    <Route path="/signages/new" element={<RoleGuard permissions={[PERM_SIGNAGE_CREATE]}><SignageForm /></RoleGuard>} />
                    <Route path="/signages/:id" element={<SignageDetail />} />
                    <Route path="/signages/view/:id" element={<SignageDetail />} />
                    <Route path="/signages/edit/:id" element={<RoleGuard permissions={[PERM_SIGNAGE_EDIT]}><SignageForm /></RoleGuard>} />
                    {/* [新增 2026-09-09] 版本更新入口：复用标识表单，保存后修改会写入历史版本（record_history=true） */}
                    <Route path="/signages/version-update/:id" element={<RoleGuard permissions={[PERM_SIGNAGE_EDIT]}><SignageForm recordHistory /></RoleGuard>} />
                    <Route path="/signages/:id/history" element={<SignageHistoryPage />} />
                    {/* [修复 2026-09-07] 标识子页面路由守卫按细粒度权限拆分（标识平面/标识设置） */}
                    <Route path="/signage-floorplan" element={<RoleGuard permissions={[PERM_SIGNAGE_MARKER]}><MarkerEditor /></RoleGuard>} />
                    <Route path="/signage-mobile" element={<RoleGuard permissions={[PERM_SIGNAGE_INSPECTION]}><SignageMobile /></RoleGuard>} />
                    {/* [删除 2026-09-17] /signage-alerts 路由已下线（预警页移除，能力并入「标识维修」） */}
                    <Route path="/signage-export" element={<SignageExport />} />
                    {/* [新增 2026-09-17] 文件管理（文件库）：需 file.view 权限 */}
                    <Route path="/design-files" element={<RoleGuard permissions={[PERM_FILE_VIEW]}><DesignFileManager /></RoleGuard>} />
                    {/* [新增 2026-10-21] 宣传物料：需 promo.view（默认全员）；
                        单位级开关由 FeatureRouteGuard 按 /materials 前缀统一拦截 */}
                    <Route path="/materials" element={<RoleGuard permissions={[PERM_PROMO_VIEW]}><PromoMaterialList /></RoleGuard>} />
                    {/* [修复 2026-09-03] 院区管理路由 */}
                    <Route path="/campus-management" element={<RoleGuard permissions={[PERM_SIGNAGE_CAMPUS]}><CampusManagement /></RoleGuard>} />
                    {/* [修复 2026-09-05] 平面设置路由（迁入标识设置菜单） */}
                    <Route path="/signage-plan-settings" element={<RoleGuard permissions={[PERM_SIGNAGE_FLOORPLAN]}><PlanSettings /></RoleGuard>} />
                    {/* [修复 2026-09-04] 标识分类设置路由 */}
                    <Route path="/signage-categories" element={<RoleGuard permissions={[PERM_SIGNAGE_CATEGORY]}><SignageCategorySettings /></RoleGuard>} />
                    {/* [修复 2026-09-04] 供应商设置路由 */}
                    <Route path="/suppliers" element={<RoleGuard permissions={[PERM_SIGNAGE_SUPPLIER]}><SupplierSettings /></RoleGuard>} />
                    {/* [新增 2026-09-30] 协作需求排期（受功能开关 + task.* 权限双重门禁）：
                        - 查看：task.view（默认全员，普通员工仅可见与本人关联的任务）
                        - 录入/编辑：task.create / task.edit
                        - 月度汇总页仅品牌部可访问（后端亦校验） */}
                    <Route
                      path="/tasks"
                      element={
                        <RoleGuard permissions={[PERM_TASK_VIEW]}>
                          <TaskList />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/tasks/new"
                      element={
                        <RoleGuard permissions={[PERM_TASK_CREATE]}>
                          <TaskForm />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/tasks/edit/:id"
                      element={
                        <RoleGuard permissions={[PERM_TASK_EDIT]}>
                          <TaskForm />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/tasks/report"
                      element={
                        // [调整 2026-11-05] 月度汇总展示全院数据，仅「查看全部任务」权限可进
                        <RoleGuard permissions={[PERM_TASK_VIEW_ALL]}>
                          <TaskReport />
                        </RoleGuard>
                      }
                    />
                    <Route
                      path="/tasks/:id"
                      element={
                        <RoleGuard permissions={[PERM_TASK_VIEW]}>
                          <TaskDetail />
                        </RoleGuard>
                      }
                    />
                    {/* [调整 2026-11-30] 未知路径改为显式 404 提示。
                        原实现静默重定向 /dashboard，用户手输错地址看不到任何反馈，
                        也无法区分"路径写错"与"页面被功能开关关闭"。 */}
                    <Route path="*" element={<NotFound />} />
                  </Routes>
                  </PageTransition>
                  </ErrorBoundary>
                  </Suspense>
                  </FeatureRouteGuard>
                </Layout>
              </ProtectedRoute>
            }
          />
          </Routes>
          </ErrorBoundary>
          </StaffProfileProvider>
          </UploadProgressProvider>
          </SignageRepairBadgeProvider>
          </MessageUnreadProvider>
          </ReviewBadgeProvider>
          </FeaturesProvider>
        </AuthProvider>
      </BrandingProvider>
    </BrowserRouter>
  );
};

export default App;
