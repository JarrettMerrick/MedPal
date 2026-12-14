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
// [新增 2026-10-17] 附件缩略图与图片预览
import { isImageFile, toUploadsRelativePath } from '../../utils/imageUtils';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PersonName from '../../components/PersonName';
import PageHeader from '../../components/PageHeader';
// [新增 2026-09-30] 从文件库关联设计文件（与"上传新附件"互补）
import TaskFilePicker, { type PickedFile } from '../../components/TaskFilePicker';
import { getErrorMessage } from '../../utils/format';
// [新增 2026-11-04] 附件分片上传（断点续传 + 全局进度弹窗）
import { uploadTaskAttachmentChunked } from '../../utils/chunkedUpload';
import { useUploadProgress } from '../../contexts/UploadProgressContext';
// [新增 2026-11-03] 供应商候选：从系统供应商中选取
import { getActiveSuppliers } from '../../api/signage-settings';

const { Text, Paragraph } = Typography;

// [调整 2026-11-04] 采购信息不再有独立编辑弹窗，只在状态流转时填写
// [新增 2026-11-04] review：统一审核弹窗（逐份判定设计文件 + 审核文件上传）
type ModalMode = 'flow' | 'install' | 'review';

/** 设计文件判定：approved 通过 / rejected 退回 */
interface FileDecision {
  result: 'approved' | 'rejected';
  remark: string;
}

