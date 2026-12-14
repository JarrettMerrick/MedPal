
import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Spin } from 'antd';
import { AuthProvider } from './contexts/AuthContext';
import { BrandingProvider } from './contexts/BrandingContext';
import { FeaturesProvider } from './contexts/FeaturesContext';
import { ReviewBadgeProvider } from './contexts/ReviewBadgeContext';
import { MessageUnreadProvider } from './contexts/MessageUnreadContext';
import { SignageRepairBadgeProvider } from './contexts/SignageRepairBadgeContext';
import ProtectedRoute from './components/ProtectedRoute';
import RoleGuard from './components/RoleGuard';
import ErrorBoundary from './components/ErrorBoundary';
import PageTransition from './components/PageTransition';
import { StaffProfileProvider } from './contexts/StaffProfileContext';
import { UploadProgressProvider } from './contexts/UploadProgressContext';
import FeatureRouteGuard from './components/FeatureRouteGuard';
import {
  PERM_USER_VIEW,
  PERM_DATA_EXPORT,
  PERM_STAFF_VIEW_RESIGNED,
  PERM_ROLE_VIEW,
  PERM_SYSTEM_CONFIG,
  PERM_USER_APPROVE,
  PERM_STAFF_APPROVE,
  PERM_MESSAGE_VIEW,
  PERM_STAFF_CREATE,
  PERM_STAFF_EDIT,
  PERM_DEPT_CREATE,
  PERM_DEPT_EDIT,
  PERM_REGULATION_CREATE,
  PERM_REGULATION_EDIT,
  PERM_REGULATION_VIEW,
  PERM_SIGNAGE_OVERVIEW,
  PERM_SIGNAGE_CREATE,
  PERM_SIGNAGE_EDIT,
  PERM_SIGNAGE_MARKER,
  PERM_SIGNAGE_INSPECTION,
  PERM_SIGNAGE_REPAIR,
  PERM_FILE_VIEW,
  PERM_PROMO_VIEW,
  PERM_SIGNAGE_FLOORPLAN,
  PERM_SIGNAGE_CAMPUS,
  PERM_SIGNAGE_CATEGORY,
  PERM_SIGNAGE_SUPPLIER,
  PERM_FEATURE_NOTIFICATION,
  PERM_SYSTEM_BACKUP,
  PERM_TASK_VIEW,
  PERM_TASK_VIEW_ALL,
  PERM_TASK_CREATE,
  PERM_TASK_EDIT,
} from './utils/permissions';
import Layout from './components/Layout';
import Login from './pages/login/Login';
import Register from './pages/register/Register';

const Dashboard = lazy(() => import('./pages/Dashboard'));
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
const Messages = lazy(() => import('./pages/messages/Messages'));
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
const FeatureSettings = lazy(() => import('./pages/settings/FeatureSettings'));
const NotificationSettings = lazy(() => import('./pages/settings/NotificationSettings'));
const AutoOpsSettings = lazy(() => import('./pages/settings/AutoOpsSettings'));
const AccountSettings = lazy(() => import('./pages/account-settings/AccountSettings'));
const RegistrationReview = lazy(() => import('./pages/registration-review/RegistrationReview'));
const SignageList = lazy(() => import('./pages/signages/SignageList'));
const SignageForm = lazy(() => import('./pages/signages/SignageForm'));
const SignageDetail = lazy(() => import('./pages/signages/SignageDetail'));
const MarkerEditor = lazy(() => import('./pages/signages/MarkerEditor'));
const PlanSettings = lazy(() => import('./pages/signages/PlanSettings'));
const SignageHistoryPage = lazy(() => import('./pages/signages/SignageHistoryPage'));
const SignageMobile = lazy(() => import('./pages/signages/SignageMobile'));
const SignageOverview = lazy(() => import('./pages/signages/SignageOverview'));
const RepairRecords = lazy(() => import('./pages/signages/RepairRecords'));
const DesignFileManager = lazy(() => import('./pages/files/DesignFileManager'));
const PromoMaterialList = lazy(() => import('./pages/materials/PromoMaterialList'));
const SignageExport = lazy(() => import('./pages/signages/SignageExport'));
const CampusManagement = lazy(() => import('./pages/campus/CampusManagement'));
const SignageCategorySettings = lazy(() => import('./pages/signages/SignageCategorySettings'));
const SupplierSettings = lazy(() => import('./pages/signages/SupplierSettings'));
const NotFound = lazy(() => import('./pages/NotFound'));

const RouteLoading: React.FC = () => (
  <div className="flex items-center justify-center" style={{ minHeight: '60vh' }}>
    <Spin size="large" />
  </div>
);

