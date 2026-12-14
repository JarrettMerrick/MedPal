

import React, { useState } from 'react';
import { Modal, Form, Input, Button, Alert, Typography } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { changePassword } from '../api/auth';
import { useAuth } from '../contexts/AuthContext';

const { Text } = Typography;

interface Props {
  open: boolean;
  onClose: () => void;
  forceMode?: boolean;
}

interface ChangePwdFormValues {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

const ChangePasswordModal: React.FC<Props> = ({ open, onClose, forceMode }) => {
  const { user, applyAuthTokens } = useAuth();
  const [form] = Form.useForm<ChangePwdFormValues>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (values: ChangePwdFormValues) => {
    setError('');
    setLoading(true);
    try {
      const res = await changePassword(values.oldPassword, values.newPassword);
      if (res?.access_token) {
        applyAuthTokens(res.access_token, res.file_token);
      }
      setSuccess(true);
      form.resetFields();
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { detail?: string } } };
      setError(axiosErr.response?.data?.detail || '修改失败');
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    form.resetFields();
    setError('');
    setSuccess(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={!forceMode ? handleClose : undefined}
      footer={null}
      closable={!forceMode}
      maskClosable={false}
      centered
      width={420}
      title={
        <Text strong style={{ fontSize: 16 }}>
          {forceMode ? '首次登录，请修改密码' : '修改密码'}
        </Text>
      }
    >
      {forceMode && (
        <Alert
          message="为了账户安全，请先设置新密码后再继续使用系统。"
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />
      )}

      {success ? (
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <Text type="success" style={{ fontSize: 16, display: 'block', marginBottom: 16 }}>
            密码修改成功
          </Text>
          <Button
            type="primary"
            onClick={forceMode ? handleClose : () => { form.resetFields(); setSuccess(false); setError(''); onClose(); }}
          >
            {forceMode ? '进入系统' : '关闭'}
          </Button>
        </div>
      ) : (
        <Form<ChangePwdFormValues>
          form={form}
          layout="vertical"
          onFinish={handleSubmit}
          size="large"
        >
          { }
          <Form.Item label="当前用户">
            <Input
              value={`${user?.employee_id} - ${user?.name}`}
              disabled
            />
          </Form.Item>

          { }
          <Form.Item
            name="oldPassword"
            label="原密码"
            rules={[{ required: true, message: '请输入原密码' }]}
          >
            <Input.Password
              prefix={<LockOutlined />}
              placeholder="请输入原密码"
              maxLength={128}
              autoFocus
              autoComplete="current-password"
            />
          </Form.Item>

          { }
          <Form.Item
            name="newPassword"
            label="新密码"
            dependencies={['oldPassword']}
            rules={[
              { required: true, message: '请输入新密码' },
              { min: 6, message: '新密码长度不能少于6位' },
              { max: 50, message: '新密码长度不能超过50位' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('oldPassword') !== value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error('新密码不能与原密码相同'));
                },
              }),
            ]}
          >
            <Input.Password
              prefix={<LockOutlined />}
              placeholder="6-50位"
              maxLength={50}
              autoComplete="new-password"
            />
          </Form.Item>

          { }
          <Form.Item
            name="confirmPassword"
            label="确认新密码"
            dependencies={['newPassword']}
            rules={[
              { required: true, message: '请确认新密码' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('newPassword') === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error('两次输入的新密码不一致'));
                },
              }),
            ]}
          >
            <Input.Password
              prefix={<LockOutlined />}
              placeholder="请再次输入新密码"
              maxLength={50}
              autoComplete="new-password"
            />
          </Form.Item>

          { }
          {error && (
            <Alert message={error} type="error" showIcon style={{ marginBottom: 16 }} />
          )}

          { }
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
            {!forceMode && (
              <Button onClick={handleClose}>
                取消
              </Button>
            )}
            <Button type="primary" htmlType="submit" loading={loading}>
              确认修改
            </Button>
          </div>
        </Form>
      )}
    </Modal>
  );
};

export default ChangePasswordModal;
