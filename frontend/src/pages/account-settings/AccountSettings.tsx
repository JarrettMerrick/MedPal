
import React, { useEffect, useMemo, useState } from 'react';
import { App, Alert, Button, Card, Col, Form, Input, Modal, Progress, Row, Select, Space, Switch, Tag, Typography, theme } from 'antd';
import { KeyOutlined, SafetyCertificateOutlined, UserAddOutlined } from '@ant-design/icons';
import { useAuth } from '../../contexts/AuthContext';
import { getAccountSettings, resetAllPasswords, getResetTask, getLatestResetTask } from '../../api/account-settings';
import type { DepartmentResetOption, ResetTask } from '../../api/account-settings';
import { updateSystemConfig } from '../../api/system-config';
import { hasPermission, PERM_SYSTEM_CONFIG, PERM_USER_RESET_PWD } from '../../utils/permissions';
import { getErrorMessage } from '../../utils/format';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text } = Typography;
const { useToken } = theme;

const PREVIEW_EMPLOYEE_ID = '905182';

interface AccountFormValues {
  default_password_template: string;
  registration_enabled: boolean;
}

const AccountSettings: React.FC = () => {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { token } = useToken();
  const [form] = Form.useForm<AccountFormValues>();
  const [loading, setLoading] = useState(true);
  const [savingPwd, setSavingPwd] = useState(false);
  const [savingReg, setSavingReg] = useState(false);
  const [serverTemplate, setServerTemplate] = useState('');

  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetPhase, setResetPhase] = useState<'confirm' | 'running' | 'done'>('confirm');
  const [resetTask, setResetTask] = useState<ResetTask | null>(null);
  const [resetPwdForm] = Form.useForm<{ password: string }>();
  const [resetCount, setResetCount] = useState(0);
  const [superAdminCount, setSuperAdminCount] = useState(0);
  const [deptOptions, setDeptOptions] = useState<DepartmentResetOption[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);

  const canEdit = hasPermission(user, PERM_SYSTEM_CONFIG);
  const canReset = canEdit && hasPermission(user, PERM_USER_RESET_PWD);
  const template = Form.useWatch('default_password_template', form) ?? '';
  const effectiveTemplate = (template || '').trim() || serverTemplate;
  const preview = effectiveTemplate.replace('{工号}', PREVIEW_EMPLOYEE_ID);
  const isUniformTemplate = !effectiveTemplate.includes('{工号}');

  const isAllScope = selectedDepts.length === 0;
  const scopeCount = useMemo(() => {
    if (isAllScope) return resetCount;
    return deptOptions
      .filter((d) => selectedDepts.includes(d.name))
      .reduce((sum, d) => sum + d.resettable_user_count, 0);
  }, [isAllScope, resetCount, deptOptions, selectedDepts]);

  const deptSelectOptions = useMemo(
    () =>
      deptOptions.map((d) => ({
        value: d.name,
        label: `${d.name}（${d.resettable_user_count}）`,
      })),
    [deptOptions],
  );

  const scopeText = isAllScope
    ? '全部科室（除超级管理员外全员）'
    : `${selectedDepts.length} 个科室：${selectedDepts.slice(0, 5).join('、')}${
        selectedDepts.length > 5 ? ` 等 ${selectedDepts.length} 个` : ''
      }`;

  const load = async () => {
    setLoading(true);
    try {
      const data = await getAccountSettings();
      setServerTemplate(data.default_password_template_effective ?? '');
      form.setFieldsValue({
        default_password_template: data.default_password_template,
        registration_enabled: data.registration_enabled,
      });
      setResetCount(data.resettable_user_count ?? 0);
      setSuperAdminCount(data.super_admin_count ?? 0);
      const depts = data.departments ?? [];
      setDeptOptions(depts);
      setUnassignedCount(data.unassigned_user_count ?? 0);
      setSelectedDepts((prev) => prev.filter((name) => depts.some((d) => d.name === name)));
    } catch (err) {
      console.error('[account-settings] 加载失败:', err);
      message.error(getErrorMessage(err, '加载失败'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const t = await getLatestResetTask();
        if (t && t.status === 'running') {
          setResetTask(t);
          setResetPhase('running');
          setResetOpen(true);
        }
      } catch {
      }
    })();
  }, []);

  const activeTaskId = resetTask?.task_id;
  const resetRunning = resetOpen && resetPhase === 'running';
  useEffect(() => {
    if (!resetRunning || !activeTaskId) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const t = await getResetTask(activeTaskId);
        if (cancelled) return;
        setResetTask(t);
        if (t.status !== 'running') {
          setResetPhase('done');
          if (!t.self_included) load();
        }
      } catch {
      }
    }, 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [resetRunning, activeTaskId]);

  const saveTemplate = async () => {
    setSavingPwd(true);
    try {
      await updateSystemConfig('default_password_template', (template || '').trim());
      message.success('默认密码规则已保存');
      await load();
    } catch (err) {
      message.error(getErrorMessage(err, '保存失败'));
    } finally {
      setSavingPwd(false);
    }
  };

  const toggleRegistration = async (next: boolean) => {
    setSavingReg(true);
    try {
      await updateSystemConfig('registration_enabled', next ? '1' : '0');
      form.setFieldValue('registration_enabled', next);
      message.success(next ? '已开启登录页注册入口' : '已关闭登录页注册入口');
    } catch (err) {
      message.error(getErrorMessage(err, '保存失败'));
    } finally {
      setSavingReg(false);
    }
  };

  const handleResetPasswords = async () => {
    let values: { password: string };
    try {
      values = await resetPwdForm.validateFields();
    } catch {
      return; 
    }
    setResetting(true);
    try {
      const task = await resetAllPasswords(values.password, selectedDepts);
      resetPwdForm.resetFields();
      setResetTask(task);
      setResetPhase(task.status === 'running' ? 'running' : 'done');
      if (!task.self_included) {
        await load();
      }
    } catch (err) {
      message.error(getErrorMessage(err, '重置失败'));
      try {
        const t = await getLatestResetTask();
        if (t && t.status === 'running') {
          setResetTask(t);
          setResetPhase('running');
        }
      } catch {
      }
    } finally {
      setResetting(false);
    }
  };

  const closeResetModal = () => {
    setResetOpen(false);
    setResetPhase('confirm');
    setResetTask(null);
    resetPwdForm.resetFields();
  };

  return (
    <PageContainer>
      <PageHeader title="账号设置" />

      <div style={{ marginBottom: token.marginMD }}>
        <Text type="secondary">
          维护新建账号的默认密码规则、登录页注册开关，以及按科室批量重置账号密码。
        </Text>
        <Tag color={canEdit ? 'green' : 'default'} style={{ marginLeft: token.marginXS }}>
          {canEdit ? '可编辑' : '只读'}
        </Tag>
      </div>

      <Row gutter={[token.marginMD, token.marginMD]}>
        { }
        <Col xs={24} lg={12}>
          <Card title={<Space><KeyOutlined />新建账户默认密码</Space>} loading={loading} style={{ height: '100%' }}>
            <Form<AccountFormValues> form={form} layout="vertical" disabled={!canEdit}>
              <Form.Item
                label="默认密码规则（模板）"
                name="default_password_template"
                extra="支持 {工号} 占位符，例如：MedPal@{工号} → MedPal@905182；留空则使用系统内置默认模板（见下方预览）"
                rules={[{ max: 50, message: '最多 50 个字符' }]}
              >
                <Input placeholder="例如：MedPal@{工号}" maxLength={50} showCount allowClear />
              </Form.Item>

              <Alert
                type="info"
                showIcon
                message={
                  <>
                    生成效果预览：
                    <Text strong copyable code>{preview}</Text>
                  </>
                }
                description="该规则用于后台新建用户、批量创建账号、导入人员建号；登录页自助注册的账号使用其注册密码，不受此规则限制。"
                style={{ marginBottom: token.marginSM }}
              />

              <Button type="primary" loading={savingPwd} onClick={saveTemplate} disabled={!canEdit}>
                保存规则
              </Button>
            </Form>
          </Card>
        </Col>

        { }
        <Col xs={24} lg={12}>
          <Card title={<Space><UserAddOutlined />登录页注册</Space>} loading={loading} style={{ height: '100%' }}>
            <Form<AccountFormValues> form={form} layout="vertical" disabled={!canEdit}>
              <Form.Item
                label="开启注册入口"
                name="registration_enabled"
                valuePropName="checked"
                extra="开启后，登录页显示「注册账号」入口；申请人需填写工号、密码、姓名、工种、所属科室，经科室管理员审核通过后方可登录。"
              >
                <Switch
                  checkedChildren="已开启"
                  unCheckedChildren="已关闭"
                  loading={savingReg}
                  disabled={!canEdit}
                  onChange={toggleRegistration}
                />
              </Form.Item>
            </Form>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              审核入口位于左侧菜单「业务 → 信息审核」，审核权限与科室范围一致：科室管理员仅能审核本科室申请。
            </Text>
          </Card>
        </Col>

        { }
        <Col xs={24}>
          <Card
            title={<Space><SafetyCertificateOutlined />批量重置密码</Space>}
            loading={loading}
            style={{ borderColor: token.colorWarningBorder }}
          >
            <Form layout="vertical" disabled={!canReset} style={{ maxWidth: 560 }}>
              <Form.Item
                label="重置范围（科室）"
                extra="可单选或多选科室；留空表示不限科室，将对除超级管理员外的全部账号执行重置"
                style={{ marginBottom: token.marginMD }}
              >
                <Select
                  mode="multiple"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="不选 = 全部科室（全员）"
                  value={selectedDepts}
                  onChange={setSelectedDepts}
                  options={deptSelectOptions}
                  maxTagCount="responsive"
                  notFoundContent="暂无科室"
                />
              </Form.Item>
            </Form>

            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: token.marginMD }}
              message={
                isAllScope
                  ? '将把「除超级管理员外」的全部账号密码重置为默认密码规则生成的新口令'
                  : `将把所选 ${selectedDepts.length} 个科室的账号密码重置为默认密码规则生成的新口令`
              }
              description={
                <div style={{ lineHeight: 1.9 }}>
                  <div>
                    · 重置范围：<Text strong>{scopeCount}</Text> 个账号（{scopeText}）
                    { }
                    {isAllScope
                      ? `，超级管理员 ${superAdminCount} 个将被跳过、不受影响`
                      : '，超级管理员不在重置范围内'}
                  </div>
                  {unassignedCount > 0 && (
                    <div>
                      {isAllScope
                        ? `· 其中 ${unassignedCount} 个账号未分配科室，仅在全员重置时会被覆盖`
                        : `· 另有 ${unassignedCount} 个账号未分配科室，不在本次范围内（如需一并重置，请清空上面的科室选择）`}
                    </div>
                  )}
                  <div>
                    · 新密码规则：<Text code copyable>{effectiveTemplate}</Text>
                    ，与上方「新建账户默认密码」同一模板（保存新规则后再重置即可生效）
                  </div>
                  <div>· 重置后相关账号立即下线，需重新登录，且首次登录须修改密码</div>
                  {isUniformTemplate && (
                    <div style={{ color: token.colorError }}>
                      · 注意：当前规则不含「工号」占位符，范围内账号将得到<Text strong>同一个口令</Text>
                      <Text strong copyable code>{preview}</Text>
                      ，泄露一个即等同于泄露全部，请尽快通知使用者自行改密
                    </div>
                  )}
                </div>
              }
            />
            <Space wrap>
              <Button
                danger
                type="primary"
                icon={<SafetyCertificateOutlined />}
                disabled={!canReset}
                onClick={() => {
                  resetPwdForm.resetFields();
                  setResetOpen(true);
                }}
              >
                {isAllScope ? '重置全员密码' : '重置所选科室密码'}
              </Button>
              <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                {canReset
                  ? isAllScope
                    ? '此操作不可撤销；当前未选科室 = 重置全员，点击后还需输入你的登录密码二次确认'
                    : '此操作不可撤销，点击后还需输入你的登录密码二次确认'
                  : '需同时具备「系统设置」与「重置密码」权限'}
              </Text>
            </Space>
          </Card>
        </Col>
      </Row>

      { }
      { }
      <Modal
        title={
          resetPhase === 'running'
            ? '正在重置密码'
            : resetPhase === 'done'
              ? (resetTask?.status === 'failed' ? '重置失败' : (resetTask?.message || '重置完成'))
              : isAllScope
                ? '确认重置全员密码？'
                : `确认重置所选科室（${selectedDepts.length} 个）密码？`
        }
        open={resetOpen}
        onCancel={resetPhase === 'confirm' ? () => setResetOpen(false) : closeResetModal}
        onOk={resetPhase === 'confirm' ? handleResetPasswords : closeResetModal}
        okText={resetPhase === 'confirm' ? '确认重置' : '知道了'}
        cancelText="取消"
        okButtonProps={{
          danger: resetPhase === 'confirm',
          loading: resetPhase === 'confirm' && resetting,
        }}
        footer={
          resetPhase === 'running' ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.marginSM }}>
              <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                任务在后台继续执行，可关闭本窗口，稍后重新进入查看进度
              </Text>
              <Button onClick={closeResetModal}>后台运行</Button>
            </div>
          ) : resetPhase === 'done' ? (
            <Button type="primary" onClick={closeResetModal}>知道了</Button>
          ) : undefined
        }
        maskClosable={resetPhase !== 'confirm'}
        width={560}
      >
        {resetPhase === 'confirm' && (
          <>
            <Alert
              type="error"
              showIcon
              style={{ marginBottom: token.marginMD }}
              message="此操作不可撤销"
              description={
                <>
                  将把 <Text strong>{scopeCount}</Text> 个账号的密码重置为「默认密码规则」生成的新口令；
                  重置范围：{scopeText}，超级管理员不在范围内；
                  这些账号会立即下线，并须在下次登录时修改密码。
                </>
              }
            />
            <Form form={resetPwdForm} layout="vertical">
              <Form.Item
                label="当前登录密码"
                name="password"
                extra="二次确认：请输入你本人的登录密码；密码错误将不执行任何重置"
                rules={[{ required: true, message: '请输入当前登录密码以确认身份' }]}
              >
                <Input.Password
                  placeholder="请输入当前登录密码"
                  autoComplete="current-password"
                  maxLength={128}
                  onPressEnter={handleResetPasswords}
                />
              </Form.Item>
            </Form>
          </>
        )}

        {resetPhase === 'running' && resetTask && (
          <div>
            { }
            <Progress
              percent={
                resetTask.total > 0
                  ? Math.min(100, Math.floor((resetTask.processed / resetTask.total) * 100))
                  : 100
              }
              status="active"
            />
            <div style={{ marginTop: token.marginSM, fontSize: token.fontSizeSM, lineHeight: 1.9 }}>
              <div>
                · 实际进度：<Text strong>{resetTask.processed}</Text> / {resetTask.total} 个账号已处理
              </div>
              <div>
                · 重置范围：
                {resetTask.is_all_departments
                  ? '全部科室（除超级管理员外全员）'
                  : resetTask.departments.join('、')}
              </div>
              <div>· 处理完成后本窗口会自动显示结果，请勿重复提交</div>
            </div>
          </div>
        )}

        {resetPhase === 'done' && resetTask && (
          resetTask.status === 'failed' ? (
            <Alert
              type="error"
              showIcon
              message="重置任务执行失败"
              description={resetTask.error || '未知错误，请查看系统日志后重试'}
            />
          ) : (
            <div style={{ fontSize: token.fontSizeSM, lineHeight: 1.9 }}>
              <div>
                · 重置范围：
                {resetTask.is_all_departments ? '全部科室（除超级管理员外全员）' : resetTask.departments.join('、')}
              </div>
              <div>
                · 已重置账号：<Text strong>{resetTask.total}</Text> 个
                {resetTask.inactive_count > 0 ? `（含已停用账号 ${resetTask.inactive_count} 个）` : ''}
              </div>
              <div>
                · 跳过超级管理员：<Text strong>{resetTask.super_admin_excluded}</Text> 个（不受影响）
              </div>
              {resetTask.unassigned_excluded > 0 && (
                <div>
                  · 未分配科室跳过：<Text strong>{resetTask.unassigned_excluded}</Text> 个
                  （不在所选科室范围内）
                </div>
              )}
              <div>
                · 新密码规则：<Text code copyable>{resetTask.password_rule}</Text>
              </div>
              {resetTask.is_uniform ? (
                <div style={{ color: token.colorError }}>
                  · 范围内统一新口令：<Text strong copyable code>{resetTask.uniform_password}</Text>
                  （规则不含「工号」占位符，请尽快通知使用者登录后自行改密）
                </div>
              ) : (
                <div>· 各账号新口令 = 上述规则中的「工号」替换为本人 6 位工号</div>
              )}
              <div>· 被重置的账号已全部下线，需重新登录；首次登录会强制修改密码</div>
              {resetTask.total === 0 && (
                <div style={{ color: token.colorWarning }}>
                  · 本次未改动任何账号，请确认所选科室下是否存在账号
                </div>
              )}
              {resetTask.self_included && (
                <div style={{ color: token.colorError }}>
                  · 你的账号也在重置范围内，请使用新口令重新登录
                </div>
              )}
            </div>
          )
        )}
      </Modal>
    </PageContainer>
  );
};

export default AccountSettings;
