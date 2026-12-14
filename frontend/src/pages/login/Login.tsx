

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
  const [regEnabled, setRegEnabled] = useState(false);
  const [regLoading, setRegLoading] = useState(true);
  const [regLoadFailed, setRegLoadFailed] = useState(false);
  const [regReloadTick, setRegReloadTick] = useState(0);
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

  const handleSubmit = async (values: LoginFormValues) => {
    setError('');
    setLoading(true);
    try {
      const loggedUser = await login(values.employeeId, values.password, values.rememberMe);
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
      { }
      <ConfigProvider theme={{ token: { controlHeightLG: 46 } }}>
        { }
        <div style={{ marginBottom: 24 }}>
          <h2 className="auth-form-title">登录</h2>
          <p className="auth-form-subtitle">请使用工号与密码登录系统</p>
        </div>

        { }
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

        { }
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
              { }
              {loading ? '正在进入…' : '登录'}
            </Button>
          </Form.Item>
        </Form>

        { }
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
                  { }
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                    <span style={{ fontWeight: 600 }}>{account.role_label}</span>
                    <Text type="secondary" style={{ fontSize: 12 }}>{account.name}</Text>
                    <Text code style={{ marginLeft: 'auto', fontSize: 11 }}>{account.employee_id}</Text>
                  </span>
                </Button>
              ))}
            </Flex>
            { }
          </div>
        )}

        { }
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
          { }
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
          { }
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
