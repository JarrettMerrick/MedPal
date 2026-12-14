// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 登录页面，系统唯一不需要登录的公开路由。
 * 支持工号+密码登录，可选"记住我"（3 天内自动登录）。
 * 登录成功后跳转至 /dashboard（待审核账号跳转 /profile，见下方说明）。
 *
 * [改造 2026-12-11] 排版方案：单列 400px 窄卡（AuthLayout）
 * --------------------------------------------------
 * 原方案为「左品牌面板 + 右表单」的分栏，左侧用五个拟物装饰形状填充空白。
 * 本次改为单列窄卡：
 *   卡片头部：Logo + 单位名 / 系统名 / 英文名；
 *   卡片体内：① 标题区（登录 + 一句说明）② 错误提示 ③ 表单
 *              ④ 测试账号快捷登录（仅本地/测试环境）⑤ 注册入口与帮助文案。
 * 去掉分栏后表单水平居中，视线只在一个窄列内上下移动，登录更快。
 *
 * 响应式：卡片宽度 100% 且不超过 400px，窄屏自动留出 16px 边距。
 */

import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Checkbox, ConfigProvider, Divider, Flex, Form, Input, Typography, theme } from 'antd';
import { LockOutlined, ThunderboltOutlined, UserAddOutlined, UserOutlined } from '@ant-design/icons';

import { useAuth } from '../../contexts/AuthContext';
import { getRegistrationOptions } from '../../api/registration';
import { getDemoAccounts, type DemoAccount } from '../../api/auth';
import AuthLayout from '../../components/AuthLayout';

const { Text } = Typography;
const { useToken } = theme;

/** 登录表单字段类型 */
interface LoginFormValues {
  employeeId: string;
  password: string;
  rememberMe: boolean;
}