const App: React.FC = () => {
  return (
    <BrowserRouter>
      { }
      <BrandingProvider>
        <AuthProvider>
          { }
          <FeaturesProvider>
          { }
          <ReviewBadgeProvider>
          { }
          <MessageUnreadProvider>
          { }
          <SignageRepairBadgeProvider>
          { }
          <UploadProgressProvider>
          { }
          <StaffProfileProvider>
          { }
          <ErrorBoundary title="系统出错了">
          <Routes>
          <Route path="/login" element={<Login />} />
          { }
          <Route path="/register" element={<Register />} />
          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <Layout>
                  { }
                  <FeatureRouteGuard>
                  { }
                  <Suspense fallback={<RouteLoading />}>
                  { }
                  <ErrorBoundary>
                  <PageTransition>
                  <Routes>
                    { }
                    <Route path="/" element={<Navigate to="/dashboard" replace />} />
                    <Route path="/dashboard" element={<Dashboard />} />
                    { }
                    <Route
                      path="/messages"
                      element={
                        <RoleGuard permissions={[PERM_MESSAGE_VIEW]}>
                          <Messages />
                        </RoleGuard>
                      }
                    />
                    { }
                    <Route path="/announcements" element={<AnnouncementList />} />
                    <Route path="/profile" element={<Profile />} />
                    <Route path="/staff" element={<StaffList />} />
                    { }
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
                    { }
                    <Route
                      path="/system-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <SystemSettings />
                        </RoleGuard>
                      }
                    />
                    { }
                    <Route
                      path="/feature-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <FeatureSettings />
                        </RoleGuard>
                      }
                    />
                    { }
                    { }
                    <Route
                      path="/notification-settings"
                      element={
                        <RoleGuard permissions={[PERM_FEATURE_NOTIFICATION]}>
                          <NotificationSettings />
                        </RoleGuard>
                      }
                    />
                    { }
                    <Route
                      path="/auto-ops"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_BACKUP]}>
                          <AutoOpsSettings />
                        </RoleGuard>
                      }
                    />
                    { }
                    <Route
                      path="/account-settings"
                      element={
                        <RoleGuard permissions={[PERM_SYSTEM_CONFIG]}>
                          <AccountSettings />
                        </RoleGuard>
                      }
                    />
                    { }
                    <Route
                      path="/registration-review"
                      element={
                        <RoleGuard permissions={[PERM_USER_APPROVE, PERM_STAFF_APPROVE, PERM_REGULATION_VIEW]}>
                          <RegistrationReview />
                        </RoleGuard>
                      }
                    />
                    <Route path="/regulations" element={<RegulationList />} />
                    { }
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
                    { }
                    <Route path="/signages" element={<SignageList />} />
                    { }
                    { }
                    <Route path="/signage-overview" element={<RoleGuard permissions={[PERM_SIGNAGE_OVERVIEW]}><SignageOverview /></RoleGuard>} />
                    <Route path="/signage-repairs" element={<RoleGuard permissions={[PERM_SIGNAGE_REPAIR]}><RepairRecords /></RoleGuard>} />
                    <Route path="/signages/new" element={<RoleGuard permissions={[PERM_SIGNAGE_CREATE]}><SignageForm /></RoleGuard>} />
                    <Route path="/signages/:id" element={<SignageDetail />} />
                    <Route path="/signages/view/:id" element={<SignageDetail />} />
                    <Route path="/signages/edit/:id" element={<RoleGuard permissions={[PERM_SIGNAGE_EDIT]}><SignageForm /></RoleGuard>} />
                    { }
                    <Route path="/signages/version-update/:id" element={<RoleGuard permissions={[PERM_SIGNAGE_EDIT]}><SignageForm recordHistory /></RoleGuard>} />
                    <Route path="/signages/:id/history" element={<SignageHistoryPage />} />
                    { }
                    <Route path="/signage-floorplan" element={<RoleGuard permissions={[PERM_SIGNAGE_MARKER]}><MarkerEditor /></RoleGuard>} />
                    <Route path="/signage-mobile" element={<RoleGuard permissions={[PERM_SIGNAGE_INSPECTION]}><SignageMobile /></RoleGuard>} />
                    { }
                    <Route path="/signage-export" element={<SignageExport />} />
                    { }
                    <Route path="/design-files" element={<RoleGuard permissions={[PERM_FILE_VIEW]}><DesignFileManager /></RoleGuard>} />
                    { }
                    <Route path="/materials" element={<RoleGuard permissions={[PERM_PROMO_VIEW]}><PromoMaterialList /></RoleGuard>} />
                    { }
                    <Route path="/campus-management" element={<RoleGuard permissions={[PERM_SIGNAGE_CAMPUS]}><CampusManagement /></RoleGuard>} />
                    { }
                    <Route path="/signage-plan-settings" element={<RoleGuard permissions={[PERM_SIGNAGE_FLOORPLAN]}><PlanSettings /></RoleGuard>} />
                    { }
                    <Route path="/signage-categories" element={<RoleGuard permissions={[PERM_SIGNAGE_CATEGORY]}><SignageCategorySettings /></RoleGuard>} />
                    { }
                    <Route path="/suppliers" element={<RoleGuard permissions={[PERM_SIGNAGE_SUPPLIER]}><SupplierSettings /></RoleGuard>} />
                    { }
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
                    { }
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
