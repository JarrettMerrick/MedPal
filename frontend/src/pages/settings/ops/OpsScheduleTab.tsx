// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维 - 执行计划
 *
 * 把每个运维作业的「多久跑一次」交给用户配置：每天 / 每周 / 每月 / 每 N 小时，并支持停用。
 *
 * 关键约定：
 * - 所有时间均为**北京时间**：调度器时区固定 +08:00，用户填什么就是什么，无需换算；
 * - 保存后由后端**即时应用到调度器**（无需重启服务），本页展示后端回传的生效结果，
 *   `applied=false` 表示调度器未运行、配置将在下次启动时生效；
 * - 配置只存"被改过的"：默认值仍在后端注册表，避免升级时新增作业被老配置冻结；
 * - `allow_disable=false` 的作业是延迟删除机制的必经环节（到期执行 / 回收站清理），
 *   只允许改时间、不允许停用，否则已标记的文件永远不会被处理。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App, Button, Form, InputNumber, Modal, Select, Space, Switch, Table,
  Tag, TimePicker, Tooltip, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { EditOutlined, ReloadOutlined, UndoOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useAuth } from '../../../contexts/AuthContext';
import { getOpsSchedules, resetOpsSchedule, saveOpsSchedule } from '../../../api/ops';
import type { OpsSchedule, OpsScheduleJob, ScheduleSaveResult } from '../../../types/ops';
import { hasPermission, PERM_SYSTEM_BACKUP } from '../../../utils/permissions';
import { getErrorMessage } from '../../../utils/format';

const { Text, Paragraph } = Typography;
const { useToken } = theme;

const MODE_OPTIONS = [
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' },
  { value: 'interval', label: '每 N 小时' },
];

const WEEKDAY_OPTIONS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  .map((label, idx) => ({ value: idx + 1, label }));

// 每月日期限制在 1–28：29–31 会在小月被跳过（与后端校验一致）
const DAY_OPTIONS = Array.from({ length: 28 }, (_, i) => ({ value: i + 1, label: `${i + 1} 日` }));

/** "HH:mm" → TimePicker 需要的 dayjs（避免依赖 dayjs 的 customParseFormat 插件） */
const parseTime = (value?: string): Dayjs => {
  const [h, m] = String(value || '02:00').split(':').map((n) => Number(n));
  return dayjs()
    .hour(Number.isFinite(h) ? h : 2)
    .minute(Number.isFinite(m) ? m : 0)
    .second(0)
    .millisecond(0);
};

interface ScheduleFormValues {
  mode: OpsSchedule['mode'];
  time?: Dayjs;
  weekday?: number;
  day?: number;
  hours?: number;
  enabled?: boolean;
}