/**
 * [修复 2026-11-04] 从上传控件的待传列表里取出原始 File。
 *
 * 背景：beforeUpload 返回 false 时，我们手动把 **原始 File**（RcFile）放进 state，
 * 而不是 antd 包装后的 UploadFile。此前统一用 `item.originFileObj` 取值，
 * 但该字段只存在于 antd 生成的列表项上，对原始 File 恒为 undefined，
 * 于是循环里全部 continue —— 表现就是"明明选了文件，提交却提示要上传审核文件"。
 * 这里兼容两种形态，避免再次踩坑。
 */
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
  // [调整 2026-11-04] 增加 modal：提交审核前需要二次确认（无设计文件时）
  const { message, modal } = App.useApp();
  const [form] = Form.useForm();

  const [task, setTask] = useState<DesignTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalMode, setModalMode] = useState<ModalMode | null>(null);
  const [targetStatus, setTargetStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // [新增 2026-10-17] 采购负责人候选：只包含拥有「采购职能」角色的账号
  const [purchaserOptions, setPurchaserOptions] = useState<{ value: string; label: string }[]>([]);
  // [新增 2026-11-03] 供应商候选：从系统供应商中选取
  const [supplierOptions, setSupplierOptions] = useState<{ value: string; label: string }[]>([]);
  // [新增 2026-09-30] 关联文件库文件（"关联附件"）
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  // [新增 2026-10-20] 提交审核时可选的「审核聊天截图」待上传列表（提交状态成功后统一上传）
  const [reviewShotFiles, setReviewShotFiles] = useState<UploadFile[]>([]);
  // [新增 2026-11-03] 验收时按采购项目逐行上传图片（可选），提交成功后统一上传
  const [installImageFiles, setInstallImageFiles] = useState<Record<number, UploadFile[]>>({});
  // [新增 2026-11-04] 上传进度统一走全局弹窗（见 contexts/UploadProgressContext）
  const { trackUpload } = useUploadProgress();
  // [新增 2026-11-04] 审核弹窗：逐份判定结果 + 无设计文件时的整体结论
  const [fileDecisions, setFileDecisions] = useState<Record<number, FileDecision>>({});
  const [overallResult, setOverallResult] = useState<'approved' | 'rejected'>('approved');

  const canStatus = hasPermission(user, PERM_TASK_STATUS);
  const canPurchase = hasPermission(user, PERM_TASK_PURCHASE);
  const canInstall = hasPermission(user, PERM_TASK_INSTALL);
  const canEdit = hasPermission(user, PERM_TASK_EDIT);
  const canSeeAmount = hasPermission(user, PERM_TASK_VIEW_AMOUNT);
  const isSuper = user?.role === 'admin_manager';
  /**
   * [新增 2026-12-11] 申请人审核：需求由谁发起，谁就有权在「审核中」直接放行设计文件。
   * 判定同时看 applicant_user_id 与成员表（历史数据可能只有其中之一）。
   * [调整 2026-12-11] 申请人与品牌部一样逐份判定（可退回并填原因），区别只在
   * 申请人无需上传审核附件。
   */
  const isApplicant = !!task && !!user && (
    (!!task.applicant_user_id && task.applicant_user_id === user.employee_id)
    || (task.members || []).some(
      (member) => member.member_role === 'applicant' && member.user_id === user.employee_id,
    )
  );
  // [新增 2026-11-04] 品牌部判定：快捷回复是品牌部对外沟通用语，只对内部开放
  // [调整 2026-11-05] 与后端可见性口径统一为角色判定（brand_staff / admin_manager）
  const canUseQuickReply = isTaskManager(user);

  // [新增 2026-11-04] 附件上传按状态与角色收敛（后端同样强校验，前端只做不误导）：
  //   文案附件 —— 仅创建人、且处于「核对文案」阶段可上传/删除；
  //   设计文件 —— 仅处于「设计中」阶段可上传/关联/删除；
  //   审核图片 —— 只在审核通过/退回修改弹窗内上传，详情页不可传。
  //   文案附件 —— 创建人、且「排队 / 核对文案」阶段（排队放行用于录入表单保存后立即上传）；
  const canEditCopyAttachments = !!task
    && ['queued', 'copy_check'].includes(task.status)
    && task.creator_user_id === user?.employee_id;
  const canEditDesignFiles = task?.status === 'designing';
  // [新增 2026-10-20] 审核聊天截图与普通附件分开：截图单独成块，普通附件列表不再混入
  // [调整 2026-11-03] 验收图片同样单独归类，不混入文案附件
  const reviewShots = (task?.attachments || []).filter((item) => item.purpose === 'review_shot');
  const acceptanceImages = (task?.attachments || []).filter((item) => item.purpose === 'acceptance_image');
  const normalAttachments = (task?.attachments || []).filter(
    (item) => item.purpose !== 'review_shot' && item.purpose !== 'acceptance_image',
  );
  // [新增 2026-11-04] 设计文件及其待审核子集（逐份审核用）
  const designFiles = normalAttachments.filter((a) => a.purpose === 'design_file');
  const pendingDesignFiles = designFiles.filter((a) => (a.review_status || 'pending') === 'pending');
  const designSummary = task?.design_file_summary;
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

  // [新增 2026-11-03] 供应商候选：采购完成时拉取
  const loadSupplierOptions = () => {
    getActiveSuppliers()
      .then((list) => setSupplierOptions(list.map((item) => ({ value: item.name, label: item.name }))))
      .catch(() => setSupplierOptions([]));
  };

  /**
   * [新增 2026-11-04] 提交审核前检查设计文件。
   * 现场规则：没有待审核设计文件时仍允许提交，但必须先确认
   * （避免"忘了传稿就直接送审"，也覆盖"文件被退回后未重传又再次提交"的情形）。
   */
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

  /** 打开状态流转弹窗：采购/结算随目标状态一并填写 */
  const openFlow = (status: string) => {
    // [新增 2026-11-04] 提交审核（设计中 → 待审核）先做设计文件检查
    if (status === 'reviewing') {
      confirmSubmitReview(() => doOpenFlow(status));
      return;
    }
    doOpenFlow(status);
  };

  const doOpenFlow = (status: string) => {
    setTargetStatus(status);
    setModalMode('flow');
    // [新增 2026-10-17] 进入采购环节时才拉取采购负责人候选
    if (status === 'purchasing') loadPurchaserOptions();
    // [新增 2026-11-03] 采购完成时拉取供应商候选
    if (status === 'to_confirm') loadSupplierOptions();
    // [新增 2026-10-20] 切换流转目标时清空上一轮选中的审核截图
    setReviewShotFiles([]);
    // [新增 2026-11-03] 清空上一轮验收图片
    setInstallImageFiles({});
    form.resetFields();
    form.setFieldsValue({
      material_req_no: task?.material_req_no || undefined,
      purchase_owner: task?.purchase_owner || undefined,
      purchase_items: task?.purchase_items?.length ? task.purchase_items : [{ item_name: '' }],
      install_items: buildInstallRows(task),
      // [新增 2026-11-03] 采购完成时预填已有的 PR 单号与供应商
      pr_no: task?.pr_no || undefined,
      supplier_name: task?.supplier_name || undefined,
    });
  };

  /**
   * [新增 2026-11-04] 打开统一审核弹窗。
   * 默认全部通过（最常见场景），审核人只需把要退回的行改成「退回」并填原因。
   */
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

  /** 全部通过：把未判定的行一键置为通过（保留已填的退回项） */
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

  // [调整 2026-11-04] 采购信息只允许在「提交采购单 / 采购完成」弹窗内填写，
  // 详情页不再提供独立编辑入口（原有 openEditPurchase 已移除，后端 PUT /purchase 同步禁用）。
  const openEditInstall = () => {
    setModalMode('install');
    form.resetFields();
    form.setFieldsValue({ install_items: buildInstallRows(task) });
  };

  const closeModal = () => {
    setModalMode(null);
    setTargetStatus(null);
    setReviewShotFiles([]);
    // [新增 2026-11-04] 复位审核弹窗状态
    setFileDecisions({});
    setOverallResult('approved');
    form.resetFields();
  };

  const handleModalOk = async () => {
    // [调整 2026-12-11] 申请人审核：不需要审核附件，但与品牌部一样逐份判定设计文件；
    // 全部通过 → 进入下一环节，有退回 → 流转到「需修改」并把退回原因发给设计师。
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
      // 缺少退回原因时直接拦下（后端同样校验，前端先给出可定位提示）
      if (rejectedRows.some((row) => !row.remark)) {
        message.warning('请为被退回的设计文件填写退回原因');
        return;
      }
      // 没有待审设计文件时沿用「审核结果」单选（与品牌部口径一致）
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
      // [调整 2026-11-04] 采购信息不再支持详情页独立保存，只能随状态流转提交
      if (modalMode === 'install') {
        // [调整 2026-10-17] 行由采购明细生成，只提交已填写的采购价格
        await saveInstall(taskId, (values.install_items || []).filter(
          (row: InstallItem) => row?.unit_price !== null && row?.unit_price !== undefined,
        ));
        message.success('安装结算已保存');
      } else if (modalMode === 'review') {
        // [新增 2026-11-04] 统一审核：先上传审核文件（状态仍为待审核），再提交判定 + 流转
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
        // 缺少退回原因时直接拦下（后端同样校验，前端先给出可定位提示）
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
        // [新增 2026-11-04] 审核类流转（审核通过 / 退回修改）审核文件必填，
        // 且必须在状态仍为「待审核」时上传（后端据此校验），因此先传文件再改状态。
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
        // [新增 2026-11-03] 验收确认后上传各项目的验收图片（可选）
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

  /**
   * [新增 2026-11-04] 统一的分片上传入口：断点续传 + 全局进度弹窗 + 成功后刷新。
   * 失败时抛错由调用方提示，进度弹窗自行收尾。
   */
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

  // [新增 2026-11-03] 设计文件上传（purpose='design_file'，与文案附件分开）
  // [调整 2026-11-04] 设计源文件上限放宽到 300MB（前端先拦，后端再校验）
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

  // [移除 2026-11-30] handleToggleExternalVisible：MFRP 外网协作站下线，附件外发标记已移除。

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
          description="验收明细沿用下单采购时的条目：请先在「采购信息」中填写物资需求单号、负责人与采购明细，再回来验收。"
        />
      );
    }
    // [调整 2026-11-04] 验收明细改为标准表格：tableLayout=fixed + colgroup 固定列宽，
    // 保证表头与数据行严格对齐；边框用 borderCollapse 合并，避免双线/错位。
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

  // [调整 2026-11-04] 采购信息只在「提交采购单」流转弹窗内填写
  const showPurchaseForm = modalMode === 'flow' && targetStatus === 'purchasing';
  // [新增 2026-11-03] 采购完成（purchasing → to_confirm）时填写 PR 单号与供应商
  const showConfirmForm = modalMode === 'flow' && targetStatus === 'to_confirm' && !!task?.need_production;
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
            {/* [移除 2026-11-30] 「MFRP共享」开关：MFRP 外网协作站已下线 */}
            <Button icon={<ReloadOutlined />} onClick={reload} loading={loading}>刷新</Button>
            {canEdit && (
              <Button icon={<EditOutlined />} onClick={() => navigate(`/tasks/edit/${taskId}`)}>编辑</Button>
            )}
            {/* [调整 2026-11-04] 待审核阶段：统一走「审核」弹窗，逐份判定设计文件，
                结果自动决定是「审核通过」还是「退回修改」；不再拆成两个按钮。
                [调整 2026-12-11] 申请人同样可见「审核」：判定方式相同，仅无需审核附件 */}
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
            {/* [调整 2026-10-17] 主流程按钮：只给出状态机里的"下一步"，
                不再提供任意跳转的下拉，避免绕过流程（如从设计直接到任务完成）。 */}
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
            {/* [新增 2026-11-03] 快捷回复复制：一键复制进度通知文案
                [调整 2026-11-04] 仅品牌部（任务管理者）可见 */}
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
            {/* [调整 2026-11-03] 作废/删除已移至编辑页，详情页只保留流程推进 */}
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
            {/* [调整 2026-11-03] 删除入口已移至编辑页 */}
          </Space>
        }
      />

      {/* [调整 2026-11-04] 上传进度改为全局弹窗展示（见 contexts/UploadProgressContext） */}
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
          /* [调整 2026-12-11] 带边框表格 → 无边框两列：标签用弱化色，值靠排版对齐，
             去掉满屏格子线；2 列而非 3 列是因为「需求时间 + 剩余工作日」这类长值
             在 1/3 宽度下会折成两行，把行高撑乱。字段与顺序未变 */
          <Descriptions
            column={2}
            size="small"
            colon={false}
            labelStyle={{ color: 'var(--text-3)', marginInlineEnd: 16 }}
          >
            {/* [调整 2026-11-04] 需求类型（标识标牌 / 平面设计 / 视频拍摄 / 文案发表） */}
            <Descriptions.Item label="需求类型">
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
              <PersonName name={task.applicant_name} employeeId={task.applicant_user_id} />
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

      {/* [改造 2026-11-03] 附件分类：文案附件 + 设计文件，置于采购信息上方 */}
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
                // [移除 2026-11-30] 「外发」开关：MFRP 外网协作站已下线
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
            {/* [新增 2026-11-04] 审核汇总：共 N · 通过 X · 退回 Y · 待审 Z */}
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
            // [新增 2026-11-04] 已通过的文件是定稿，永久锁定（后端同样拒绝删除）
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

      {/* [改造 2026-11-03] 采购信息：无数据时不显示（但在采购流程中时保留入口） */}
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
            {/* [新增 2026-11-03] 供应商联系人 + 电话（选供应商时快照） */}
            <Descriptions.Item label="供应商负责人">{task?.supplier_contact || '-'}</Descriptions.Item>
            <Descriptions.Item label="供应商电话">{task?.supplier_phone || '-'}</Descriptions.Item>
          </Descriptions>
          {/* [修复 2026-11-04] antd 已废弃 rowKey 的 index 参数：改用后端返回的明细 ID */}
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

      {/* [改造 2026-11-03] 安装结算：无数据时不显示；无需制作的需求免填价格 */}
      {((task?.install_items || []).length > 0
        || (canInstall && task?.status === 'to_confirm' && task?.need_production)) && (
        <Card
          title="安装结算"
          style={{ marginBottom: 16 }}
          extra={canInstall && (
            <Button size="small" onClick={openEditInstall}>编辑</Button>
          )}
        >
          {/* [修复 2026-11-04] antd 已废弃 rowKey 的 index 参数：改用后端返回的明细 ID */}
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

      {/* [新增 2026-11-03] 验收图片：有图才展示 */}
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

      {/* [调整 2026-11-04] 审核图片只在「审核通过 / 退回修改」弹窗内上传，详情页仅展示；
          未产生审核结果前不展示该卡片，避免出现无处可传的空区块。 */}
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
                  {/* [新增 2026-11-04] 审核文件是审核结论的依据，仅在「待审核」阶段可删除 */}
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

      {/* 选择要关联的文件库文件（已关联的置灰，避免重复选择） */}
      <TaskFilePicker
        open={pickerOpen}
        excludeIds={(task?.file_refs || []).map((ref) => ref.file_id)}
        confirmLoading={linking}
        onCancel={() => setPickerOpen(false)}
        onOk={handleLinkFiles}
      />

      {/* [改造 2026-11-03] 流转轨迹：大卡片内小卡片横向蛇形排列 */}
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
        // [调整 2026-10-17] 验收没有采购明细可依赖时不允许提交
        okButtonProps={{ disabled: showInstallForm && !task?.purchase_items?.length }}
        // [修复 2026-10-20] antd 5.25+ 用 destroyOnHidden 取代已废弃的 destroyOnHidden
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          {/* [调整 2026-12-11] 申请人审核：无需上传审核文件，判定方式与品牌部一致（逐份）；
              全部通过 → 进入下一环节，有退回 → 流转到「需修改」 */}
          {modalMode === 'review' && isApplicant && (
            <p className="section__note" style={{ marginTop: 0 }}>
              申请人审核无需上传审核文件。全部通过后需求进入「{task?.need_production ? '待采购' : '待确认'}」；
              有任一份退回则流转到「需修改」，退回原因会随站内信发给设计师。
            </p>
          )}

          {/* [调整 2026-12-11] 备注字段：申请人审核同样需要（退回时作为修改意见随站内信发出）；
              验收时移到价格明细下方，其余流程保持顶部 */}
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

          {/* [调整 2026-12-11] 统一审核弹窗：设计文件逐份判定（全部通过 → 审核通过；
              有任一份退回 → 流转到「需修改」）。申请人与品牌部共用，区别只在审核附件 */}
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

          {/* [改造 2026-11-04] 审核类流转（审核通过 / 退回修改）必须上传审核文件；
              只在此弹窗内上传，详情页不提供入口。 */}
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
                  {/* [调整 2026-11-03] 「采购单号」改为「物资需求单号」，与采购信息卡片同号 */}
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

          {/* [新增 2026-11-03] 采购完成：填写 PR 单号与供应商（可选） */}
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
              {/* [新增 2026-11-03] 备注放在价格明细下方 */}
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