const Login: React.FC = () => {
  const [form] = Form.useForm<LoginFormValues>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login, quickLogin } = useAuth();
  const navigate = useNavigate();
  const { token } = useToken();
  // [新增 2026-09-10] 注册开关：开启时展示注册入口，关闭时整块不渲染（不留占位）
  const [regEnabled, setRegEnabled] = useState(false);
  // [新增 2026-12-09] 注册开关加载状态与失败态：原先失败只 console.error，
  // 注册入口静默消失，用户会以为「本来就没有注册入口」
  const [regLoading, setRegLoading] = useState(true);
  const [regLoadFailed, setRegLoadFailed] = useState(false);
  const [regReloadTick, setRegReloadTick] = useState(0);
  // [新增 2026-10-20] 测试账号快捷登录：后端在生产环境返回 enabled=false，届时整块不渲染
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [demoLoadingId, setDemoLoadingId] = useState<string | null>(null);

  useEffect(() => {
    setRegLoading(true);
    setRegLoadFailed(false);
    getRegistrationOptions()
      .then((opt) => setRegEnabled(!!opt.enabled))
      .catch((err) => {
        console.error('[login] 获取注册开关失败:', err);
        setRegEnabled(false);
        setRegLoadFailed(true);
      })
      .finally(() => setRegLoading(false));
  }, [regReloadTick]);

  useEffect(() => {
    getDemoAccounts()
      .then((res) => setDemoAccounts(res.enabled ? res.accounts : []))
      .catch(() => setDemoAccounts([]));
  }, []);

  /** [新增 2026-10-20] 一键以测试账号登录（免输密码，仅本地/测试环境可用） */
  const handleQuickLogin = async (employeeId: string) => {
    setError('');
    setDemoLoadingId(employeeId);
    try {
      const loggedUser = await quickLogin(employeeId);
      navigate(loggedUser.review_status === 'pending' ? '/profile' : '/dashboard');
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { detail?: string } } };
      setError(axiosErr.response?.data?.detail || '快捷登录失败，请使用工号密码登录');
    } finally {
      setDemoLoadingId(null);
    }
  };

  /** 提交登录 */
  const handleSubmit = async (values: LoginFormValues) => {
    setError('');
    setLoading(true);
    try {
      const loggedUser = await login(values.employeeId, values.password, values.rememberMe);
      // [新增 2026-09-17] 待审核账号（自助注册后尚未通过审核）直接进入「个人信息」页：
      // 后端此时仅放行本人资料相关接口，避免先跳工作台再被重定向的闪烁
      navigate(loggedUser.review_status === 'pending' ? '/profile' : '/dashboard');
    } catch (err: unknown) {
      const axiosErr = err as { response?: { status?: number; data?: { detail?: string } } };
      setError(axiosErr.response?.data?.detail || '工号或密码错误');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout formWidth={400}>
      {/* 局部统一大号控件高度（46px）：输入框与按钮等高等宽，视觉更稳 */}
      <ConfigProvider theme={{ token: { controlHeightLG: 46 } }}>
        {/* ① 标题区：标题只说"这是登录页"，单位与系统名在卡片头部 */}
        <div style={{ marginBottom: 24 }}>
          <h2 className="auth-form-title">登录</h2>
          <p className="auth-form-subtitle">请使用工号与密码登录系统</p>
        </div>

        {/* ② 错误提示 */}
        {error && (
          <Alert
            message={error}
            type="error"
            showIcon
            closable
            onClose={() => setError('')}
            style={{ marginBottom: 18 }}
          />
        )}

        {/* ② 登录表单 */}
        <Form<LoginFormValues>
          form={form}
          onFinish={handleSubmit}
          initialValues={{ rememberMe: false }}
          size="large"
        >
          <Form.Item
            name="employeeId"
            rules={[
              { required: true, message: '请输入工号' },
              { pattern: /^[A-Za-z0-9_]+$/, message: '登录账号不能包含空格或标点符号' },
            ]}
          >
            <Input
              prefix={<UserOutlined />}
              placeholder="请输入工号"
              maxLength={20}
              autoFocus
              // [修复 2026-09-05] 补充 autocomplete：消除浏览器「表单缺少自动填充属性」可访问性告警
              autoComplete="username"
            />
          </Form.Item>

          <Form.Item
            name="password"
            rules={[{ required: true, message: '请输入密码' }]}
          >
            <Input.Password
              prefix={<LockOutlined />}
              placeholder="请输入密码"
              // [修复 2026-09-05] 补充 autocomplete：消除浏览器自动填充可访问性告警
              autoComplete="current-password"
            />
          </Form.Item>

          <Form.Item name="rememberMe" valuePropName="checked" style={{ marginBottom: 22 }}>
            <Checkbox>记住我（3天内自动登录）</Checkbox>
          </Form.Item>

          <Form.Item style={{ marginBottom: 0 }}>
            <Button
              type="primary"
              htmlType="submit"
              loading={loading}
              block
              size="large"
              style={{ fontSize: 15, fontWeight: 600 }}
            >
              {/* [调整 2026-11-30] 跨洋网络下登录请求有秒级延迟，只转圈会让人
                  怀疑"是不是没点上"；补一句进行中文案，把等待说清楚 */}
              {loading ? '正在进入…' : '登录'}
            </Button>
          </Form.Item>
        </Form>

        {/* [新增 2026-10-20] 测试账号快捷登录：一键切换角色，免去反复输入密码。
            生产环境后端会返回空列表，此块自动不渲染。 */}
        {demoAccounts.length > 0 && (
          <div style={{ marginTop: 24 }}>
            <Divider plain style={{ margin: '0 0 12px', fontSize: 12, color: token.colorTextTertiary }}>
              <ThunderboltOutlined style={{ marginRight: 4 }} />
              测试账号快捷登录（仅本地 / 测试环境）
            </Divider>
            <Flex wrap gap={8}>
              {demoAccounts.map((account) => (
                <Button
                  key={account.employee_id}
                  onClick={() => handleQuickLogin(account.employee_id)}
                  loading={demoLoadingId === account.employee_id}
                  disabled={!!demoLoadingId && demoLoadingId !== account.employee_id}
                  title={`${account.description}（工号：${account.employee_id}）`}
                  style={{ flex: '1 1 45%', justifyContent: 'flex-start' }}
                >
                  {/* [调整 2026-10-21] 展示工号：便于对照手测 / 改用密码登录时直接输入 */}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                    <span style={{ fontWeight: 600 }}>{account.role_label}</span>
                    <Text type="secondary" style={{ fontSize: 12 }}>{account.name}</Text>
                    <Text code style={{ marginLeft: 'auto', fontSize: 11 }}>{account.employee_id}</Text>
                  </span>
                </Button>
              ))}
            </Flex>
            {/* [安全 2026-12-09] 删除「账号密码仍为 MedPal@2026」提示。
                该文案会把明文默认口令随前端 JS 包下发到任何访问者浏览器，
                与 2026-11-30「口令不随源码/文档公开」的加固相矛盾；
                区块标题已写明「仅本地 / 测试环境」，无需再重复环境说明。 */}
          </div>
        )}

        {/* ③ 注册入口 + ④ 帮助提示（注册开 / 关两种状态均结构完整） ──
            开启：分隔线（还没有账号？）+ 全宽描边按钮，视觉层级明确、第一眼可见；
            关闭：整块不渲染、不留占位，由下方常驻提示条承担收尾 */}
        <div style={{ marginTop: 28 }}>
          {regEnabled && (
            <>
              <Divider plain style={{ margin: '0 0 18px', fontSize: 12, color: token.colorTextTertiary }}>
                还没有账号？
              </Divider>
              <Button
                className="auth__register-btn"
                block
                size="large"
                icon={<UserAddOutlined />}
                onClick={() => navigate('/register')}
              >
                提交注册申请
              </Button>
            </>
          )}
          {/* [新增 2026-12-09] 注册开关加载失败：明确告知并提供重试，
              避免把「接口故障」误读成「未开放注册」 */}
          {!regEnabled && regLoadFailed && (
            <Alert
              type="warning"
              showIcon
              message="无法确认是否开放自助注册"
              description="注册开关加载失败，请检查网络后重试。"
              action={(
                <Button size="small" loading={regLoading} onClick={() => setRegReloadTick((n) => n + 1)}>
                  重试
                </Button>
              )}
              style={{ marginBottom: 12 }}
            />
          )}
          {/* 常驻提示条：注册关闭时作为表单区唯一收尾元素，避免底部空洞 / 上重下轻 */}
          <div className="auth__help" style={{ marginTop: regEnabled ? 16 : 0 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              忘记用户名密码或无法登录时，请联系管理员
            </Text>
          </div>
        </div>
      </ConfigProvider>
    </AuthLayout>
  );
};

export default Login;