const OpsScheduleTab: React.FC = () => {
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { token } = useToken();
  const [form] = Form.useForm<ScheduleFormValues>();

  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState<OpsScheduleJob[]>([]);
  const [timezoneNote, setTimezoneNote] = useState('');
  const [editing, setEditing] = useState<OpsScheduleJob | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const canManage = hasPermission(user, PERM_SYSTEM_BACKUP);
  // 弹窗内按所选周期动态显示字段（Modal 内已挂载 Form）
  const mode = Form.useWatch('mode', form) ?? 'daily';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getOpsSchedules();
      setJobs(data.jobs);
      setTimezoneNote(data.timezone_note);
    } catch (err) {
      message.error(getErrorMessage(err, '加载执行计划失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  /** 保存结果统一提示：applied=false 时补上原因（通常是调度器未运行） */
  const notifySaved = (jobName: string, res: ScheduleSaveResult) => {
    const suffix = res.applied ? '' : `（${res.apply_message}）`;
    message.success(`「${jobName}」执行计划已保存：${res.schedule_text}${suffix}`);
  };

  const openEdit = (job: OpsScheduleJob) => {
    setEditing(job);
  };

  const handleSave = async () => {
    if (!editing) return;
    let values: ScheduleFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // 校验失败：antd 已在字段下方给出提示
    }

    const schedule: OpsSchedule = {
      mode: values.mode,
      enabled: values.enabled ?? true,
    };
    if (values.mode === 'interval') {
      schedule.hours = values.hours;
    } else {
      schedule.time = values.time ? values.time.format('HH:mm') : undefined;
      if (values.mode === 'weekly') schedule.weekday = values.weekday;
      if (values.mode === 'monthly') schedule.day = values.day;
    }

    setSaving(true);
    try {
      const res = await saveOpsSchedule(editing.id, schedule);
      notifySaved(editing.name, res);
      setEditing(null);
      await load();
    } catch (err) {
      // 后端会校验（如"不允许停用"、"日期超出 1–28"），失败原因直接展示
      message.error(getErrorMessage(err, '保存执行计划失败'));
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (job: OpsScheduleJob, enabled: boolean) => {
    setTogglingId(job.id);
    try {
      const res = await saveOpsSchedule(job.id, { ...job.schedule, enabled });
      notifySaved(job.name, res);
      await load();
    } catch (err) {
      message.error(getErrorMessage(err, '保存执行计划失败'));
    } finally {
      setTogglingId(null);
    }
  };

  const handleReset = (job: OpsScheduleJob) => {
    modal.confirm({
      title: `恢复「${job.name}」默认执行计划`,
      content: `将删除本作业的自定义计划，恢复为默认：${job.default_schedule_text}`,
      okText: '恢复默认',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await resetOpsSchedule(job.id);
          notifySaved(job.name, res);
          await load();
        } catch (err) {
          message.error(getErrorMessage(err, '恢复默认执行计划失败'));
        }
      },
    });
  };

  const columns: ColumnsType<OpsScheduleJob> = [
    {
      title: '运维任务',
      dataIndex: 'name',
      render: (_: unknown, row) => (
        <Space direction="vertical" size={2}>
          <Space size={6} wrap>
            <Text strong>{row.name}</Text>
            {row.is_customized && (
              <Tooltip title={`默认计划：${row.default_schedule_text}`}>
                {/* [调整 2026-12-11] 「已自定义」去色：分类标记不占状态色 */}
                <Tag>已自定义</Tag>
              </Tooltip>
            )}
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>{row.description}</Text>
        </Space>
      ),
    },
    {
      title: '当前计划',
      dataIndex: 'schedule_text',
      width: 200,
      render: (value: string, row) => (
        <Space direction="vertical" size={2}>
          {/* [调整 2026-12-11] 计划文本去色：启停状态由「启用」列表达 */}
          <Tag>{value}</Tag>
          {row.is_customized && (
            <Text type="secondary" style={{ fontSize: 12 }}>默认：{row.default_schedule_text}</Text>
          )}
        </Space>
      ),
    },
    {
      title: '启用',
      key: 'enabled',
      width: 80,
      render: (_: unknown, row) => (
        <Tooltip
          title={row.allow_disable
            ? undefined
            : '该作业是延迟删除机制的必经环节，仅允许修改时间，不能停用（停用会让已标记的文件永远不被处理）'}
        >
          <Switch
            size="small"
            checked={row.schedule.enabled}
            disabled={!canManage || !row.allow_disable || togglingId !== null}
            loading={togglingId === row.id}
            onChange={(checked) => toggleEnabled(row, checked)}
          />
        </Tooltip>
      ),
    },
    {
      title: '操作',
      key: 'action',
      // [调整 2026-12-10] 190 → 232：三个带图标按钮（修改 / 恢复默认 / 刷新）
      // 实测 61×3 + 16px 间距 + 内边距 ≈ 215~231px，原 190px 会溢出。
      width: 232,
      align: 'right',
      render: (_: unknown, row) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<EditOutlined />}
            disabled={!canManage}
            onClick={() => openEdit(row)}
          >
            修改
          </Button>
          <Button
            size="small"
            type="text"
            icon={<UndoOutlined />}
            disabled={!canManage || !row.is_customized}
            onClick={() => handleReset(row)}
          >
            恢复默认
          </Button>
        </Space>
      ),
    },
  ];

  // 与概览一致：按分类分组，便于按"这是备份还是清理"查找
  const grouped = Array.from(
    jobs.reduce((map, job) => {
      const list = map.get(job.category_label) || [];
      list.push(job);
      map.set(job.category_label, list);
      return map;
    }, new Map<string, OpsScheduleJob[]>()),
  );

  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: token.marginMD }}
        message="可以修改每个运维任务的执行周期与时间，保存后立即生效（无需重启服务）"
        description={(
          <>
            所有时间均为<Text strong>北京时间</Text>（{timezoneNote || '调度器时区固定 +08:00，无需换算'}）。
            修改后新计划<Text strong>立即应用到调度器</Text>，若提示"调度器未运行"则配置会在服务下次启动时生效。
            未修改的作业始终使用系统默认计划，升级版本时新增作业的默认计划会自动生效。
            可选的周期：每天 / 每周 / 每月（1–28 日，避免小月被跳过）/ 每 N 小时（1–168）。
          </>
        )}
      />

      <Space style={{ marginBottom: token.marginMD }}>
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
      </Space>

      {grouped.length === 0 && !loading && (
        <section className="panel">
          <div className="panel__empty panel__empty--compact">暂无可配置的运维任务</div>
        </section>
      )}

      <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
        {/* [调整 2026-12-11] 分类小卡 → panel：栏头=分类+项数，表格贴边 */}
        {grouped.map(([categoryLabel, list]) => (
          <section className="panel" key={categoryLabel}>
            <div className="panel__head">
              <span className="panel__title">{categoryLabel}（{list.length} 项）</span>
            </div>
            <div className="panel__body panel__body--flush">
              <Table<OpsScheduleJob>
                rowKey="id"
                size="small"
                columns={columns}
                dataSource={list}
                loading={loading}
                pagination={false}
              />
            </div>
          </section>
        ))}
      </Space>

      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: token.marginMD }}>
        说明：停用后该作业不再自动执行（页面概览中会显示「已停用」），仍可手动执行；
        标记为不可停用的作业（延迟执行 / 回收站清理）是为了保证"延迟 7 天自动清理"流程不会中断。
      </Paragraph>

      <Modal
        title={editing ? `修改执行计划：${editing.name}` : '修改执行计划'}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={handleSave}
        confirmLoading={saving}
        okText="保存并生效"
        cancelText="取消"
        width={480}
        destroyOnHidden
      >
        <Form<ScheduleFormValues>
          form={form}
          layout="vertical"
          initialValues={{
            mode: editing?.schedule.mode ?? 'daily',
            time: parseTime(editing?.schedule.time),
            weekday: editing?.schedule.weekday ?? 1,
            day: editing?.schedule.day ?? 1,
            hours: editing?.schedule.hours ?? 2,
            enabled: editing?.schedule.enabled ?? true,
          }}
        >
          <Form.Item name="mode" label="执行周期" rules={[{ required: true, message: '请选择执行周期' }]}>
            <Select options={MODE_OPTIONS} />
          </Form.Item>

          {mode !== 'interval' && (
            <Form.Item
              name="time"
              label="执行时间（北京时间）"
              rules={[{ required: true, message: '请选择执行时间' }]}
            >
              <TimePicker format="HH:mm" minuteStep={5} style={{ width: '100%' }} />
            </Form.Item>
          )}

          {mode === 'weekly' && (
            <Form.Item name="weekday" label="星期几" rules={[{ required: true, message: '请选择星期几' }]}>
              <Select options={WEEKDAY_OPTIONS} />
            </Form.Item>
          )}

          {mode === 'monthly' && (
            <Form.Item
              name="day"
              label="每月第几天"
              rules={[{ required: true, message: '请选择日期' }]}
              extra="限制在 1–28 日：29–31 日在小月会被跳过"
            >
              <Select options={DAY_OPTIONS} />
            </Form.Item>
          )}

          {mode === 'interval' && (
            <Form.Item
              name="hours"
              label="每隔多少小时执行一次"
              rules={[{ required: true, message: '请填写间隔小时数' }]}
            >
              <InputNumber min={1} max={168} style={{ width: '100%' }} addonAfter="小时" />
            </Form.Item>
          )}

          <Form.Item
            name="enabled"
            label="启用"
            valuePropName="checked"
            extra={editing && !editing.allow_disable
              ? '该作业是延迟删除机制的必经环节，仅允许修改时间，不能停用'
              : '停用后不再自动执行，仍可在「概览」中手动执行'}
          >
            <Switch disabled={editing ? !editing.allow_disable : false} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
};

export default OpsScheduleTab;
