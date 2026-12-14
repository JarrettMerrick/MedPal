
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, App, Button, Card, Col, Descriptions, Divider, Dropdown, Empty, Flex, Form, Input,
  InputNumber, List, Modal, Popconfirm, Radio, Row, Select, Space, Steps, Table, Tag,
  Typography, Upload, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { UploadFile } from 'antd';
import {
  CopyOutlined, DeleteOutlined, DownloadOutlined, EditOutlined, LinkOutlined,
  PlusOutlined, ReloadOutlined, RollbackOutlined, StopOutlined, SwapOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useAuth } from '../../contexts/AuthContext';
import {
  PERM_TASK_EDIT, PERM_TASK_INSTALL, PERM_TASK_PURCHASE,
  PERM_TASK_STATUS, PERM_TASK_VIEW_AMOUNT,
  hasPermission, isTaskManager,
} from '../../utils/permissions';
import {
  addTaskFileRefs, changeTaskStatus, deleteTaskAttachment, deleteTaskFileRef,
  getPurchaserOptions, getTask, saveInstall,
  taskAttachmentUrl,
} from '../../api/tasks';
import type { DesignTask, InstallItem, PurchaseItem, TaskAttachment } from '../../types/task';
import {
  TASK_ATTACHMENT_ACCEPT, TASK_DESIGN_FILE_MAX_SIZE_MB,
  TASK_DESIGN_FILE_TIP, TASK_FLOW_NO_PRODUCTION, TASK_FLOW_PRODUCTION,
  TASK_MEMBER_ROLE_LABEL, TASK_STATUS_MAP,
  nextTaskAction, taskStatusLabel, taskTypeTag, taskUrgency,
} from '../../constants/taskFields';
import { downloadDesignFile, formatFileSize } from '../../utils/fileUtils';
import { isImageFile, toUploadsRelativePath } from '../../utils/imageUtils';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PersonName from '../../components/PersonName';
import PageHeader from '../../components/PageHeader';
import TaskFilePicker, { type PickedFile } from '../../components/TaskFilePicker';
import { getErrorMessage } from '../../utils/format';
import { uploadTaskAttachmentChunked } from '../../utils/chunkedUpload';
import { useUploadProgress } from '../../contexts/UploadProgressContext';
import { getActiveSuppliers } from '../../api/signage-settings';

const { Text, Paragraph } = Typography;

type ModalMode = 'flow' | 'install' | 'review';

interface FileDecision {
  result: 'approved' | 'rejected';
  remark: string;
}

const resolveRawFile = (item: UploadFile): File | null => {
  const maybeWrapped = item as unknown as { originFileObj?: File };
  if (maybeWrapped.originFileObj instanceof File) return maybeWrapped.originFileObj;
  if ((item as unknown as File) instanceof File) return item as unknown as File;
  return null;
};

const TaskDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const taskId = Number(id);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const [form] = Form.useForm();

  const [task, setTask] = useState<DesignTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalMode, setModalMode] = useState<ModalMode | null>(null);
  const [targetStatus, setTargetStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [purchaserOptions, setPurchaserOptions] = useState<{ value: string; label: string }[]>([]);
  const [supplierOptions, setSupplierOptions] = useState<{ value: string; label: string }[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  const [reviewShotFiles, setReviewShotFiles] = useState<UploadFile[]>([]);
  const [installImageFiles, setInstallImageFiles] = useState<Record<number, UploadFile[]>>({});
  const { trackUpload } = useUploadProgress();
  const [fileDecisions, setFileDecisions] = useState<Record<number, FileDecision>>({});
  const [overallResult, setOverallResult] = useState<'approved' | 'rejected'>('approved');

  const canStatus = hasPermission(user, PERM_TASK_STATUS);
  const canPurchase = hasPermission(user, PERM_TASK_PURCHASE);
  const canInstall = hasPermission(user, PERM_TASK_INSTALL);
  const canEdit = hasPermission(user, PERM_TASK_EDIT);
  const canSeeAmount = hasPermission(user, PERM_TASK_VIEW_AMOUNT);
  const isSuper = user?.role === 'admin_manager';
  const isApplicant = !!task && !!user && (
    (!!task.applicant_user_id && task.applicant_user_id === user.employee_id)
    || (task.members || []).some(
      (member) => member.member_role === 'applicant' && member.user_id === user.employee_id,
    )
  );
  const canUseQuickReply = isTaskManager(user);

  const canEditCopyAttachments = !!task
    && ['queued', 'copy_check'].includes(task.status)
    && task.creator_user_id === user?.employee_id;
  const canEditDesignFiles = task?.status === 'designing';
  const reviewShots = (task?.attachments || []).filter((item) => item.purpose === 'review_shot');
  const acceptanceImages = (task?.attachments || []).filter((item) => item.purpose === 'acceptance_image');
  const normalAttachments = (task?.attachments || []).filter(
    (item) => item.purpose !== 'review_shot' && item.purpose !== 'acceptance_image',
  );
  const designFiles = normalAttachments.filter((a) => a.purpose === 'design_file');
  const pendingDesignFiles = designFiles.filter((a) => (a.review_status || 'pending') === 'pending');
  const designSummary = task?.design_file_summary;
  const { token } = theme.useToken();
  const flowButtonStyle = { background: token.colorSuccess, borderColor: token.colorSuccess };

  const nextAction = nextTaskAction(task?.status, task?.need_production);
  const flowSteps = task?.need_production ? TASK_FLOW_PRODUCTION : TASK_FLOW_NO_PRODUCTION;
  const flowIndex = task ? Math.max(0, flowSteps.indexOf(task.status as never)) : 0;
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
        quantity: savedRow?.quantity ?? item.quantity ?? null,
        unit_price: savedRow?.unit_price ?? null,
        remark: savedRow?.remark ?? item.remark ?? null,
      };
    });
  };

  const loadSupplierOptions = () => {
    getActiveSuppliers()
      .then((list) => setSupplierOptions(list.map((item) => ({ value: item.name, label: item.name }))))
      .catch(() => setSupplierOptions([]));
  };

  const confirmSubmitReview = (next: () => void) => {
    if (pendingDesignFiles.length > 0) {
      next();
      return;
    }
    modal.confirm({
      title: '提交审核确认',
      content: '未上传任何设计文件，是否继续提交？',
      okText: '继续提交',
      cancelText: '返回上传',
      onOk: next,
    });
  };

  const openFlow = (status: string) => {
    if (status === 'reviewing') {
      confirmSubmitReview(() => doOpenFlow(status));
      return;
    }
    doOpenFlow(status);
  };

  const doOpenFlow = (status: string) => {
    setTargetStatus(status);
    setModalMode('flow');
    if (status === 'purchasing') loadPurchaserOptions();
    if (status === 'to_confirm') loadSupplierOptions();
    setReviewShotFiles([]);
    setInstallImageFiles({});
    form.resetFields();
    form.setFieldsValue({
      material_req_no: task?.material_req_no || undefined,
      purchase_owner: task?.purchase_owner || undefined,
      purchase_items: task?.purchase_items?.length ? task.purchase_items : [{ item_name: '' }],
      install_items: buildInstallRows(task),
      pr_no: task?.pr_no || undefined,
      supplier_name: task?.supplier_name || undefined,
    });
  };

  const openReviewModal = () => {
    setModalMode('review');
    setReviewShotFiles([]);
    setOverallResult('approved');
    const init: Record<number, FileDecision> = {};
    pendingDesignFiles.forEach((file) => {
      init[file.id] = { result: 'approved', remark: '' };
    });
    setFileDecisions(init);
    form.resetFields();
    form.setFieldsValue({ remark: undefined });
  };

  const approveAllFiles = () => {
    setFileDecisions((prev) => {
      const next = { ...prev };
      pendingDesignFiles.forEach((file) => {
        next[file.id] = { result: 'approved', remark: '' };
      });
      return next;
    });
    setOverallResult('approved');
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
    setFileDecisions({});
    setOverallResult('approved');
    form.resetFields();
  };

  const handleModalOk = async () => {
    if (modalMode === 'review' && isApplicant) {
      const values = await form.validateFields();
      const hasPending = pendingDesignFiles.length > 0;
      const decisions = hasPending
        ? pendingDesignFiles.map((file) => {
          const decision = fileDecisions[file.id] || { result: 'approved' as const, remark: '' };
          return {
            attachment_id: file.id,
            result: decision.result,
            remark: decision.remark?.trim() || null,
          };
        })
        : [];
      const rejectedRows = decisions.filter((row) => row.result === 'rejected');
      if (rejectedRows.some((row) => !row.remark)) {
        message.warning('请为被退回的设计文件填写退回原因');
        return;
      }
      const allApproved = hasPending ? rejectedRows.length === 0 : overallResult === 'approved';
      const toStatus = allApproved
        ? (task?.need_production ? 'pending_purchase' : 'to_confirm')
        : 'revising';
      setSubmitting(true);
      try {
        const result = await changeTaskStatus(taskId, toStatus, {
          remark: values.remark?.trim() || (allApproved ? '申请人审核通过' : '申请人退回修改'),
          design_file_reviews: hasPending ? decisions : undefined,
        });
        message.success(result.message || '审核已提交');
        closeModal();
        await reload();
      } catch (err) {
        message.error(getErrorMessage(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const values = await form.validateFields();
    setSubmitting(true);
    try {
      if (modalMode === 'install') {
        await saveInstall(taskId, (values.install_items || []).filter(
          (row: InstallItem) => row?.unit_price !== null && row?.unit_price !== undefined,
        ));
        message.success('安装结算已保存');
      } else if (modalMode === 'review') {
        if (!reviewShotFiles.length) {
          message.warning('请上传审核文件后再提交');
          return;
        }
        const hasPending = pendingDesignFiles.length > 0;
        const decisions = hasPending
          ? pendingDesignFiles.map((file) => {
            const decision = fileDecisions[file.id] || { result: 'approved' as const, remark: '' };
            return {
              attachment_id: file.id,
              result: decision.result,
              remark: decision.remark?.trim() || null,
            };
          })
          : [];
        const rejectedRows = decisions.filter((row) => row.result === 'rejected');
        const missingRemark = rejectedRows.filter((row) => !row.remark);
        if (missingRemark.length) {
          message.warning('请为被退回的设计文件填写退回原因');
          return;
        }
        const allApproved = hasPending ? rejectedRows.length === 0 : overallResult === 'approved';

        for (const item of reviewShotFiles) {
          const raw = resolveRawFile(item);
          if (!raw) continue;
          await trackUpload(raw.name, (onProgress) => uploadTaskAttachmentChunked({
            taskId, file: raw, purpose: 'review_shot', onProgress,
          }));
        }

        const toStatus = allApproved
          ? (task?.need_production ? 'pending_purchase' : 'to_confirm')
          : 'revising';
        const result = await changeTaskStatus(taskId, toStatus, {
          remark: values.remark || null,
          design_file_reviews: hasPending ? decisions : undefined,
        });
        message.success(result.message || '审核已提交');
      } else if (modalMode === 'flow' && targetStatus) {
        const payload: Parameters<typeof changeTaskStatus>[2] = { remark: values.remark || null };
        if (targetStatus === 'to_confirm') {
          payload.pr_no = values.pr_no || null;
          payload.supplier_name = values.supplier_name || null;
        }
        if (targetStatus === 'purchasing') {
          payload.purchase = {
            material_req_no: values.material_req_no || null,
            purchase_owner: values.purchase_owner || null,
            items: (values.purchase_items || []).filter((row: PurchaseItem) => row?.item_name),
          };
        }
        if (targetStatus === 'installed' && task?.need_production) {
          payload.install = {
            items: (values.install_items || []).filter(
              (row: InstallItem) => row?.unit_price !== null && row?.unit_price !== undefined,
            ),
          };
        }
        const isReviewDecision = task?.status === 'reviewing'
          && ['pending_purchase', 'to_confirm', 'revising'].includes(targetStatus);
        if (isReviewDecision) {
          if (!reviewShotFiles.length) {
            message.warning('请上传审核文件后再提交');
            return;
          }
          for (const item of reviewShotFiles) {
            const raw = resolveRawFile(item);
            if (!raw) continue;
            await trackUpload(raw.name, (onProgress) => uploadTaskAttachmentChunked({
              taskId, file: raw, purpose: 'review_shot', onProgress,
            }));
          }
        }

        const result = await changeTaskStatus(taskId, targetStatus, payload);
        message.success(result.message || '状态已更新');
        if (targetStatus === 'installed' && Object.keys(installImageFiles).length) {
          let failedCount = 0;
          for (const files of Object.values(installImageFiles)) {
            for (const item of files) {
              const raw = resolveRawFile(item);
              if (!raw) continue;
              try {
                await runChunkedUpload(raw, 'acceptance_image', '验收图片已上传');
              } catch {
                failedCount += 1;
              }
            }
          }
          if (failedCount) {
            message.warning(`状态已更新，但 ${failedCount} 张验收图片上传失败，可在详情页重新上传`);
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

  const runChunkedUpload = async (file: File, purpose: string, successMsg: string) => {
    await trackUpload(file.name, (onProgress) => uploadTaskAttachmentChunked({
      taskId, file, purpose, onProgress,
    }));
    message.success(successMsg);
    await reload();
  };

  const handleUpload = async (file: File) => {
    try {
      await runChunkedUpload(file, 'attachment', '附件已上传');
    } catch (err) {
      message.error(getErrorMessage(err));
    }
    return false;
  };

  const handleUploadDesignFile = async (file: File) => {
    if (file.size > TASK_DESIGN_FILE_MAX_SIZE_MB * 1024 * 1024) {
      message.error(`设计文件超过大小上限（${TASK_DESIGN_FILE_MAX_SIZE_MB}MB）`);
      return false;
    }
    try {
      await runChunkedUpload(file, 'design_file', '设计文件已上传');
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

  const handleUnlink = async (refId: number) => {
    try {
      await deleteTaskFileRef(taskId, refId);
      message.success('已解除关联');
      await reload();
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  const handleOpenRef = async (fileId: number, name?: string | null) => {
    try {
      await downloadDesignFile(fileId, name || `文件-${fileId}`);
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  const purchaseColumns: ColumnsType<PurchaseItem> = [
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

  const renderInstallForm = () => {
    const purchaseItems = task?.purchase_items || [];
    if (!purchaseItems.length) {
      return (
        <Alert
          type="warning"
          showIcon
          message="该需求尚未填写采购明细"
          description="验收明细沿用下单采购时的条目：请先在「采购信息」中填写物资需求单号、负责人与采购明细，再回来验收。"
        />
      );
    }
    const cellStyle: React.CSSProperties = {
      padding: '8px 10px',
      border: `1px solid ${token.colorBorderSecondary}`,
      verticalAlign: 'middle',
    };
    const headCellStyle: React.CSSProperties = {
      ...cellStyle,
      background: token.colorFillAlter,
      fontWeight: 500,
      color: token.colorTextSecondary,
      textAlign: 'left',
      whiteSpace: 'nowrap',
    };
    return (
      <Form.List name="install_items">
        {(fields) => (
          <Flex vertical gap={10}>
            <div style={{ width: '100%', overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  minWidth: 640,
                  tableLayout: 'fixed',
                  borderCollapse: 'collapse',
                  fontSize: 13,
                }}
              >
                <colgroup>
                  <col style={{ width: 48 }} />
                  <col />
                  <col style={{ width: 104 }} />
                  <col style={{ width: 136 }} />
                  {canSeeAmount && <col style={{ width: 112 }} />}
                  <col style={{ width: 132 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th style={{ ...headCellStyle, textAlign: 'center' }}>#</th>
                    <th style={headCellStyle}>采购项目</th>
                    <th style={headCellStyle}>数量（可改）</th>
                    <th style={headCellStyle}>采购价格</th>
                    {canSeeAmount && <th style={{ ...headCellStyle, textAlign: 'right' }}>金额</th>}
                    <th style={{ ...headCellStyle, textAlign: 'center' }}>验收图</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((field, index) => (
                    <Form.Item key={field.key} noStyle shouldUpdate>
                      {() => {
                        const row = form.getFieldValue(['install_items', field.name]) || {};
                        const purchase = purchaseItems[index];
                        const quantity = Number(row.quantity || 0) || 1;
                        const price = row.unit_price === null || row.unit_price === undefined
                          ? null
                          : Number(row.unit_price);
                        const pics = installImageFiles[index] || [];
                        return (
                          <tr>
                            <td style={{ ...cellStyle, textAlign: 'center' }}>{index + 1}</td>
                            <td style={cellStyle}>
                              <div style={{ wordBreak: 'break-word', lineHeight: 1.5 }}>
                                {row.item_name || '-'}
                              </div>
                              {(purchase?.spec || purchase?.craft) && (
                                <div style={{ fontSize: 12, color: token.colorTextSecondary, wordBreak: 'break-word' }}>
                                  {[purchase?.spec, purchase?.craft].filter(Boolean).join(' / ')}
                                </div>
                              )}
                            </td>
                            <td style={cellStyle}>
                              <Form.Item
                                name={[field.name, 'quantity']}
                                rules={[{ required: true, message: '请填写数量' }]}
                                style={{ marginBottom: 0 }}
                              >
                                <InputNumber
                                  placeholder="数量"
                                  min={0}
                                  title={`点击修改数量（采购数量：${purchase?.quantity ?? '-'}）`}
                                  style={{ width: '100%' }}
                                />
                              </Form.Item>
                            </td>
                            <td style={cellStyle}>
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
                                  style={{ width: '100%' }}
                                />
                              </Form.Item>
                            </td>
                            {canSeeAmount && (
                              <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                {price === null ? '-' : `￥${(price * quantity).toFixed(2)}`}
                              </td>
                            )}
                            <td style={{ ...cellStyle, textAlign: 'center' }}>
                              <Upload
                                accept="image/jpeg,image/png,image/webp"
                                showUploadList={false}
                                multiple
                                fileList={pics}
                                beforeUpload={(file) => {
                                  if (pics.length >= 5) {
                                    message.warning('每个项目最多上传 5 张图片');
                                    return Upload.LIST_IGNORE;
                                  }
                                  setInstallImageFiles((prev) => ({
                                    ...prev,
                                    [index]: [...(prev[index] || []), file as unknown as UploadFile],
                                  }));
                                  return false;
                                }}
                              >
                                <Button size="small" icon={<PlusOutlined />} disabled={pics.length >= 5}>
                                  上传
                                </Button>
                              </Upload>
                              {pics.length > 0 && (
                                <Flex align="center" justify="center" gap={4} style={{ marginTop: 4 }}>
                                  <Text type="secondary" style={{ fontSize: 12 }}>已选 {pics.length}</Text>
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: 0, height: 'auto', fontSize: 12 }}
                                    onClick={() => setInstallImageFiles((prev) => ({ ...prev, [index]: [] }))}
                                  >
                                    清空
                                  </Button>
                                </Flex>
                              )}
                            </td>
                          </tr>
                        );
                      }}
                    </Form.Item>
                  ))}
                </tbody>
              </table>
            </div>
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

  const modalTitle = modalMode === 'review'
    ? '审核'
    : modalMode === 'install'
    ? '编辑安装结算'
    : targetStatus === 'cancelled'
      ? '作废需求'
      : targetStatus === 'queued'
        ? '恢复需求'
        : targetStatus === 'revising'
          ? '退回修改'
          : `${nextAction?.label || '状态流转'}：${taskStatusLabel(targetStatus)}`;

  const showPurchaseForm = modalMode === 'flow' && targetStatus === 'purchasing';
  const showConfirmForm = modalMode === 'flow' && targetStatus === 'to_confirm' && !!task?.need_production;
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
            { }
            <Button icon={<ReloadOutlined />} onClick={reload} loading={loading}>刷新</Button>
            {canEdit && (
              <Button icon={<EditOutlined />} onClick={() => navigate(`/tasks/edit/${taskId}`)}>编辑</Button>
            )}
            { }
            {(canStatus || isApplicant) && task?.status === 'reviewing' && !isTerminal && (
              <Space wrap>
                <Button
                  type="primary"
                  icon={<SwapOutlined />}
                  style={flowButtonStyle}
                  onClick={openReviewModal}
                  onMouseEnter={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccessHover};border-color:${token.colorSuccessHover}`; }}
                  onMouseLeave={(e) => { e.currentTarget.style.cssText = `background:${token.colorSuccess};border-color:${token.colorSuccess}`; }}
                >
                  审核
                </Button>
                {canStatus && (
                <Button
                  icon={<StopOutlined />}
                  onClick={async () => {
                    const nextTo = task.need_production ? 'pending_purchase' : 'to_confirm';
                    try {
                      const result = await changeTaskStatus(taskId, nextTo, {
                        remark: '无需审核', skip_review: true,
                      });
                      message.success(result.message || '已跳过审核');
                      await reload();
                    } catch (err) {
                      message.error(getErrorMessage(err));
                    }
                  }}
                >
                  无需审核
                </Button>
                )}
              </Space>
            )}
            { }
            {canStatus && task && nextAction && !isTerminal && task.status !== 'reviewing' && (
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
            { }
            {task && canUseQuickReply && (
              <Button
                icon={<CopyOutlined />}
                onClick={() => {
                  const applicantInfo = task.applicant_name
                    ? `${task.applicant_name}${task.applicant_user_id ? `（${task.applicant_user_id}）` : ''}`
                    : '申请人';
                  let text = `【品牌部需求进度】\n${applicantInfo}你好！\n`;
                  if (task.status === 'queued') {
                    const ahead = task.queue_ahead ?? 0;
                    text += `您的需求【${task.title}】正在排队中，您的前方还有 ${ahead} 个任务，排队顺序以新建需求的时间往后排序。\n您可以在医院内网访问：${window.location.origin} 查询具体进度。`;
                  } else {
                    const statusLabel = taskStatusLabel(task.status);
                    text += `您的需求【${task.title}】已进入【${statusLabel}】\n您可以在医院内网访问：${window.location.origin} 查询具体进度。`;
                  }
                  const isPurchasing = ['pending_purchase', 'purchasing', 'to_confirm'].includes(task.status);
                  if (isPurchasing && task.purchase_owner_name) {
                    text += `\n采购负责人：${task.purchase_owner_name}，具体采购及安装信息详询采购部。`;
                  }
                  navigator.clipboard.writeText(text).then(
                    () => message.success('已复制到剪贴板，请粘贴到 OA/微信发送'),
                    () => message.error('复制失败，请手动复制'),
                  );
                }}
              >
                快捷回复
              </Button>
            )}
            { }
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
            { }
          </Space>
        }
      />

      { }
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

      { }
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
          <Descriptions
            column={2}
            size="small"
            colon={false}
            labelStyle={{ color: 'var(--text-3)', marginInlineEnd: 16 }}
          >
            { }
            <Descriptions.Item label="需求类型">
              <Tag color={taskTypeTag(task.task_type).color}>{taskTypeTag(task.task_type).label}</Tag>
            </Descriptions.Item>
            { }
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
              { }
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
            { }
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
              <PersonName name={task.applicant_name} employeeId={task.applicant_user_id} />
            </Descriptions.Item>
            { }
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
                    {member.name}（{member.user_id} · {TASK_MEMBER_ROLE_LABEL[member.member_role] || member.member_role}）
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

      { }
      <Card
        title={`文案附件${normalAttachments.filter((a) => a.purpose !== 'design_file').length ? `（${normalAttachments.filter((a) => a.purpose !== 'design_file').length}）` : ''}`}
        style={{ marginBottom: 16 }}
        extra={canEditCopyAttachments ? (
          <Upload
            accept={TASK_ATTACHMENT_ACCEPT}
            showUploadList={false}
            beforeUpload={(file) => handleUpload(file as unknown as File)}
          >
            <Button size="small" icon={<UploadOutlined />}>上传文案附件</Button>
          </Upload>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            仅创建人可在「核对文案」阶段上传
          </Text>
        )}
      >
        <List
          size="small"
          locale={{ emptyText: '暂无文案附件（OA 审批单、文案稿等可上传留档）' }}
          dataSource={normalAttachments.filter((a) => a.purpose !== 'design_file')}
          renderItem={(item) => (
            <List.Item
              actions={[
                <a key="download" href={taskAttachmentUrl(item.file_path)} target="_blank" rel="noreferrer">
                  <DownloadOutlined /> 下载
                </a>,
                ...(canEditCopyAttachments ? [
                  <Popconfirm key="delete" title="删除该附件？" onConfirm={() => handleDeleteAttachment(item)}>
                    <a><DeleteOutlined /> 删除</a>
                  </Popconfirm>,
                ] : []),
              ]}
            >
              <List.Item.Meta
                avatar={isImageFile(item.file_name) ? (
                  <SafeImage
                    src={toUploadsRelativePath(item.file_path)}
                    alt={item.file_name}
                    style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in' }}
                  />
                ) : undefined}
                title={item.file_name}
                description={`${formatFileSize(item.file_size)} ${item.uploader_id || ''} ${item.created_at ? dayjs(item.created_at).format('YYYY-MM-DD HH:mm') : ''}`}
              />
            </List.Item>
          )}
        />
      </Card>

      <Card
        title={(
          <Space size={8} wrap>
            <span>{`设计文件${designFiles.length + (task?.file_refs || []).length ? `（${designFiles.length + (task?.file_refs || []).length}）` : ''}`}</span>
            { }
            {designSummary && designSummary.total > 0 && (
              <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                {`共 ${designSummary.total} · 已通过 ${designSummary.approved} · 已退回 ${designSummary.rejected} · 待审核 ${designSummary.pending}`}
              </Text>
            )}
          </Space>
        )}
        style={{ marginBottom: 16 }}
        extra={canEditDesignFiles ? (
          <Space size={8} wrap>
            <Upload
              accept={TASK_ATTACHMENT_ACCEPT}
              showUploadList={false}
              beforeUpload={(file) => {
                void handleUploadDesignFile(file as unknown as File);
                return false;
              }}
            >
              <Button size="small" icon={<UploadOutlined />}>上传设计文件</Button>
            </Upload>
            <Button size="small" icon={<LinkOutlined />} onClick={() => setPickerOpen(true)}>
              关联设计文件
            </Button>
          </Space>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            仅「设计中」阶段可上传或关联
          </Text>
        )}
      >
        <List
          size="small"
          locale={{ emptyText: '暂无设计文件' }}
          dataSource={designFiles}
          renderItem={(item) => {
            const status = item.review_status || 'pending';
            const locked = status === 'approved';
            return (
              <List.Item
                actions={[
                  <a key="download" href={taskAttachmentUrl(item.file_path)} target="_blank" rel="noreferrer">
                    <DownloadOutlined /> 下载
                  </a>,
                  ...(canEditDesignFiles && !locked ? [
                    <Popconfirm key="delete" title="删除该设计文件？" onConfirm={() => handleDeleteAttachment(item)}>
                      <a><DeleteOutlined /> 删除</a>
                    </Popconfirm>,
                  ] : []),
                ]}
              >
                <List.Item.Meta
                  avatar={isImageFile(item.file_name) ? (
                    <SafeImage
                      src={toUploadsRelativePath(item.file_path)}
                      alt={item.file_name}
                      style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in' }}
                    />
                  ) : undefined}
                  title={(
                    <Space size={6} wrap>
                      <Text delete={status === 'rejected'}>{item.file_name}</Text>
                      {status === 'approved' && <Tag color="success">已通过</Tag>}
                      {status === 'rejected' && <Tag color="error">已退回</Tag>}
                      {status === 'pending' && <Tag>待审核</Tag>}
                      {(item.review_round || 1) > 1 && <Tag color="orange">第 {item.review_round} 轮</Tag>}
                    </Space>
                  )}
                  description={(
                    <>
                      <div>{`${formatFileSize(item.file_size)} ${item.uploader_id || ''} ${item.created_at ? dayjs(item.created_at).format('YYYY-MM-DD HH:mm') : ''}`}</div>
                      {status === 'rejected' && item.review_remark && (
                        <Text type="danger" style={{ fontSize: 12 }}>退回原因：{item.review_remark}</Text>
                      )}
                    </>
                  )}
                />
              </List.Item>
            );
          }}
        />
        {(task?.file_refs || []).length > 0 && (
          <>
            <Divider orientation="left" plain style={{ margin: '12px 0' }}>关联的文件库文件</Divider>
            <List
              size="small"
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
                      </Space>
                    )}
                    description={`${ref.category_name || '未分类'} 关联人 ${ref.created_by || '-'} ${ref.created_at ? dayjs(ref.created_at).format('YYYY-MM-DD HH:mm') : ''}`}
                  />
                </List.Item>
              )}
            />
          </>
        )}
        <Text type="secondary" style={{ fontSize: 12 }}>{TASK_DESIGN_FILE_TIP}</Text>
      </Card>

      { }
      {(task?.material_req_no || task?.purchase_no || task?.purchase_owner
        || (task?.purchase_items || []).length > 0
        || (canPurchase && ['pending_purchase', 'purchasing'].includes(task?.status || ''))) && (
        <Card
          title="采购信息"
          style={{ marginBottom: 16 }}
          extra={canPurchase && ['pending_purchase', 'purchasing'].includes(task?.status || '') ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              请通过「提交采购单 / 采购完成」流程填写
            </Text>
          ) : undefined}
        >
          <Descriptions column={2} size="small" style={{ marginBottom: 12 }}>
            <Descriptions.Item label="物资需求单号">{task?.material_req_no || '-'}</Descriptions.Item>
            <Descriptions.Item label="采购负责人">
              {task?.purchase_owner_name || task?.purchase_owner || '-'}
            </Descriptions.Item>
            <Descriptions.Item label="采购 PR 单号">{task?.pr_no || '-'}</Descriptions.Item>
            <Descriptions.Item label="供应商">{task?.supplier_name || '-'}</Descriptions.Item>
            { }
            <Descriptions.Item label="供应商负责人">{task?.supplier_contact || '-'}</Descriptions.Item>
            <Descriptions.Item label="供应商电话">{task?.supplier_phone || '-'}</Descriptions.Item>
          </Descriptions>
          { }
          <Table<PurchaseItem>
            rowKey={(record) => String(record.id ?? record.item_name)}
            size="small"
            pagination={false}
            columns={purchaseColumns}
            dataSource={task?.purchase_items || []}
            locale={{ emptyText: '尚未填写采购明细' }}
          />
        </Card>
      )}

      { }
      {((task?.install_items || []).length > 0
        || (canInstall && task?.status === 'to_confirm' && task?.need_production)) && (
        <Card
          title="安装结算"
          style={{ marginBottom: 16 }}
          extra={canInstall && (
            <Button size="small" onClick={openEditInstall}>编辑</Button>
          )}
        >
          { }
          <Table<InstallItem>
            rowKey={(record) => String(record.id ?? record.item_name)}
            size="small"
            pagination={false}
            columns={installColumns}
            dataSource={task?.install_items || []}
            locale={{ emptyText: task?.need_production ? '尚未验收（验收时按采购明细逐项填写采购价格）' : '暂无结算记录' }}
          />
          {canSeeAmount && (task?.install_items || []).length > 0 && (
            <Flex justify="flex-end" style={{ marginTop: 12 }}>
              <Text strong>合计：￥{Number(task?.install_total || 0).toFixed(2)}</Text>
            </Flex>
          )}
          {!canSeeAmount && (task?.install_items || []).length > 0 && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              单价与总价仅品牌部（具备「查看金额」权限的角色）可见。
            </Text>
          )}
        </Card>
      )}

      { }
      {acceptanceImages.length > 0 && (
        <Card
          title={`验收图片（${acceptanceImages.length}）`}
          style={{ marginBottom: 16 }}
        >
          <Flex wrap gap={12}>
            {acceptanceImages.map((img) => (
              <div key={img.id} style={{ width: 132 }}>
                <SafeImage
                  src={toUploadsRelativePath(img.file_path)}
                  alt={img.file_name}
                  style={{ width: 132, height: 96, objectFit: 'cover', borderRadius: 6 }}
                  wrapperStyle={{ width: 132, height: 96 }}
                />
                <Flex justify="space-between" align="center" style={{ marginTop: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12, maxWidth: 96 }} ellipsis={{ tooltip: img.file_name }}>
                    {img.file_name}
                  </Text>
                  <Popconfirm title="删除该图片？" onConfirm={() => handleDeleteAttachment(img)}>
                    <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Flex>
              </div>
            ))}
          </Flex>
        </Card>
      )}

      { }
      {reviewShots.length > 0 && (
        <Card
          title={`审核文件（${reviewShots.length}）`}
          style={{ marginTop: 16 }}
        >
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
                  { }
                  {task?.status === 'reviewing' && (
                    <Popconfirm title="删除该审核文件？" onConfirm={() => handleDeleteAttachment(shot)}>
                      <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  )}
                </Flex>
              </div>
            ))}
          </Flex>
        </Card>
      )}

      { }
      <TaskFilePicker
        open={pickerOpen}
        excludeIds={(task?.file_refs || []).map((ref) => ref.file_id)}
        confirmLoading={linking}
        onCancel={() => setPickerOpen(false)}
        onOk={handleLinkFiles}
      />

      { }
      <Card title="流转轨迹" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {(task?.timeline || []).map((item, index) => {
            const isCancelled = item.to_status === 'cancelled';
            const isCompleted = item.to_status === 'installed';
            const color = isCancelled ? '#ff4d4f' : isCompleted ? '#52c41a' : '#1677ff';
            return (
              <Card
                key={item.id}
                size="small"
                style={{
                  width: 240,
                  borderLeft: `3px solid ${color}`,
                  background: isCancelled ? '#fff2f0' : isCompleted ? '#f6ffed' : '#f0f5ff',
                }}
              >
                <Flex vertical gap={4}>
                  <Flex align="center" gap={8}>
                    <div
                      style={{
                        width: 22, height: 22, borderRadius: '50%', background: color,
                        color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 12, fontWeight: 600, flexShrink: 0,
                      }}
                    >
                      {index + 1}
                    </div>
                    <Text strong style={{ fontSize: 13 }}>
                      {item.from_status_label
                        ? `${item.from_status_label} → ${item.to_status_label}`
                        : `任务创建（${item.to_status_label}）`}
                    </Text>
                  </Flex>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {item.operator_name || item.operator_id || '-'}
                    {item.created_at ? ` ${dayjs(item.created_at).format('YYYY-MM-DD HH:mm')}` : ''}
                  </Text>
                  {item.remark && (
                    <Text style={{ fontSize: 12 }} type="secondary">说明：{item.remark}</Text>
                  )}
                </Flex>
              </Card>
            );
          })}
          {(task?.timeline || []).length === 0 && (
            <Text type="secondary">暂无流转记录</Text>
          )}
        </div>
      </Card>

      <Modal
        open={modalMode !== null}
        title={modalTitle}
        onCancel={closeModal}
        onOk={handleModalOk}
        confirmLoading={submitting}
        width={showPurchaseForm || showInstallForm || modalMode === 'review' ? 860 : 520}
        okButtonProps={{ disabled: showInstallForm && !task?.purchase_items?.length }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          { }
          {modalMode === 'review' && isApplicant && (
            <p className="section__note" style={{ marginTop: 0 }}>
              申请人审核无需上传审核文件。全部通过后需求进入「{task?.need_production ? '待采购' : '待确认'}」；
              有任一份退回则流转到「需修改」，退回原因会随站内信发给设计师。
            </p>
          )}

          { }
          {((modalMode === 'flow' && targetStatus !== 'installed') || modalMode === 'review') && (
            <Form.Item
              name="remark"
              label={
                targetStatus === 'cancelled' ? '作废原因（必填）'
                : targetStatus === 'revising' ? '修改意见（必填）'
                : '备注'
              }
              rules={
                (targetStatus === 'cancelled' || targetStatus === 'revising')
                  ? [{ required: true, message: targetStatus === 'cancelled' ? '请填写作废原因' : '请填写修改意见' }]
                  : []
              }
            >
              <Input.TextArea
                rows={2}
                placeholder={
                  targetStatus === 'cancelled' ? '如：OA 流程取消'
                  : targetStatus === 'revising' ? '如：颜色需要调整为品牌蓝'
                  : '如：加急，先出图'
                }
              />
            </Form.Item>
          )}

          { }
          {modalMode === 'review' && (
            <>
              {pendingDesignFiles.length > 0 ? (
                <>
                  <Divider orientation="left" plain>
                    设计文件审核（{pendingDesignFiles.length} 个）
                  </Divider>
                  <Flex justify="space-between" align="center" style={{ marginBottom: 8 }} wrap gap={8}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      逐份判定；选择「退回」必须填写原因。已通过的设计文件会进入文件管理。
                    </Text>
                    <Button size="small" onClick={approveAllFiles}>全部通过</Button>
                  </Flex>
                  <div style={{ width: '100%', overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 620, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 13 }}>
                      <colgroup>
                        <col style={{ width: 40 }} />
                        <col />
                        <col style={{ width: 150 }} />
                        <col style={{ width: 220 }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th style={{ padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillAlter, textAlign: 'center', fontWeight: 500 }}>#</th>
                          <th style={{ padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillAlter, textAlign: 'left', fontWeight: 500 }}>设计文件</th>
                          <th style={{ padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillAlter, textAlign: 'left', fontWeight: 500 }}>判定</th>
                          <th style={{ padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillAlter, textAlign: 'left', fontWeight: 500 }}>退回原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pendingDesignFiles.map((file, index) => {
                          const decision = fileDecisions[file.id] || { result: 'approved', remark: '' };
                          const cell: React.CSSProperties = {
                            padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`, verticalAlign: 'middle',
                          };
                          return (
                            <tr key={file.id}>
                              <td style={{ ...cell, textAlign: 'center' }}>{index + 1}</td>
                              <td style={cell}>
                                <div style={{ wordBreak: 'break-word' }}>{file.file_name}</div>
                              </td>
                              <td style={cell}>
                                <Radio.Group
                                  size="small"
                                  value={decision.result}
                                  onChange={(event) => setFileDecisions((prev) => ({
                                    ...prev,
                                    [file.id]: { ...decision, result: event.target.value },
                                  }))}
                                >
                                  <Radio value="approved">通过</Radio>
                                  <Radio value="rejected">退回</Radio>
                                </Radio.Group>
                              </td>
                              <td style={cell}>
                                <Input
                                  size="small"
                                  value={decision.remark}
                                  disabled={decision.result !== 'rejected'}
                                  placeholder={decision.result === 'rejected' ? '必填' : '—'}
                                  onChange={(event) => setFileDecisions((prev) => ({
                                    ...prev,
                                    [file.id]: { ...decision, remark: event.target.value },
                                  }))}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Text strong>
                      {Object.values(fileDecisions).some((item) => item.result === 'rejected')
                        ? '审核结果：部分退回 → 流转到「需修改」'
                        : '审核结果：全部通过 → 进入下一环节'}
                    </Text>
                  </div>
                </>
              ) : (
                <Form.Item label="审核结果" required>
                  <Radio.Group value={overallResult} onChange={(event) => setOverallResult(event.target.value)}>
                    <Radio value="approved">审核通过</Radio>
                    <Radio value="rejected">退回修改</Radio>
                  </Radio.Group>
                </Form.Item>
              )}
            </>
          )}

          { }
          {((modalMode === 'review' && !isApplicant)
            || (modalMode === 'flow' && task?.status === 'reviewing'
              && ['pending_purchase', 'to_confirm', 'revising'].includes(targetStatus || ''))) && (
            <>
              <Divider orientation="left" plain>审核文件（必填）</Divider>
              <Upload
                accept="image/jpeg,image/png,image/webp"
                listType="picture-card"
                multiple
                fileList={reviewShotFiles}
                beforeUpload={(file) => {
                  if (reviewShotFiles.length >= 5) {
                    message.warning('最多上传 5 张审核文件');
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
                    <div style={{ marginTop: 4 }}>上传审核文件</div>
                  </div>
                )}
              </Upload>
              <Text type="secondary" style={{ fontSize: 12 }}>
                必填：请上传审核确认截图或审核意见（JPG / PNG / WebP，最多 5 张）。
              </Text>
            </>
          )}

          {showPurchaseForm && (
            <>
              <Divider orientation="left" plain>采购信息</Divider>
              <Row gutter={12}>
                <Col xs={24} md={12}>
                  { }
                  <Form.Item name="material_req_no" label="物资需求单号" rules={[{ required: modalMode === 'flow', message: '请填写物资需求单号' }]}>
                    <Input placeholder="如 WZ-2026-001" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="purchase_owner"
                    label="采购负责人"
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

          { }
          {showConfirmForm && (
            <>
              <Divider orientation="left" plain>采购信息</Divider>
              <Row gutter={12}>
                <Col xs={24} md={12}>
                  <Form.Item name="pr_no" label="采购 PR 单号">
                    <Input placeholder="如 PR-2026-001（可选）" maxLength={64} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item name="supplier_name" label="供应商">
                    <Select
                      allowClear showSearch
                      placeholder="选择供应商（可选）"
                      optionFilterProp="label"
                      options={supplierOptions}
                      notFoundContent="暂无供应商"
                    />
                  </Form.Item>
                </Col>
              </Row>
            </>
          )}

          {showInstallForm && (
            <>
              <Divider orientation="left" plain>验收明细（安装结算）</Divider>
              {renderInstallForm()}
              <Text type="secondary" style={{ fontSize: 12 }}>
                条目沿用下单采购时的采购明细：数量默认带出采购数量、可直接点击修改（按实际安装量结算），
                再逐行填写采购价格；金额按「采购价格 × 数量」自动计算并合计。
                金额字段仅具备「查看金额」权限的角色可见。每个项目可选上传验收图片。
              </Text>
              { }
              <Form.Item name="remark" label="备注" style={{ marginTop: 12 }}>
                <Input.TextArea rows={2} placeholder="如：安装过程中发现的问题或补充说明（可选）" maxLength={500} />
              </Form.Item>
            </>
          )}
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default TaskDetail;
