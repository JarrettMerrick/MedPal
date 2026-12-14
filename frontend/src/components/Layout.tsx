

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import LayoutContext from '../contexts/LayoutContext';
import { getRoleLabel } from '../utils/roles'; 
import { hasPermission, PERM_SIGNAGE_VIEW, PERM_SIGNAGE_OVERVIEW, PERM_SIGNAGE_MARKER, PERM_SIGNAGE_INSPECTION, PERM_SIGNAGE_REPAIR, PERM_SIGNAGE_FLOORPLAN, PERM_SIGNAGE_CAMPUS, PERM_SIGNAGE_CATEGORY, PERM_SIGNAGE_SUPPLIER, PERM_STAFF_VIEW_RESIGNED, PERM_DATA_EXPORT, PERM_USER_VIEW, PERM_ROLE_VIEW, PERM_SYSTEM_CONFIG, PERM_SYSTEM_BACKUP, PERM_USER_APPROVE, PERM_STAFF_APPROVE, PERM_FEATURE_NOTIFICATION, PERM_MESSAGE_VIEW, PERM_REGULATION_VIEW, PERM_FILE_VIEW, PERM_TASK_VIEW, PERM_PROMO_VIEW } from '../utils/permissions';
import useMediaQuery from '../hooks/useMediaQuery'; 
import ChangePasswordModal from './ChangePasswordModal';
import NotificationBell from './NotificationBell';
import ChangelogModal from './ChangelogModal'; 
import AnnouncementModal from './AnnouncementModal';
import { getAnnouncementPopup } from '../api/announcements';
import type { AnnouncementItem } from '../api/announcements';
import ReviewCountBadge from './ReviewCountBadge';
import BrandLogo from './BrandLogo';
import { useBranding } from '../contexts/BrandingContext';
import { useFeatures } from '../contexts/FeaturesContext';
import { useReviewBadge } from '../contexts/ReviewBadgeContext';
import { useMessageUnread } from '../contexts/MessageUnreadContext';
import { useSignageRepairBadge } from '../contexts/SignageRepairBadgeContext';

import type { FeatureKey } from '../api/features';
import { useUiPrefs } from '../contexts/UiPrefsContext';

