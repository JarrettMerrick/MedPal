// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求详情
 *
 * [新增 2026-09-30] 承载四类操作，均按权限点显隐（后端同样校验，前端只是不误导）：
 *   - 状态流转：跳步 / 回退 / 作废 / 恢复，可在流转时一并提交采购或结算明细；
 *   - 采购信息：单号 + 负责人 + 明细多行（task.purchase）
 *   - 安装结算：明细多行 + 自动合计（task.install，金额仅 task.view_amount 可见）
 *   - 附件：上传 / 下载 / 删除（可见该任务即可上传，删除限上传人或品牌部）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, App, Button, Card, Col, Descriptions, Divider, Dropdown, Empty, Flex, Form, Input,
  InputNumber, List, Modal, Popconfirm, Row, Select, Space, Steps, Switch, Table, Tag, Timeline,
  Typography, Upload, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { UploadFile } from 'antd';
import {
  DeleteOutlined, DownloadOutlined, EditOutlined, LinkOutlined, PlusOutlined,
  ReloadOutlined, RollbackOutlined, StopOutlined, SwapOutlined, UploadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useAuth } from '../../contexts/AuthContext';
import {
  PERM_TASK_DELETE, PERM_TASK_EDIT, PERM_TASK_INSTALL, PERM_TASK_PURCHASE,
  PERM_TASK_STATUS, PERM_TASK_VIEW_AMOUNT, hasPermission,
} from '../../utils/permissions';
import {
  addTaskFileRefs, changeTaskStatus, deleteTask, deleteTaskAttachment, deleteTaskFileRef,
  getMemberOptions, getPurchaserOptions, getTask, saveInstall, savePurchase,
  setTaskAttachmentExternalVisible, setTaskExternalVisible, taskAttachmentUrl, uploadTaskAttachment,
} from '../../api/tasks';
import type { DesignTask, InstallItem, PurchaseItem, TaskAttachment } from '../../types/task';
import {
  TASK_ATTACHMENT_ACCEPT, TASK_ATTACHMENT_TIP, TASK_FLOW_NO_PRODUCTION,
  TASK_FLOW_PRODUCTION, TASK_MEMBER_ROLE_LABEL, TASK_STATUS_MAP,
  nextTaskAction, taskStatusLabel, taskTypeTag, taskUrgency,
} from '../../constants/taskFields';
import { downloadDesignFile, formatFileSize } from '../../utils/fileUtils';
// [新增 2026-10-17] 附件缩略图与图片预览
import { isImageFile, toUploadsRelativePath } from '../../utils/imageUtils';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
// [新增 2026-09-30] 从文件库关联设计文件（与"上传新附件"互补）
import TaskFilePicker, { type PickedFile } from '../../components/TaskFilePicker';
import { getErrorMessage } from '../../utils/format';

const { Text, Paragraph } = Typography;

type ModalMode = 'flow' | 'purchase' | 'install';

const TaskDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const taskId = Number(id);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { message } = App.useApp();
  const [form] = Form.useForm();

  const [task, setTask] = useState<DesignTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalMode, setModalMode] = useState<ModalMode | null>(null);
  const [targetStatus, setTargetStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, setMemberOptions] = useState<{ value: string; label: string }[]>([]);
  // [新增 2026-10-17] 采购负责人候选：只包含拥有「采购职能」角色的账号
  const [purchaserOptions, setPurchaserOptions] = useState<{ value: string; label: string }[]>([]);
  // [新增 2026-09-30] 关联文件库文件（"关联附件"）
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  // [新增 2026-10-20] 提交审核时可选的「审核聊天截图」待上传列表（提交状态成功后统一上传）
  const [reviewShotFiles, setReviewShotFiles] = useState<UploadFile[]>([]);

  const canStatus = hasPermission(user, PERM_TASK_STATUS);
  const canPurchase = hasPermission(user, PERM_TASK_PURCHASE);
  const canInstall = hasPermission(user, PERM_TASK_INSTALL);
  const canEdit = hasPermission(user, PERM_TASK_EDIT);
  const canDelete = hasPermission(user, PERM_TASK_DELETE);
  const canSeeAmount = hasPermission(user, PERM_TASK_VIEW_AMOUNT);
  const isSuper = user?.role === 'admin_manager';
  // [新增 2026-10-20] 审核聊天截图与普通附件分开：截图单独成块，普通附件列表不再混入
  const reviewShots = (task?.attachments || []).filter((item) => item.purpose === 'review_shot');
  const normalAttachments = (task?.attachments || []).filter((item) => item.purpose !== 'review_shot');
  // [调整 2026-10-05] 「状态流转」按钮用主题成功色（绿）实心填充：
  // 原先是 antd Select（下沉式外观），点击区域小、也不像"可点的主操作"；
  // 改为 Button + Dropdown 后，视觉上是一个凸起的主按钮，右上角操作区更易识别。
  const { token } = theme.useToken();
  const flowButtonStyle = { background: token.colorSuccess, borderColor: token.colorSuccess };

  // [调整 2026-10-17] 状态机展示：当前状态的唯一下一步 + 进度条。
  // 「待审核 → 待采购 / 任务完成」由 need_production 决定，与后端 ALLOWED_TRANSITIONS 一致。
  const nextAction = nextTaskAction(task?.status, task?.need_production);
  const flowSteps = task?.need_production ? TASK_FLOW_PRODUCTION : TASK_FLOW_NO_PRODUCTION;
  const flowIndex = task ? Math.max(0, flowSteps.indexOf(task.status as never)) : 0;
  // 任务完成 / 已作废没有"下一步"；已作废只能超管恢复。
  const isTerminal = task?.status === 'installed' || task?.status === 'cancelled';

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setTask(await getTask(taskId));
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [taskId, message]);

  useEffect(() => { reload(); }, [reload]);

  useEffect(() => {
    getMemberOptions()
      .then((list) => setMemberOptions(list.map((item) => ({
        value: item.employee_id,
        label: item.department ? `${item.name}（${item.employee_id} · ${item.department}）` : `${item.name}（${item.employee_id}）`,
      }))))
      .catch(() => setMemberOptions([]));
  }, []);

  /**
   * [新增 2026-10-17] 打开采购相关弹窗时加载采购负责人候选。
   * 放在打开时拉取而非首屏拉取：采购是低频操作，没必要让所有访问详情页的人
   * 都多发一次请求；同时保证角色调整后进入页面就能拿到最新名单。
   */
  const loadPurchaserOptions = () => {
    getPurchaserOptions()
      .then((list) => setPurchaserOptions(list.map((item) => ({
        value: item.employee_id,
        label: item.department ? `${item.name}（${item.employee_id} · ${item.department}）` : `${item.name}（${item.employee_id}）`,
      }))))
      .catch(() => setPurchaserOptions([]));
  };

  if (!task && !loading) {
    return (
      <PageContainer maxWidth={960}>
        <PageHeader title="需求详情" onBack={() => navigate(-1)} />
        <Empty description="任务不存在或无权查看" />
      </PageContainer>
    );
  }

  /**
   * [调整 2026-10-20] 验收明细（安装结算）沿用「下单采购时的条目」：
   * 行数 / 项目以采购明细为准；**数量与采购价格可在验收时修改**。
   * 数量默认带出采购数量，已保存过结算的则优先回填上次填写的数量；
   * 采购价格优先按项目名回填（采购明细被改过也不至于错位），名称对不上时按行序回填。
   */
  const buildInstallRows = (source?: DesignTask | null) => {
    const purchase = source?.purchase_items || [];
    const saved = source?.install_items || [];
    const used = new Set<number>();
    const takeSaved = (itemName: string, index: number) => {
      const byName = saved.findIndex((row, i) => !used.has(i) && row.item_name === itemName);
      const pickIndex = byName >= 0 ? byName : (!used.has(index) && saved[index] ? index : -1);
      if (pickIndex < 0) return undefined;
      used.add(pickIndex);
      return saved[pickIndex];
    };
    return purchase.map((item, index) => {
      const savedRow = takeSaved(item.item_name, index);
      return {
        item_name: item.item_name,
        // [调整 2026-10-20] 数量可修改：二次编辑时优先回填上次结算的数量
        quantity: savedRow?.quantity ?? item.quantity ?? null,
        unit_price: savedRow?.unit_price ?? null,
        remark: savedRow?.remark ?? item.remark ?? null,
      };
    });
  };

  /** 打开状态流转弹窗：采购/结算随目标状态一并填写 */
  const openFlow = (status: string) => {
    setTargetStatus(status);
    setModalMode('flow');
    // [新增 2026-10-17] 进入采购环节时才拉取采购负责人候选
    if (status === 'purchasing') loadPurchaserOptions();
    // [新增 2026-10-20] 切换流转目标时清空上一轮选中的审核截图
    setReviewShotFiles([]);
    form.resetFields();
    form.setFieldsValue({
      purchase_no: task?.purchase_no || undefined,
      purchase_owner: task?.purchase_owner || undefined,
      purchase_items: task?.purchase_items?.length ? task.purchase_items : [{ item_name: '' }],
      install_items: buildInstallRows(task),
    });
  };

  const openEditPurchase = () => {
    setModalMode('purchase');
    // [新增 2026-10-17] 编辑采购信息同样需要采购负责人候选
    loadPurchaserOptions();
    form.resetFields();
    form.setFieldsValue({
      purchase_no: task?.purchase_no || undefined,
      purchase_owner: task?.purchase_owner || undefined,
      purchase_items: task?.purchase_items?.length ? task.purchase_items : [{ item_name: '' }],
    });
  };

  const openEditInstall = () => {
    setModalMode('install');
    form.resetFields();
    form.setFieldsValue({ install_items: buildInstallRows(task) });
  };

  const closeModal = () => {
    setModalMode(null);
    setTargetStatus(null);
    setReviewShotFiles([]);
    form.resetFields();
  };

  const handleModalOk = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      if (modalMode === 'purchase') {
        await savePurchase(taskId, {
          purchase_no: values.purchase_no || null,
          purchase_owner: values.purchase_owner || null,
          items: (values.purchase_items || []).filter((row: PurchaseItem) => row?.item_name),
        });
        message.success('采购信息已保存');
      } else if (modalMode === 'install') {
        // [调整 2026-10-17] 行由采购明细生成，只提交已填写的采购价格
        await saveInstall(taskId, (values.install_items || []).filter(
          (row: InstallItem) => row?.unit_price !== null && row?.unit_price !== undefined,
        ));
        message.success('安装结算已保存');
      } else if (modalMode === 'flow' && targetStatus) {
        const payload: Parameters<typeof changeTaskStatus>[2] = { remark: values.remark || null };
        if (targetStatus === 'purchasing') {
          payload.purchase = {
            purchase_no: values.purchase_no || null,
            purchase_owner: values.purchase_owner || null,
            items: (values.purchase_items || []).filter((row: PurchaseItem) => row?.item_name),
          };
        }
        // [调整 2026-10-17] 只有需要制作的需求才提交验收明细；
        // 不需要制作的需求直接标记任务完成，后端也不要求结算数据。
        if (targetStatus === 'installed' && task?.need_production) {
          // [调整 2026-10-17] 验收明细沿用采购条目，每行只提交采购价格
          payload.install = {
            items: (values.install_items || []).filter(
              (row: InstallItem) => row?.unit_price !== null && row?.unit_price !== undefined,
            ),
          };
        }
        const result = await changeTaskStatus(taskId, targetStatus, payload);
        message.success(result.message || '状态已更新');
        // [新增 2026-10-20] 提交审核后上传可选的审核聊天截图：
        // 状态已成功流转，单张上传失败只提示、不回滚状态（截图非必填，不影响流程）。
        if (targetStatus === 'reviewing' && reviewShotFiles.length) {
          const failed: string[] = [];
          for (const item of reviewShotFiles) {
            const raw = item.originFileObj as unknown as File | undefined;
            if (!raw) continue;
            try {
              await uploadTaskAttachment(taskId, raw, 'review_shot');
            } catch {
              failed.push(item.name);
            }
          }
          if (failed.length) {
            message.warning(`状态已更新，但 ${failed.length} 张审核截图上传失败，可在详情页重新上传`);
          }
        }
      }
      closeModal();
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    try {
      await deleteTask(taskId);
      message.success('任务已删除');
      navigate('/tasks');
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  const handleUpload = async (file: File) => {
    try {
      await uploadTaskAttachment(taskId, file);
      message.success('附件已上传');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
    return false;
  };

  const handleDeleteAttachment = async (attachment: TaskAttachment) => {
    try {
      await deleteTaskAttachment(taskId, attachment.id);
      message.success('附件已删除');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  // [新增 2026-10-30] 附件外发开关：只有普通附件可随 baseline 下发
  const handleToggleExternalVisible = async (attachment: TaskAttachment, visible: boolean) => {
    try {
      await setTaskAttachmentExternalVisible(taskId, attachment.id, visible);
      message.success(visible ? '已允许外发' : '已取消外发');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  /** 关联文件库文件（重复关联由后端幂等处理） */
  const handleLinkFiles = async (files: PickedFile[]) => {
    setLinking(true);
    try {
      const result = await addTaskFileRefs(taskId, files.map((file) => file.id));
      message.success(result.message || '已关联');
      setPickerOpen(false);
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setLinking(false);
    }
  };

  /** 解除关联（只解除任务侧引用，文件继续留在文件库） */
  const handleUnlink = async (refId: number) => {
    try {
      await deleteTaskFileRef(taskId, refId);
      message.success('已解除关联');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  /**
   * [新增 2026-10-20] 补传审核聊天截图（详情页直接上传，便于审核阶段随时补充）。
   * 与提交流转时上传共用同一接口（purpose=review_shot），非必填。
   */
  const handleUploadReviewShot = async (file: File) => {
    try {
      await uploadTaskAttachment(taskId, file, 'review_shot');
      message.success('审核截图已上传');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  /** 下载/预览关联的设计文件（走文件库鉴权接口，需「查看文件库」权限） */
  const handleOpenRef = async (fileId: number, name?: string | null) => {
    try {
      await downloadDesignFile(fileId, name || `文件-${fileId}`);
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  const purchaseColumns: ColumnsType<PurchaseItem> = [
    // [调整 2026-10-20] 5 列压缩为 3 列：备注并入项目名下方小字，
    // 规格与工艺合并为「规格 / 工艺」一列，避免半栏容器内表头折行
    {
      title: '采购项目', dataIndex: 'item_name',
      render: (value: string, record) => (
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Text ellipsis={{ tooltip: value }}>{value || '-'}</Text>
          {record.remark && (
            <Text type="secondary" style={{ fontSize: 12 }} ellipsis={{ tooltip: record.remark }}>
              {record.remark}
            </Text>
          )}
        </Flex>
      ),
    },
    {
      title: '规格 / 工艺', key: 'spec_craft', width: 200,
      render: (_: unknown, record) => {
        const text = [record.spec, record.craft].filter(Boolean).join(' / ') || '-';
        return <Text ellipsis={{ tooltip: text }}>{text}</Text>;
      },
    },
    { title: '数量', dataIndex: 'quantity', width: 80, render: (v) => (v ?? '-') },
  ];

  const installColumns: ColumnsType<InstallItem> = [
    // [调整 2026-10-17] 结算条目取自采购明细，列名与采购侧保持一致
    { title: '采购项目', dataIndex: 'item_name' },
    { title: '数量', dataIndex: 'quantity', width: 90, render: (v) => (v ?? '-') },
    ...(canSeeAmount
      ? [
        { title: '采购价格', dataIndex: 'unit_price', width: 110, render: (v: number | null) => (v === null || v === undefined ? '-' : `￥${Number(v).toFixed(2)}`) },
        { title: '金额', dataIndex: 'amount', width: 120, render: (v: number | null) => (v === null || v === undefined ? '-' : `￥${Number(v).toFixed(2)}`) },
      ] as ColumnsType<InstallItem>
      : []),
    { title: '备注', dataIndex: 'remark', render: (v) => v || '-' },
  ];

  const renderPurchaseForm = () => (
    <Form.List name="purchase_items">
      {(fields, { add, remove }) => (
        <Flex vertical gap={8}>
          {fields.map((field) => (
            <Space key={field.key} align="baseline" wrap>
              <Form.Item {...field} name={[field.name, 'item_name']} rules={[{ required: true, message: '请填写项目名称' }]} style={{ marginBottom: 8 }}>
                <Input placeholder="采购项目" style={{ width: 180 }} />
              </Form.Item>
              <Form.Item {...field} name={[field.name, 'spec']} style={{ marginBottom: 8 }}>
                <Input placeholder="规格" style={{ width: 120 }} />
              </Form.Item>
              <Form.Item {...field} name={[field.name, 'craft']} style={{ marginBottom: 8 }}>
                <Input placeholder="工艺" style={{ width: 120 }} />
              </Form.Item>
              <Form.Item {...field} name={[field.name, 'quantity']} style={{ marginBottom: 8 }}>
                <InputNumber placeholder="数量" min={0} style={{ width: 100 }} />
              </Form.Item>
              <Form.Item {...field} name={[field.name, 'remark']} style={{ marginBottom: 8 }}>
                <Input placeholder="备注" style={{ width: 140 }} />
              </Form.Item>
              <Button type="text" danger icon={<DeleteOutlined />} onClick={() => remove(field.name)} />
            </Space>
          ))}
          <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ item_name: '' })}>
            添加一行
          </Button>
        </Flex>
      )}
    </Form.List>
  );

  /**
   * [调整 2026-10-20] 验收明细 = 下单采购时的条目：
   * 项目 / 规格只读展示；**数量可点击直接修改**（默认带出采购数量，按实际安装量结算），
   * 采购价格可录入；金额与合计随数量/价格实时计算。
   * 没有采购明细时不允许验收（避免结算条目与采购脱节）。
   */
  const renderInstallForm = () => {
    const purchaseItems = task?.purchase_items || [];
    if (!purchaseItems.length) {
      return (
        <Alert
          type="warning"
          showIcon
          message="该需求尚未填写采购明细"
          description="验收明细沿用下单采购时的条目：请先在「采购信息」中填写采购单号、负责人与采购明细，再回来验收。"
        />
      );
    }
    return (
      <Form.List name="install_items">
        {(fields) => (
          <Flex vertical gap={10}>
            {/* 表头：与下方列对齐；数量、采购价格为可录入项 */}
            <Flex align="center" gap={12} wrap>
              <Text type="secondary" style={{ width: 20 }}>#</Text>
              <Text type="secondary" style={{ flex: 1, minWidth: 160 }}>采购项目</Text>
              <Text type="secondary" style={{ width: 96 }}>数量（可改）</Text>
              <Text type="secondary" style={{ width: 150 }}>采购价格</Text>
              {canSeeAmount && <Text type="secondary" style={{ width: 110, textAlign: 'right' }}>金额</Text>}
            </Flex>
            {fields.map((field, index) => (
              <Form.Item key={field.key} noStyle shouldUpdate>
                {() => {
                  const row = form.getFieldValue(['install_items', field.name]) || {};
                  const purchase = purchaseItems[index];
                  const quantity = Number(row.quantity || 0) || 1;
                  const price = row.unit_price === null || row.unit_price === undefined
                    ? null
                    : Number(row.unit_price);
                  return (
                    <Flex align="center" gap={12} wrap>
                      <Text type="secondary" style={{ width: 20 }}>{index + 1}</Text>
                      <Flex vertical style={{ flex: 1, minWidth: 160 }}>
                        <Text ellipsis={{ tooltip: row.item_name }}>{row.item_name || '-'}</Text>
                        {(purchase?.spec || purchase?.craft) && (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {[purchase?.spec, purchase?.craft].filter(Boolean).join(' / ')}
                          </Text>
                        )}
                      </Flex>
                      {/* [调整 2026-10-20] 数量可点击直接修改：默认带出采购数量，按实际安装量结算 */}
                      <Form.Item
                        name={[field.name, 'quantity']}
                        rules={[{ required: true, message: '请填写数量' }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber
                          placeholder="数量"
                          min={0}
                          title={`点击修改数量（采购数量：${purchase?.quantity ?? '-'}）`}
                          style={{ width: 96 }}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[field.name, 'unit_price']}
                        rules={[{ required: true, message: '请填写采购价格' }]}
                        style={{ marginBottom: 0 }}
                      >
                        <InputNumber
                          placeholder="采购价格"
                          min={0}
                          precision={2}
                          prefix="￥"
                          style={{ width: 150 }}
                        />
                      </Form.Item>
                      {canSeeAmount && (
                        <Text style={{ width: 110, textAlign: 'right' }}>
                          {price === null ? '-' : `￥${(price * quantity).toFixed(2)}`}
                        </Text>
                      )}
                    </Flex>
                  );
                }}
              </Form.Item>
            ))}
            {canSeeAmount && (
              <Form.Item noStyle shouldUpdate>
                {() => {
                  const rows: InstallItem[] = form.getFieldValue('install_items') || [];
                  const total = rows.reduce((sum, row) => {
                    const price = Number(row?.unit_price || 0);
                    const quantity = Number(row?.quantity || 0) || 1;
                    return sum + price * quantity;
                  }, 0);
                  return (
                    <Flex justify="flex-end">
                      <Text strong>合计：￥{total.toFixed(2)}</Text>
                    </Flex>
                  );
                }}
              </Form.Item>
            )}
          </Flex>
        )}
      </Form.List>
    );
  };

  const modalTitle = modalMode === 'purchase'
    ? '编辑采购信息'
    : modalMode === 'install'
      ? '编辑安装结算'
      : targetStatus === 'cancelled'
        ? '作废需求'
        : targetStatus === 'queued'
          ? '恢复需求'
          : `${nextAction?.label || '状态流转'}：${taskStatusLabel(targetStatus)}`;

  const showPurchaseForm = modalMode === 'purchase'
    || (modalMode === 'flow' && targetStatus === 'purchasing');
  // [调整 2026-10-17] 验收（安装结算）只对需要制作的需求有意义：
  // 不需要制作的需求从「待审核」直接到「任务完成」，不弹结算表单。
  const showInstallForm = modalMode === 'install'
    || (modalMode === 'flow' && targetStatus === 'installed' && !!task?.need_production);

  return (
    <PageContainer maxWidth={1100}>
      <PageHeader
        title={task ? `${task.oa_no} · ${task.title}` : '需求详情'}
        onBack={() => navigate('/tasks')}
        extra={
          <Space wrap>
            {task?.source === 'external' && <Tag color="blue">外网提交</Tag>}
            {task?.external_submitter && <Tag>{task.external_submitter}</Tag>}
            {canEdit && task && (
              <Space size={4}>
                <Switch
                  size="small"
                  checked={!!task.external_visible}
                  onChange={async (checked) => {
                    try {
                      await setTaskExternalVisible(task.id, checked);
                      message.success(checked ? '已共享到外网' : '已取消共享');
                      await reload();
                    } catch (err) {
                      message.error(getErrorMessage(err));
                    }
                  }}
                />
                <span style={{ fontSize: 12 }}>共享到外网</span>
              </Space>
            )}
            <Button icon={<ReloadOutlined />} onClick={reload} loading={loading}>刷新</Button>
            {canEdit && (
              <Button icon={<EditOutlined />} onClick={() => navigate(`/tasks/edit/${taskId}`)}>编辑</Button>
            )}
            {/* [调整 2026-10-17] 主流程按钮：只给出状态机里的"下一步"，
                不再提供任意跳转的下拉，避免绕过流程（如从设计直接到任务完成）。 */}
            {canStatus && task && nextAction && !isTerminal && (
              <Button
                type="primary"
                icon={<SwapOutlined />}
                style={flowButtonStyle}
                onClick={() => openFlow(nextAction.to)}
                onMouseEnter={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccessHover};border-color:${token.colorSuccessHover}`; }}
                onMouseLeave={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccess};border-color:${token.colorSuccess}`; }}
              >
                {nextAction.label}
              </Button>
            )}
            {/* 作废：任意非终态可用（需填原因），是流程之外的唯一"终止"出口 */}
            {canStatus && task && !isTerminal && (
              <Button danger icon={<StopOutlined />} onClick={() => openFlow('cancelled')}>
                作废
              </Button>
            )}
            {canStatus && task?.status === 'cancelled' && isSuper && (
              <Button onClick={() => openFlow('queued')}>恢复需求</Button>
            )}
            {canStatus && task?.status === 'installed' && isSuper && (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: Object.entries(TASK_STATUS_MAP)
                    .filter(([value]) => !['installed', 'cancelled'].includes(value))
                    .map(([value, meta]) => ({ key: value, label: `回退到：${meta.label}` })),
                  onClick: ({ key }) => openFlow(String(key)),
                }}
              >
                <Button
                  icon={<RollbackOutlined />}
                  style={flowButtonStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccessHover};border-color:${token.colorSuccessHover}`; }}
                  onMouseLeave={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccess};border-color:${token.colorSuccess}`; }}
                >
                  回退状态（超管）
                </Button>
              </Dropdown>
            )}
            {/* [调整 2026-10-05] 删除入口不再按状态隐藏：拥有 task.delete（默认仅超管）
                即可删除任意状态的任务；是否为"终止任务"应使用「作废」。 */}
            {canDelete && task && task.status !== 'cancelled' && (
              <Popconfirm
                title="确认删除该需求？"
                description="删除后不可恢复：该需求的过程记录、采购/安装明细与已上传附件都会一并删除。若只是想终止需求，建议改用「作废」。"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={handleDelete}
              >
                <Button danger icon={<DeleteOutlined />}>删除</Button>
              </Popconfirm>
            )}
          </Space>
        }
      />

      {task?.is_overdue && (
        <Alert
          type="error" showIcon style={{ marginBottom: 16 }}
          message="该需求已超过需求时间"
          description={`需求时间 ${task.demand_date}，当前状态：${taskStatusLabel(task.status)}。请优先推进或与申请人沟通调整时间。`}
        />
      )}
      {task?.status === 'cancelled' && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 16 }}
          message="该需求已作废"
          description={`原因：${task.cancel_reason || '-'} 操作人：${task.cancelled_by || '-'}`}
        />
      )}

      {/* [新增 2026-10-17] 主流程进度：把状态机当前位置可视化。
          不需要制作的需求不会出现「待采购 / 采购中」两步，避免让人误以为漏了环节。 */}
      {task && task.status !== 'cancelled' && (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Steps
            size="small"
            labelPlacement="vertical"
            current={flowIndex}
            status={task.status === 'installed' ? 'finish' : 'process'}
            items={flowSteps.map((status) => ({ title: taskStatusLabel(status) }))}
          />
        </Card>
      )}

      <Card title="基本信息" loading={loading} style={{ marginBottom: 16 }}>
        {task && (
          <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small" bordered>
            {/* [新增 2026-10-05] 任务类型（标识 / 平面 / 拍摄 / 宣传） */}
            <Descriptions.Item label="任务类型">
              <Tag color={taskTypeTag(task.task_type).color}>{taskTypeTag(task.task_type).label}</Tag>
            </Descriptions.Item>
            {/* [新增 2026-10-17] 是否需要制作 + 制作规格要求 */}
            <Descriptions.Item label="是否需要制作">
              {task.need_production
                ? <Tag color="volcano">需要制作</Tag>
                : <Text type="secondary">不需要</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="制作规格要求">
              {task.production_spec || <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="状态">
              <Tag color={TASK_STATUS_MAP[task.status]?.color || 'default'}>{taskStatusLabel(task.status)}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="紧急度">
              <Space size={4}>
                <Tag color={taskUrgency(task.urgency).color}>{taskUrgency(task.urgency).label}</Tag>
                {task.is_overdue && <Tag color="red">已逾期</Tag>}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="排期位置">
              {/* [调整 2026-10-20] 排队中同时展示排队号（YYMM+当月序号）与前方排队数 */}
              {task.seq ? (
                <Flex vertical gap={2}>
                  <Text>第 {task.seq} 位</Text>
                  {task.status === 'queued' && task.queue_no && (
                    <>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        您的排队号为：{task.queue_no}
                      </Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        前方还有 {task.queue_ahead ?? 0} 个任务正在排队
                      </Text>
                    </>
                  )}
                </Flex>
              ) : task.status === 'queued' ? '-' : '不在队列中'}
            </Descriptions.Item>
            <Descriptions.Item label="需求时间（交付完成）">
              {task.demand_date || '无'}
              {task.workdays_left !== null && task.workdays_left !== undefined && (
                <Text type={task.workdays_left < 0 ? 'danger' : 'secondary'} style={{ marginLeft: 8, fontSize: 12 }}>
                  {task.workdays_left < 0
                    ? `已超期 ${Math.abs(task.workdays_left)} 个工作日`
                    : `还剩 ${task.workdays_left} 个工作日`}
                </Text>
              )}
            </Descriptions.Item>
            {/* [调整 2026-10-17] 「计划完成日期」录入项已下线，该展示行一并移除 */}
            <Descriptions.Item label="预计完成日期">
              {task.estimated_finish_date ? (
                <Space size={4}>
                  <Text>{task.estimated_finish_date}</Text>
                  {task.estimated
                    ? <Tag color="blue">系统估算</Tag>
                    : <Tag>手工填写</Tag>}
                </Space>
              ) : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="申请人">
              {task.applicant_name || task.applicant_user_id || '-'}
            </Descriptions.Item>
            {/* [调整 2026-10-05] 项目负责人（不限角色，默认录入人） */}
            <Descriptions.Item label="项目负责人">
              {task.owner_name || task.owner_user_id
                ? `${task.owner_name || task.owner_user_id}`
                : <Text type="secondary">未指派</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="录入人">{task.creator_user_id || '-'}</Descriptions.Item>
            <Descriptions.Item label="录入时间">
              {task.created_at ? dayjs(task.created_at).format('YYYY-MM-DD HH:mm') : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="关联账号" span={3}>
              {(task.members || []).length
                ? (task.members || []).map((member) => (
                  <Tag key={member.user_id} color={member.member_role === 'applicant' ? 'blue' : 'default'}>
                    {member.name}（{TASK_MEMBER_ROLE_LABEL[member.member_role] || member.member_role}）
                  </Tag>
                ))
                : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="需求说明" span={3}>
              {task.requirement ? <Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{task.requirement}</Paragraph> : '-'}
            </Descriptions.Item>
            {task.remark && (
              <Descriptions.Item label="备注" span={3}>{task.remark}</Descriptions.Item>
            )}
          </Descriptions>
        )}
      </Card>

      {/* [调整 2026-10-20] 采购信息与安装结算由左右半栏改为整行上下排列：
          半栏（约 500px）内 4~5 列会被挤成多行表头，整行后单屏可完整展示 */}
      <Row gutter={[16, 16]}>
        <Col xs={24}>
          <Card
            title="采购信息"
            extra={canPurchase && (
              <Button size="small" onClick={openEditPurchase}>编辑</Button>
            )}
          >
            <Descriptions column={1} size="small" style={{ marginBottom: 12 }}>
              <Descriptions.Item label="采购单号">{task?.purchase_no || '-'}</Descriptions.Item>
              <Descriptions.Item label="采购负责人">
                {task?.purchase_owner_name || task?.purchase_owner || '-'}
              </Descriptions.Item>
            </Descriptions>
            <Table<PurchaseItem>
              rowKey={(_, index) => String(index)}
              size="small"
              pagination={false}
              columns={purchaseColumns}
              dataSource={task?.purchase_items || []}
              locale={{ emptyText: '尚未填写采购明细' }}
            />
          </Card>
        </Col>
        <Col xs={24}>
          <Card
            title="安装结算"
            extra={canInstall && (
              <Button size="small" onClick={openEditInstall}>编辑</Button>
            )}
          >
            <Table<InstallItem>
              rowKey={(_, index) => String(index)}
              size="small"
              pagination={false}
              columns={installColumns}
              dataSource={task?.install_items || []}
              locale={{ emptyText: '尚未验收（验收时按采购明细逐项填写采购价格）' }}
            />
            {canSeeAmount && (
              <Flex justify="flex-end" style={{ marginTop: 12 }}>
                <Text strong>合计：￥{Number(task?.install_total || 0).toFixed(2)}</Text>
              </Flex>
            )}
            {!canSeeAmount && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                单价与总价仅品牌部（具备「查看金额」权限的角色）可见。
              </Text>
            )}
          </Card>
        </Col>
      </Row>

      {/* [新增 2026-10-20] 审核聊天截图：提交审核时可选上传，集中展示便于审核人核对；
          「待审核」阶段即使为空也保留入口，方便审核过程中补传。 */}
      {(reviewShots.length > 0 || task?.status === 'reviewing') && (
        <Card
          title={`审核聊天截图${reviewShots.length ? `（${reviewShots.length}）` : ''}`}
          style={{ marginTop: 16 }}
          extra={(
            <Upload
              accept="image/jpeg,image/png,image/webp"
              showUploadList={false}
              multiple
              beforeUpload={(file) => {
                void handleUploadReviewShot(file as unknown as File);
                return false;
              }}
            >
              <Button size="small" icon={<UploadOutlined />}>上传截图</Button>
            </Upload>
          )}
        >
          {!reviewShots.length && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              暂无审核聊天截图（非必填，可在提交审核时或此处上传）
            </Text>
          )}
          <Flex wrap gap={12}>
            {reviewShots.map((shot) => (
              <div key={shot.id} style={{ width: 132 }}>
                <SafeImage
                  src={toUploadsRelativePath(shot.file_path)}
                  alt={shot.file_name}
                  style={{ width: 132, height: 96, objectFit: 'cover', borderRadius: 6 }}
                  wrapperStyle={{ width: 132, height: 96 }}
                />
                <Flex justify="space-between" align="center" style={{ marginTop: 4 }}>
                  <Text
                    type="secondary"
                    style={{ fontSize: 12, maxWidth: 96 }}
                    ellipsis={{ tooltip: shot.file_name }}
                  >
                    {shot.file_name}
                  </Text>
                  <Popconfirm title="删除该截图？" onConfirm={() => handleDeleteAttachment(shot)}>
                    <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Flex>
              </div>
            ))}
          </Flex>
        </Card>
      )}

      <Card
        title="附件"
        style={{ marginTop: 16 }}
        extra={
          <Space size={8} wrap>
            <Upload
              accept={TASK_ATTACHMENT_ACCEPT}
              showUploadList={false}
              beforeUpload={(file) => handleUpload(file as unknown as File)}
            >
              <Button size="small" icon={<UploadOutlined />}>上传附件</Button>
            </Upload>
            {/* [新增 2026-09-30] 另一种附件来源：关联文件库里已有的设计文件 */}
            <Button size="small" icon={<LinkOutlined />} onClick={() => setPickerOpen(true)}>
              关联设计文件
            </Button>
          </Space>
        }
      >
        <List
          size="small"
          locale={{ emptyText: '暂无附件（OA 审批单、文案稿等可上传留档）' }}
          dataSource={normalAttachments}
          renderItem={(item) => (
            <List.Item
              actions={[
                <a key="download" href={taskAttachmentUrl(item.file_path)} target="_blank" rel="noreferrer">
                  <DownloadOutlined /> 下载
                </a>,
                ...(canEdit && item.purpose !== 'review_shot' ? [
                  <Space key="external" size={4}>
                    <Switch
                      size="small"
                      checked={!!item.external_visible}
                      onChange={(checked) => handleToggleExternalVisible(item, checked)}
                    />
                    <span style={{ fontSize: 12 }}>外发</span>
                  </Space>,
                ] : []),
                <Popconfirm key="delete" title="删除该附件？" onConfirm={() => handleDeleteAttachment(item)}>
                  <a><DeleteOutlined /> 删除</a>
                </Popconfirm>,
              ]}
            >
              <List.Item.Meta
                // [新增 2026-10-17] 图片类附件展示缩略图，点击即可放大预览；
                // 非图片附件（PDF/Office/压缩包）保持纯文本行，避免出现无意义的裂图。
                avatar={isImageFile(item.file_name) ? (
                  <SafeImage
                    src={toUploadsRelativePath(item.file_path)}
                    alt={item.file_name}
                    style={{
                      width: 56, height: 56, objectFit: 'cover',
                      borderRadius: 6, cursor: 'zoom-in',
                    }}
                  />
                ) : undefined}
                title={item.file_name}
                description={`${formatFileSize(item.file_size)} ${item.uploader_id || ''} ${item.created_at ? dayjs(item.created_at).format('YYYY-MM-DD HH:mm') : ''}`}
              />
            </List.Item>
          )}
        />
        <Text type="secondary" style={{ fontSize: 12 }}>{TASK_ATTACHMENT_TIP}</Text>

        {/* [新增 2026-09-30] 关联的文件库文件：与上传附件并列展示，明确两种来源的差异 */}
        <Divider orientation="left" plain style={{ marginTop: 16 }}>关联的文件库文件</Divider>
        <List
          size="small"
          locale={{ emptyText: '尚未关联文件库文件（通用素材 / 标准设计文件可直接关联，磁盘只存一份）' }}
          dataSource={task?.file_refs || []}
          renderItem={(ref) => (
            <List.Item
              actions={[
                <a key="open" onClick={() => handleOpenRef(ref.file_id, ref.name)}>
                  <DownloadOutlined /> 下载
                </a>,
                <Popconfirm
                  key="unlink"
                  title="解除该文件的关联？"
                  description="仅解除任务侧引用，文件仍保留在文件库"
                  onConfirm={() => handleUnlink(ref.id)}
                >
                  <a><DeleteOutlined /> 解除关联</a>
                </Popconfirm>,
              ]}
            >
              <List.Item.Meta
                title={(
                  <Space size={6} wrap>
                    <Text>{ref.name || `文件 #${ref.file_id}`}</Text>
                    {ref.is_standard && <Tag color="gold">标准设计文件</Tag>}
                    {ref.is_deleted === true && <Tag color="orange">已进回收站</Tag>}
                    {ref.missing && <Tag color="red">文件已不存在</Tag>}
                  </Space>
                )}
                description={`${ref.category_name || '未分类'} 关联人 ${ref.created_by || '-'} ${
                  ref.created_at ? dayjs(ref.created_at).format('YYYY-MM-DD HH:mm') : ''
                }`}
              />
            </List.Item>
          )}
        />
      </Card>

      {/* 选择要关联的文件库文件（已关联的置灰，避免重复选择） */}
      <TaskFilePicker
        open={pickerOpen}
        excludeIds={(task?.file_refs || []).map((ref) => ref.file_id)}
        confirmLoading={linking}
        onCancel={() => setPickerOpen(false)}
        onOk={handleLinkFiles}
      />

      <Card title="流转轨迹" style={{ marginTop: 16 }}>
        <Timeline
          items={(task?.timeline || []).map((item) => ({
            color: item.to_status === 'cancelled' ? 'red' : item.to_status === 'installed' ? 'green' : 'blue',
            children: (
              <Flex vertical gap={2}>
                <Text>
                  {item.from_status_label
                    ? `${item.from_status_label} → ${item.to_status_label}`
                    : `任务创建（${item.to_status_label}）`}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {item.operator_name || item.operator_id || '-'} 
                  {item.created_at ? dayjs(item.created_at).format('YYYY-MM-DD HH:mm') : ''}
                </Text>
                {item.remark && <Text style={{ fontSize: 12 }}>说明：{item.remark}</Text>}
              </Flex>
            ),
          }))}
        />
      </Card>

      <Modal
        open={modalMode !== null}
        title={modalTitle}
        onCancel={closeModal}
        onOk={handleModalOk}
        confirmLoading={submitting}
        width={showPurchaseForm || showInstallForm ? 860 : 520}
        // [调整 2026-10-17] 验收没有采购明细可依赖时不允许提交
        okButtonProps={{ disabled: showInstallForm && !task?.purchase_items?.length }}
        // [修复 2026-10-20] antd 5.25+ 用 destroyOnHidden 取代已废弃的 destroyOnHidden
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          {modalMode === 'flow' && (
            <Form.Item
              name="remark"
              label={targetStatus === 'cancelled' ? '作废原因（必填）' : '说明（可选）'}
              rules={targetStatus === 'cancelled' ? [{ required: true, message: '请填写作废原因' }] : []}
            >
              <Input.TextArea rows={2} placeholder={targetStatus === 'cancelled' ? '如：OA 流程取消' : '如：加急，先出图'} />
            </Form.Item>
          )}

          {/* [新增 2026-10-20] 提交审核时可附「审核聊天截图」（非必填）。
              截图先挂到本地列表，状态流转成功后再统一上传，避免流转失败留下孤儿文件。 */}
          {modalMode === 'flow' && targetStatus === 'reviewing' && (
            <>
              <Divider orientation="left" plain>审核聊天截图（可选）</Divider>
              <Upload
                accept="image/jpeg,image/png,image/webp"
                listType="picture-card"
                multiple
                fileList={reviewShotFiles}
                beforeUpload={(file) => {
                  if (reviewShotFiles.length >= 5) {
                    message.warning('最多上传 5 张审核截图');
                    return Upload.LIST_IGNORE;
                  }
                  setReviewShotFiles((prev) => [...prev, file as unknown as UploadFile]);
                  return false;
                }}
                onRemove={(file) => {
                  setReviewShotFiles((prev) => prev.filter((item) => item.uid !== file.uid));
                }}
              >
                {reviewShotFiles.length >= 5 ? null : (
                  <div>
                    <PlusOutlined />
                    <div style={{ marginTop: 4 }}>上传截图</div>
                  </div>
                )}
              </Upload>
              <Text type="secondary" style={{ fontSize: 12 }}>
                非必填：可上传与审核人沟通的聊天记录截图（JPG/PNG/WebP，最多 5 张），提交后可在详情页查看。
              </Text>
            </>
          )}

          {showPurchaseForm && (
            <>
              <Divider orientation="left" plain>采购信息</Divider>
              <Row gutter={12}>
                <Col xs={24} md={12}>
                  <Form.Item name="purchase_no" label="采购单号" rules={[{ required: modalMode === 'flow', message: '请填写采购单号' }]}>
                    <Input placeholder="如 CG-2026-001" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="purchase_owner"
                    label="采购负责人"
                    extra="仅显示拥有「采购职能」角色的账号"
                    rules={[{ required: modalMode === 'flow', message: '请选择采购负责人' }]}
                  >
                    <Select
                      allowClear
                      showSearch
                      optionFilterProp="label"
                      options={purchaserOptions}
                      placeholder="选择采购职能人员"
                      notFoundContent="暂无采购职能人员，请先在角色管理中分配"
                    />
                  </Form.Item>
                </Col>
              </Row>
              {renderPurchaseForm()}
            </>
          )}

          {showInstallForm && (
            <>
              <Divider orientation="left" plain>验收明细（安装结算）</Divider>
              {renderInstallForm()}
              <Text type="secondary" style={{ fontSize: 12 }}>
                条目沿用下单采购时的采购明细：数量默认带出采购数量、可直接点击修改（按实际安装量结算），
                再逐行填写采购价格；金额按「采购价格 × 数量」自动计算并合计。
                金额字段仅具备「查看金额」权限的角色可见。
              </Text>
            </>
          )}
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default TaskDetail;