import { Layout, Menu, Button, Dropdown, Modal, Typography, Drawer, Avatar } from 'antd';
import type { MenuProps } from 'antd';
import {
  HomeOutlined, TeamOutlined, BankOutlined, FileTextOutlined,
  UserDeleteOutlined, DatabaseOutlined, UserOutlined,
  FolderOpenOutlined,
  BulbOutlined,
  SafetyCertificateOutlined, MenuOutlined, TagsOutlined,
  LogoutOutlined, LockOutlined, MessageOutlined,
  MenuFoldOutlined, MenuUnfoldOutlined,
  ApartmentOutlined, MobileOutlined,
  DashboardOutlined, ToolOutlined,
  SettingOutlined,
  PictureOutlined, UserSwitchOutlined, AuditOutlined,
  ControlOutlined,
  NotificationOutlined,
  ScheduleOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { ItemType } from 'antd/es/menu/interface';
import pkg from '../../package.json'; 

const { Sider, Header: AntHeader, Content } = Layout;

const EXTRA_TITLE_ROUTES: { path: string; label: string }[] = [
  { path: '/profile', label: '个人信息' },
];
const { Text } = Typography;

const SIDER = {
  bg: 'var(--bg-chrome)',
  border: 'var(--line-soft)',
  text: 'var(--text-1)',
  textSecondary: 'var(--text-2)',
  textTertiary: 'var(--text-3)',
} as const;

type NavPermission = string | string[];

type NavBadgeKind = 'review' | 'unread' | 'alert' | 'repair';

const navGroups: Array<{
  title: string;
  items: Array<{
    path: string;
    label: string | React.ReactNode;
    icon: React.ReactNode;
    permission?: NavPermission;
    feature?: FeatureKey;
    badge?: NavBadgeKind;
    children?: Array<{
      path: string;
      label: string;
      icon: React.ReactNode;
      permission?: NavPermission;
      feature?: FeatureKey;
      badge?: NavBadgeKind;
    }>;
  }>;
}> = [
  {
    title: '概览',
    items: [
      { path: '/dashboard', label: '工作面板', icon: <HomeOutlined /> },
      { path: '/messages', label: '站内信息', icon: <MessageOutlined />, permission: PERM_MESSAGE_VIEW, feature: 'messages', badge: 'unread' },
      { path: '/announcements', label: '历史公告', icon: <NotificationOutlined />, feature: 'announcement' },
    ],
  },
  {
    title: '业务',
    items: [
      { path: '/staff', label: '人员介绍', icon: <TeamOutlined /> },
      { path: '/departments', label: '科室介绍', icon: <BankOutlined /> },
      { path: '/regulations', label: '上墙制度', icon: <FileTextOutlined />, permission: PERM_REGULATION_VIEW, feature: 'regulation' },
      { path: '/staff-rest-area', label: '离职人员', icon: <UserDeleteOutlined />, permission: PERM_STAFF_VIEW_RESIGNED },
      {
        path: '/registration-review',
        label: '信息审核',
        icon: <AuditOutlined />,
        permission: [PERM_USER_APPROVE, PERM_STAFF_APPROVE, PERM_REGULATION_VIEW],
        badge: 'review',
      },
    ],
  },
  {
    title: '品牌协作',
    items: [
      { path: '/tasks', label: '协作需求', icon: <ScheduleOutlined />, permission: PERM_TASK_VIEW, feature: 'tasks' },
      {
        path: '/signage-workspace',
        label: '标识标牌',
        icon: <TagsOutlined />,
        permission: [PERM_SIGNAGE_OVERVIEW, PERM_SIGNAGE_VIEW, PERM_SIGNAGE_MARKER, PERM_SIGNAGE_INSPECTION, PERM_SIGNAGE_REPAIR],
        feature: 'signage',
        children: [
          { path: '/signage-overview', label: '标识总览', icon: <DashboardOutlined />, permission: PERM_SIGNAGE_OVERVIEW },
          { path: '/signages', label: '标识查询', icon: <TagsOutlined />, permission: PERM_SIGNAGE_VIEW },
          { path: '/signage-floorplan', label: '标识标记', icon: <ApartmentOutlined />, permission: PERM_SIGNAGE_MARKER },
          { path: '/signage-repairs', label: '标识维修', icon: <ToolOutlined />, permission: PERM_SIGNAGE_REPAIR, badge: 'repair' },
          { path: '/signage-mobile', label: '标识巡检', icon: <MobileOutlined />, permission: PERM_SIGNAGE_INSPECTION },
        ],
      },
      {
        path: '/design-files',
        label: '文件管理',
        icon: <FolderOpenOutlined />,
        permission: PERM_FILE_VIEW,
        feature: 'file' as FeatureKey,
      },
      {
        path: '/materials',
        label: '宣传物料',
        icon: <PictureOutlined />,
        permission: PERM_PROMO_VIEW,
        feature: 'promo' as FeatureKey,
      },
    ],
  },
  {
    title: '系统',
    items: [
      {
        path: '/signage-settings',
        label: '标识设置',
        icon: <BankOutlined />,
        permission: [PERM_SIGNAGE_CAMPUS, PERM_SIGNAGE_FLOORPLAN, PERM_SIGNAGE_CATEGORY],
        feature: 'signage',
        children: [
          { path: '/campus-management', label: '院区管理', icon: <BankOutlined />, permission: PERM_SIGNAGE_CAMPUS },
          { path: '/signage-plan-settings', label: '平面设置', icon: <ApartmentOutlined />, permission: PERM_SIGNAGE_FLOORPLAN },
          { path: '/signage-categories', label: '标识分类', icon: <TagsOutlined />, permission: PERM_SIGNAGE_CATEGORY },
        ],
      },
      {
        path: '/suppliers',
        label: '供应商设置',
        icon: <TeamOutlined />,
        permission: PERM_SIGNAGE_SUPPLIER,
        feature: 'signage' as FeatureKey,
      },
      { path: '/data', label: '数据管理', icon: <DatabaseOutlined />, permission: PERM_DATA_EXPORT },
      { path: '/users', label: '用户管理', icon: <UserOutlined />, permission: PERM_USER_VIEW },
      {
        path: '/system-settings-group',
        label: '系统设置',
        icon: <SettingOutlined />,
        children: [
          { path: '/system-settings', label: '单位设置', icon: <PictureOutlined />, permission: PERM_SYSTEM_CONFIG },
          { path: '/account-settings', label: '账号设置', icon: <UserSwitchOutlined />, permission: PERM_SYSTEM_CONFIG },
          { path: '/feature-settings', label: '功能开关', icon: <ControlOutlined />, permission: PERM_SYSTEM_CONFIG },
          { path: '/notification-settings', label: '通知设置', icon: <NotificationOutlined />, permission: PERM_FEATURE_NOTIFICATION },
          { path: '/auto-ops', label: '自动运维', icon: <ThunderboltOutlined />, permission: PERM_SYSTEM_BACKUP },
        ],
      },
      {
        path: '/roles',
        label: '角色权限',
        icon: <SafetyCertificateOutlined />,
        permission: PERM_ROLE_VIEW,
      },
    ],
  },
];

const IDLE_TIMEOUT = 30 * 60 * 1000;

const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, logout, isFirstLogin, isPendingReview, setUser } = useAuth();
  const branding = useBranding(); 
  const features = useFeatures(); 
  const { total: reviewBadgeTotal } = useReviewBadge();
  const { unread: unreadBadgeTotal } = useMessageUnread();
  const { pending: repairBadgeTotal } = useSignageRepairBadge();

  const announcementEnabled = features.isEnabled('announcement');
  const [popupAnnouncement, setPopupAnnouncement] = useState<AnnouncementItem | null>(null);
  useEffect(() => {
    if (!user || isPendingReview || !announcementEnabled) return;
    let cancelled = false;
    getAnnouncementPopup()
      .then((res) => {
        if (!cancelled && res.should_popup && res.announcement) {
          setPopupAnnouncement(res.announcement);
        }
      })
      .catch(() => {  });
    return () => { cancelled = true; };
  }, [user?.employee_id, isPendingReview, announcementEnabled]);

  const location = useLocation();
  const navigate = useNavigate();
  const { isDark, toggleColorMode } = useUiPrefs();

  const isMobile = useMediaQuery('(max-width: 991px)'); 
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const [showChangePwd, setShowChangePwd] = useState(false);
  const [showForcePwd, setShowForcePwd] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false); 
  const [showChangelog, setShowChangelog] = useState(false); 

  useEffect(() => {
    if (isFirstLogin && !showChangePwd) {
      setShowForcePwd(true);
    }
  }, [isFirstLogin]);

  useEffect(() => {
    if (isPendingReview && location.pathname !== '/profile') {
      navigate('/profile', { replace: true });
    }
  }, [isPendingReview, location.pathname, navigate]);

  const canShow = (perm?: NavPermission, feature?: FeatureKey) => {
    if (feature && !features.isEnabled(feature)) return false;
    const list = perm ? (Array.isArray(perm) ? perm : [perm]) : [];
    return !perm || list.some((p) => hasPermission(user, p));
  };

  const canShowReviewMenu = () =>
    hasPermission(user, PERM_USER_APPROVE)
    || hasPermission(user, PERM_STAFF_APPROVE)
    || (features.isEnabled('regulation') && hasPermission(user, PERM_REGULATION_VIEW));

  const canShowItem = (item: { path: string; permission?: NavPermission; feature?: FeatureKey }) =>
    item.path === '/registration-review'
      ? canShowReviewMenu()
      : canShow(item.permission, item.feature);

  const signageHomePath = (() => {
    const candidates: Array<[string, string]> = [
      ['/signage-overview', PERM_SIGNAGE_OVERVIEW],
      ['/signages', PERM_SIGNAGE_VIEW],
      ['/signage-floorplan', PERM_SIGNAGE_MARKER],
      ['/signage-repairs', PERM_SIGNAGE_REPAIR],
      ['/signage-mobile', PERM_SIGNAGE_INSPECTION],
    ];
    return candidates.find(([, perm]) => hasPermission(user, perm))?.[0] || '/dashboard';
  })();

  const flatNav = navGroups
    .flatMap((g) => g.items)
    .filter((item) => canShowItem(item));

  const allNav = [
    ...flatNav,
    ...flatNav.flatMap((item) =>
      (item.children || []).filter((c) => canShowItem(c))
    ),
  ];

  const sortedNav = [...allNav, ...EXTRA_TITLE_ROUTES].sort((a, b) => b.path.length - a.path.length);

  const handleNavClick = () => {
    setMobileDrawerOpen(false);
  };

  const pageTitle = sortedNav.find(
    (item) => location.pathname.startsWith(item.path)
  )?.label || '工作面板';

  const activeNavGroup = navGroups.find((group) => group.items.some(
    (item) => location.pathname.startsWith(item.path)
      || item.children?.some((child) => location.pathname.startsWith(child.path)),
  ));

  const parentPathOfSelected = (() => {
    const hit = sortedNav.find((item) => location.pathname.startsWith(item.path));
    if (!hit) return undefined;
    return flatNav.find((item) => item.children?.some((c) => c.path === hit.path))?.path;
  })();

  const [openKeys, setOpenKeys] = useState<string[]>([]);
  useEffect(() => {
    if (parentPathOfSelected) {
      setOpenKeys((prev) => (prev.includes(parentPathOfSelected) ? prev : [...prev, parentPathOfSelected]));
    }
  }, [parentPathOfSelected]);

  const handleMenuOpenChange: NonNullable<MenuProps['onOpenChange']> = (keys) => {
    setOpenKeys(keys.map(String));
  };

  const handleLogout = useCallback(() => {
    logout();
    navigate('/login');
  }, [logout, navigate]);

  const idleTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      handleLogout();
    }, IDLE_TIMEOUT);
  }, [handleLogout]);

  useEffect(() => {
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'];
    resetIdleTimer();
    events.forEach((e) => document.addEventListener(e, resetIdleTimer));
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      events.forEach((e) => document.removeEventListener(e, resetIdleTimer));
    };
  }, [resetIdleTimer]);

  const roleText = user?.roles?.length
    ? user.roles.map((r) => r.display_name || getRoleLabel(r.name)).join(' / ')
    : user?.role ? getRoleLabel(user.role) : '';

  const userMenuItems: MenuProps['items'] = [
    {
      key: 'identity',
      disabled: true,
      label: (
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
          {user?.name}{roleText ? ` · ${roleText}` : ''}
        </span>
      ),
    },
    { type: 'divider' },
    {
      key: 'profile',
      icon: <UserOutlined />,
      label: '个人信息',
      onClick: () => navigate('/profile'),
    },
    {
      key: 'changePwd',
      icon: <LockOutlined />,
      label: '修改密码',
      onClick: () => setShowChangePwd(true),
    },
    {
      key: 'feedback',
      icon: <MessageOutlined />,
      label: '问题反馈',
      onClick: () => setShowFeedback(true),
    },
    { type: 'divider' },
    {
      key: 'colorMode',
      icon: <BulbOutlined />,
      label: `明暗模式：${isDark ? '黑夜' : '白天'}`,
      onClick: toggleColorMode,
    },
    { type: 'divider' },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: '退出登录',
      danger: true,
      onClick: handleLogout,
    },
  ];

  const processMenuItems = (items: Array<{
    path: string;
    label: string | React.ReactNode;
    icon: React.ReactNode;
    permission?: NavPermission;
    feature?: FeatureKey;
    badge?: NavBadgeKind;
    children?: Array<{
      path: string;
      label: string;
      icon: React.ReactNode;
      permission?: NavPermission;
      feature?: FeatureKey;
      badge?: NavBadgeKind;
    }>;
  }>, depth = 0): ItemType[] => {
    return items
      .filter((item) => canShowItem(item))
      .map((item): ItemType => {
        if (item.children && item.children.length > 0) {
          const childItems = processMenuItems(item.children, depth + 1);
          if (childItems.length === 0) return null;
          return {
            key: item.path,
            icon: item.icon,
            label: item.path === '/signage-workspace'
              ? <Link to={signageHomePath}>{item.label}</Link>
              : item.label,
            children: childItems,
          };
        }
        const badgeCount = item.badge === 'review' ? reviewBadgeTotal
          : item.badge === 'unread' ? unreadBadgeTotal
            : item.badge === 'repair' ? repairBadgeTotal : 0;
        const collapsedNow = desktopCollapsed && !isMobile && depth === 0;

        return {
          key: item.path,
          icon: badgeCount > 0 && collapsedNow ? (
            <ReviewCountBadge count={badgeCount} size="small" offset={[0, -2]}>
              {item.icon}
            </ReviewCountBadge>
          ) : item.icon,
          label: (
            <Link to={item.path} onClick={handleNavClick}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {item.label}
                { }
                <ReviewCountBadge count={badgeCount} size="small" />
              </span>
            </Link>
          ),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  };

  const pendingReviewMenuItems: ItemType[] = [
    {
      type: 'group' as const,
      label: '账号',
      children: [
        {
          key: '/profile',
          icon: <UserOutlined />,
          label: (
            <Link to="/profile" onClick={handleNavClick}>
              个人信息
            </Link>
          ),
        },
      ],
    },
  ];

  const sidebarMenuItems: ItemType[] = isPendingReview
    ? pendingReviewMenuItems
    : navGroups
        .map((group) => {
          const children = processMenuItems(group.items);
          if (children.length === 0) return null;
          return { type: 'group' as const, label: group.title, children };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

  const selectedKey = sortedNav.find(
    (item) => location.pathname.startsWith(item.path)
  )?.path || '/dashboard';

  const sidebarContent = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      { }
      <div className="app-shell__brand">
        { }
        <BrandLogo height={34} style={{ flexShrink: 0, maxWidth: 'min(110px, 100%)' }} />
        {!(desktopCollapsed && !isMobile) && (
          <span className="app-shell__brand-text">{branding.orgNameCn}</span>
        )}
      </div>

      { }
      <Menu
        mode="inline"
        inlineIndent={12}
        selectedKeys={[selectedKey]}
        openKeys={openKeys}
        onOpenChange={handleMenuOpenChange}
        items={sidebarMenuItems}
        style={{ flex: 1, borderRight: 0, overflowY: 'auto', background: 'transparent' }}
      />

      { }
      <div className="app-shell__footer">
        {!isMobile && (
          <Button
            type="text"
            icon={desktopCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setDesktopCollapsed(!desktopCollapsed)}
            style={{ color: SIDER.textSecondary, width: '100%' }}
            aria-label={desktopCollapsed ? '展开侧边栏' : '折叠侧边栏'}
          />
        )}
        {!desktopCollapsed && !isMobile && (
          <div
            onClick={() => setShowChangelog(true)} 
            title="查看版本更新记录"
            className="app-shell__version"
          >
            版本 {pkg.version}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <Layout style={{ minHeight: '100vh' }}>
      { }
      {!isMobile && (
        <Sider
          collapsible
          collapsed={desktopCollapsed}
          onCollapse={setDesktopCollapsed}
          trigger={null}
          width={224}
          collapsedWidth={64}
          className="app-shell__sider"
          style={{
            overflow: 'hidden',
            height: '100vh',
            position: 'fixed',
            left: 0,
            top: 0,
            bottom: 0,
            zIndex: 100,
          }}
        >
          {sidebarContent}
        </Sider>
      )}

      { }
      {isMobile && (
        <Drawer
          placement="left"
          open={mobileDrawerOpen}
          onClose={() => setMobileDrawerOpen(false)}
          width={240}
          styles={{ body: { padding: 0 } }}
        >
          <div style={{ background: SIDER.bg, height: '100%' }}>
            {sidebarContent}
          </div>
        </Drawer>
      )}

      { }
      <Layout
        style={{
          marginLeft: isMobile ? 0 : (desktopCollapsed ? 64 : 224),
          transition: 'margin-left 0.2s',
        }}
      >
        { }
        { }
        <AntHeader className="app-shell__header">
          { }
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {isMobile && (
              <Button
                type="text"
                icon={<MenuOutlined />}
                onClick={() => setMobileDrawerOpen(true)}
                aria-label="打开菜单"
              />
            )}
            <span className="app-shell__crumb">
              {activeNavGroup && (
                <>
                  <span className="app-shell__crumb-group">{activeNavGroup.title}</span>
                  <span className="app-shell__crumb-sep">/</span>
                </>
              )}
              <span className="app-shell__crumb-page">{pageTitle}</span>
            </span>
          </div>

          { }
          <div className="app-shell__actions">
            { }
            {features.isEnabled('messages') && !isPendingReview && <NotificationBell />}

            <Dropdown
              menu={{ items: userMenuItems }}
              placement="bottomRight"
              trigger={['click']}
              open={userMenuOpen}
              onOpenChange={setUserMenuOpen}
            >
              { }
              <Button
                type="text"
                className="app-shell__user"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label={`用户菜单：${user?.name || '当前用户'}`}
              >
                <Avatar
                  size={26}
                  style={{ backgroundColor: 'var(--accent)', flexShrink: 0, fontSize: 12 }}
                >
                  {user?.name?.[0] || 'U'}
                </Avatar>
                <span className="app-shell__user-name">{user?.name}</span>
              </Button>
            </Dropdown>
          </div>
        </AntHeader>

        { }
        { }
        { }
        <Content
          className="app-content app-shell__content"
          style={{
            minHeight: 'calc(100vh - 64px)',
          }}
        >
          <LayoutContext.Provider value={{ sidebarCollapsed: isMobile ? true : desktopCollapsed }}>
            {children}
          </LayoutContext.Provider>

          { }
          {branding.slogan && (
            <div className="app-shell__slogan">{branding.slogan}</div>
          )}
        </Content>
      </Layout>

      { }
      <AnnouncementModal
        open={!!popupAnnouncement}
        announcement={popupAnnouncement}
        requireComplete
        onConfirmed={() => setPopupAnnouncement(null)}
      />

      { }
      <ChangePasswordModal
        open={showChangePwd}
        onClose={() => setShowChangePwd(false)}
      />

      { }
      <ChangePasswordModal
        open={showForcePwd}
        onClose={() => {
          setShowForcePwd(false);
          if (user) {
            setUser({ ...user, must_change_password: false });
          }
          window.location.reload();
        }}
        forceMode
      />

      { }
      <Modal
        open={showFeedback}
        onCancel={() => setShowFeedback(false)}
        footer={null}
        centered
        width={380}
      >
        <div style={{ textAlign: 'center', padding: '16px 0' }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              backgroundColor: 'var(--accent-soft)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px',
            }}
          >
            <MessageOutlined style={{ fontSize: 28, color: 'var(--accent)' }} />
          </div>
          <Text style={{ fontSize: 14, color: 'var(--text-2)', lineHeight: 1.6 }}>
            问题反馈请企业微信联系管理员
          </Text>
          <Button
            type="primary"
            block
            style={{ marginTop: 24 }}
            onClick={() => setShowFeedback(false)}
          >
            知道了
          </Button>
        </div>
      </Modal>

      { }
      <ChangelogModal
        open={showChangelog}
        onClose={() => setShowChangelog(false)}
      />
    </Layout>
  );
};

export default AppLayout;
