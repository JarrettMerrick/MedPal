// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 协作需求录入 / 编辑（新增需求）
 *
 * [调整 2026-10-17] 按现场反馈调整录入口径：
 *   - 需求编号可留空：没有 OA 申请时由系统自动生成（REQ-YYYYMMDD-NNN），
 *     编号提交后不可修改（保证与 OA 流程单/流转记录的对应关系与审计链完整）；
 *   - 不再关联设计文件（改由详情页「附件 → 关联设计文件」管理），
 *     改为在本页直接上传「文案附件」（可选）：需求保存成功后自动逐个上传；
 *   - 「计划完成日期」录入项下线（完成时间一律以系统估算为准）；
 *   - 新增「是否需要制作」：勾选后必须填写「制作规格要求」（供制作方报价与施工）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  App, Button, Checkbox, Col, DatePicker, Flex, Form, Image, Input, Modal, Popconfirm,
  Radio, Row, Select, Space, Spin, Typography, Upload,
} from 'antd';
import type { UploadFile } from 'antd';
import { DeleteOutlined, StopOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
// [新增 2026-10-17] 附件选择后按图片/普通文件区分预览能力
import { isImageFile } from '../../utils/imageUtils';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import {
  changeTaskStatus, createTask, deleteTask, getMemberOptions, getOwnerOptions, getTask,
  updateTask,
} from '../../api/tasks';
// [新增 2026-11-04] 附件分片上传（断点续传 + 全局进度弹窗）
import { uploadTaskAttachmentChunked } from '../../utils/chunkedUpload';
import { useUploadProgress } from '../../contexts/UploadProgressContext';
import { useAuth } from '../../contexts/AuthContext';
import { PERM_TASK_DELETE, PERM_TASK_STATUS, hasPermission } from '../../utils/permissions';
import type { MemberOption } from '../../types/task';
// [新增 2026-10-05] 任务类型下拉选项；[新增 2026-10-17] 附件白名单与上限
import {
  TASK_ATTACHMENT_ACCEPT, TASK_ATTACHMENT_MAX_COUNT, TASK_ATTACHMENT_MAX_SIZE_MB,
  TASK_ATTACHMENT_TIP, TASK_TYPE_OPTIONS,
} from '../../constants/taskFields';
import { getErrorMessage } from '../../utils/format';

const { Text } = Typography;
const { TextArea } = Input;

interface FormValues {
  oa_no?: string;
  has_oa?: boolean;
  title: string;
  task_type?: string;
  requirement?: string;
  need_production?: boolean;
  production_spec?: string;
  material_req_no?: string;
  applicant_user_id?: string;
  owner_user_id?: string;
  member_ids?: string[];
  demand_date?: dayjs.Dayjs | null;
  remark?: string;
}

const TaskForm: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { message } = App.useApp();
  const { user } = useAuth();
  // [新增 2026-11-04] 附件上传进度统一走全局弹窗
  const { trackUpload } = useUploadProgress();
  const [form] = Form.useForm<FormValues>();

  const [options, setOptions] = useState<MemberOption[]>([]);
  // [调整 2026-10-05] 项目负责人候选：全部启用账号（不限角色），服务端搜索
  const [ownerOptions, setOwnerOptions] = useState<MemberOption[]>([]);
  const [ownerSearching, setOwnerSearching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [searching, setSearching] = useState(false);
  // [新增 2026-10-17] 文案附件：先收集再随提交上传（需求保存成功后逐个上传，可选）
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  // [新增 2026-10-17] 提交前预览已选图片：文件尚未上传，只能用本地 objectURL 展示，
  // 关闭预览时统一回收，避免长时间编辑表单残留 blob。
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');
  const previewBlobRef = useRef<string | null>(null);
  // [新增 2026-11-03] 编辑页承载「作废 / 删除」操作：需要知道当前状态决定按钮显隐
  const [taskStatus, setTaskStatus] = useState<string>('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const canStatus = hasPermission(user, PERM_TASK_STATUS);
  const canDelete = hasPermission(user, PERM_TASK_DELETE);
  const isTerminal = taskStatus === 'installed' || taskStatus === 'cancelled';

  const closePreview = () => {
    setPreviewOpen(false);
    if (previewBlobRef.current) {
      URL.revokeObjectURL(previewBlobRef.current);
      previewBlobRef.current = null;
    }
  };

  /** 点击附件列表的预览按钮：仅图片可看大图，其余类型交给浏览器下载/打开 */
  const handlePreviewFile = (file: UploadFile) => {
    if (!isImageFile(file.name)) return;
    if (previewBlobRef.current) {
      URL.revokeObjectURL(previewBlobRef.current);
      previewBlobRef.current = null;
    }
    const fileObj = file.originFileObj as File | undefined;
    if (fileObj) {
      const url = URL.createObjectURL(fileObj);
      previewBlobRef.current = url;
      setPreviewSrc(url);
    } else {
      setPreviewSrc(file.url || file.thumbUrl || '');
    }
    setPreviewOpen(true);
  };
  // 「是否需要制作」勾选后展示「制作规格要求」输入框（Form.useWatch 实时联动）
  const needProduction = Form.useWatch('need_production', form);
  // 「无OA申请」勾选后置灰 OA 单号输入框（Form.useWatch 实时联动）
  const hasOa = Form.useWatch('has_oa', form);

  const loadOptions = async (keyword?: string) => {
    setSearching(true);
    try {
      const list = await getMemberOptions(keyword);
      setOptions((prev) => {
        // 编辑态下已选账号可能不在候选前 50 条里，合并保留以免丢失显示名
        const merged = new Map(prev.map((item) => [item.employee_id, item]));
        list.forEach((item) => merged.set(item.employee_id, item));
        return Array.from(merged.values());
      });
    } catch {
      // 候选加载失败不阻塞录入：允许先手工填工号（下方 Select 支持 tags 输入）
    } finally {
      setSearching(false);
    }
  };

  // 负责人候选改为按关键字向服务端查询（候选是全院账号，前端过滤已不适用）
  const loadOwnerOptions = async (keyword?: string) => {
    setOwnerSearching(true);
    try {
      setOwnerOptions(await getOwnerOptions(keyword));
    } catch {
      setOwnerOptions([]);
    } finally {
      setOwnerSearching(false);
    }
  };

  useEffect(() => {
    loadOptions();
    // 负责人候选取不到（无权限/接口异常）时保持空列表，由后端在提交时兜底校验
    loadOwnerOptions();
    // 录入态默认把"项目负责人"填成本人：绝大多数需求就是谁提谁负责，
    // 需要改派时再手动改（后端对未填写的场景同样会兜底为提交人）
    if (!isEdit && user?.employee_id) {
      form.setFieldsValue({ owner_user_id: user.employee_id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isEdit || !id) return;
    setLoading(true);
    getTask(Number(id))
      .then((task) => {
        setTaskStatus(task.status);
        form.setFieldsValue({
          oa_no: task.oa_no,
          has_oa: !!task.has_oa,
          title: task.title,
          task_type: task.task_type || undefined,
          requirement: task.requirement || undefined,
          need_production: !!task.need_production,
          production_spec: task.production_spec || undefined,
          applicant_user_id: task.applicant_user_id || undefined,
          owner_user_id: task.owner_user_id || undefined,
          member_ids: (task.members || []).map((m) => m.user_id),
          demand_date: task.demand_date ? dayjs(task.demand_date) : null,
          remark: task.remark || undefined,
        });
        const extras = (task.members || []).map((m) => ({ employee_id: m.user_id, name: m.name }));
        setOptions((prev) => {
          const merged = new Map(prev.map((item) => [item.employee_id, item]));
          extras.forEach((item) => merged.set(item.employee_id, item));
          return Array.from(merged.values());
        });
        // 当前负责人未必在已加载的候选里（已按关键字过滤过），补进去避免回显成工号
        const ownerId = task.owner_user_id;
        if (ownerId) {
          setOwnerOptions((prev) => {
            if (prev.some((item) => item.employee_id === ownerId)) return prev;
            return [...prev, { employee_id: ownerId, name: task.owner_name || ownerId }];
          });
        }
      })
      .catch((err) => message.error(getErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [id, isEdit, form, message]);

  const handleSubmit = async (values: FormValues) => {
    setSubmitting(true);
    try {
      const files = fileList
        .map((item) => (item.originFileObj || (item as unknown as File)) as File)
        .filter(Boolean);
      const payload = {
        // [调整 2026-10-17] 编号可留空：留空时后端自动生成（无 OA 申请场景）
        oa_no: values.oa_no?.trim() || null,
        has_oa: !!values.has_oa,
        title: values.title.trim(),
        task_type: values.task_type || null,
        requirement: values.requirement || null,
        need_production: !!values.need_production,
        // 不需要制作时规格一律不传（后端也会清空，避免残留误导）
        production_spec: values.need_production ? (values.production_spec || null) : null,
        applicant_user_id: values.applicant_user_id || null,
        owner_user_id: values.owner_user_id || null,
        member_ids: values.member_ids || [],
        demand_date: values.demand_date ? values.demand_date.format('YYYY-MM-DD') : null,
        remark: values.remark || null,
      };

      let taskId = Number(id);
      let reqNo = '';
      if (isEdit && id) {
        await updateTask(Number(id), payload);
      } else {
        const created = await createTask(payload);
        taskId = created.id;
        reqNo = created.oa_no;
      }

      // [新增 2026-10-17] 文案附件：需求保存成功后逐个上传（可选，失败不阻塞保存结果）
      // [调整 2026-11-04] 改为分片上传：断点续传 + 全局进度弹窗
      let failed = 0;
      for (const file of files) {
        try {
          await trackUpload(file.name, (onProgress) => uploadTaskAttachmentChunked({
            taskId, file, purpose: 'attachment', onProgress,
          }));
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) {
        message.warning(`需求已保存，但有 ${failed} 个附件上传失败，可稍后在详情页补充上传`);
      } else if (isEdit) {
        message.success('已保存');
      } else {
        message.success(`需求已提交并生成排期${reqNo ? `（需求编号 ${reqNo}）` : ''}`);
      }
      navigate('/tasks');
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const selectOptions = options.map((item) => ({
    value: item.employee_id,
    label: item.department ? `${item.name}（${item.employee_id} · ${item.department}）` : `${item.name}（${item.employee_id}）`,
  }));

  // [新增 2026-11-03] 作废需求（原详情页入口迁入）
  const handleCancel = async () => {
    const reason = cancelReason.trim();
    if (!reason) {
      message.warning('请填写作废原因');
      return;
    }
    setCancelling(true);
    try {
      await changeTaskStatus(Number(id), 'cancelled', { remark: reason });
      message.success('需求已作废');
      setCancelOpen(false);
      setCancelReason('');
      navigate('/tasks');
    } catch (err) {
      message.error(getErrorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  // [新增 2026-11-03] 删除需求（原详情页入口迁入）
  const handleDelete = async () => {
    try {
      await deleteTask(Number(id));
      message.success('任务已删除');
      navigate('/tasks');
    } catch (err) {
      message.error(getErrorMessage(err));
    }
  };

  return (
    <PageContainer maxWidth={860}>
      <PageHeader
        title={isEdit ? '编辑需求' : '新增需求'}
        onBack={() => navigate(-1)}
      />
      {/* [调整 2026-12-11] Card → panel：表单区改用设计系统面板；加载态改由 Spin 承担 */}
      <Spin spinning={loading}>
        <section className="panel">
          <div className="panel__body">
        <Form<FormValues>
          form={form}
          layout="vertical"
          onFinish={handleSubmit}
          requiredMark="optional"
          disabled={submitting}
        >
          <Row gutter={16}>
            {/* 第一行：OA 单号 + 需求时间 */}
            <Col xs={24} md={12}>
              <Form.Item label="OA 单号" required style={{ marginBottom: 0 }}>
                <Flex gap={8} align="flex-start">
                  <Form.Item
                    name="oa_no"
                    noStyle
                    rules={[
                      { max: 64, message: '不能超过 64 个字符' },
                      {
                        validator: (_, value) => {
                          if (!hasOa && (!value || !value.trim())) {
                            return Promise.reject(new Error('请填写 OA 单号，或勾选「无OA申请」'));
                          }
                          return Promise.resolve();
                        },
                      },
                    ]}
                  >
                    <Input
                      placeholder={isEdit ? undefined : (hasOa ? '无OA，编号自动生成' : 'YYSJ20260101001')}
                      disabled={isEdit || hasOa}
                      maxLength={64}
                      style={{ flex: 1 }}
                    />
                  </Form.Item>
                  <Form.Item name="has_oa" valuePropName="checked" noStyle>
                    <Checkbox
                      disabled={isEdit}
                      onChange={(e) => {
                        if (e.target.checked) form.setFieldsValue({ oa_no: undefined });
                        else form.validateFields(['oa_no']);
                      }}
                    >
                      无OA申请
                    </Checkbox>
                  </Form.Item>
                </Flex>
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="demand_date" label="需求时间">
                <DatePicker style={{ width: '100%' }} placeholder="选择需求时间" />
              </Form.Item>
            </Col>
            {/* 第二行：标题（独占一行） */}
            <Col span={24}>
              <Form.Item
                name="title"
                label="标题"
                rules={[{ required: true, message: '请填写标题' }, { max: 200 }]}
              >
                <Input placeholder="如 门诊楼导视标识设计" maxLength={200} />
              </Form.Item>
            </Col>
            {/* 第三行：申请人 + 负责人 + 关联账号 */}
            <Col xs={24} md={8}>
              <Form.Item
                name="applicant_user_id"
                label="申请人"
                rules={[{ required: true, message: '请选择申请人' }]}
              >
                <Select
                  showSearch placeholder="选择申请人"
                  optionFilterProp="label"
                  loading={searching}
                  onSearch={(value) => loadOptions(value)}
                  options={selectOptions}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="owner_user_id"
                label="负责人"
                rules={[{ required: true, message: '请选择负责人' }]}
              >
                <Select
                  showSearch
                  placeholder="选择负责人"
                  optionFilterProp="label"
                  loading={ownerSearching}
                  onSearch={(value) => loadOwnerOptions(value)}
                  options={ownerOptions.map((item) => ({
                    value: item.employee_id,
                    label: item.department
                      ? `${item.name}（${item.employee_id} · ${item.department}）`
                      : `${item.name}（${item.employee_id}）`,
                  }))}
                  notFoundContent="没有匹配的账号"
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="member_ids" label="关联账号">
                <Select
                  mode="multiple" allowClear showSearch placeholder="选择需要同步查看该需求的账号"
                  optionFilterProp="label"
                  loading={searching}
                  onSearch={(value) => loadOptions(value)}
                  options={selectOptions}
                  maxTagCount="responsive"
                />
              </Form.Item>
            </Col>
            {/* 第四行：需求类型 + 是否需要制作 */}
            <Col xs={24} md={12}>
              <Form.Item name="task_type" label="需求类型">
                <Select allowClear placeholder="选择需求类型" options={TASK_TYPE_OPTIONS} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="need_production"
                label="是否需要制作"
                rules={[{ required: true, message: '请选择是否需要制作' }]}
              >
                <Radio.Group>
                  <Radio value={true}>需要制作</Radio>
                  <Radio value={false}>不需要制作</Radio>
                </Radio.Group>
              </Form.Item>
            </Col>
            {needProduction && (
              <Col span={24}>
                <Form.Item
                  name="production_spec"
                  label="制作规格要求"
                  rules={[{ required: true, message: '请填写制作规格要求' }, { max: 2000, message: '不能超过 2000 个字符' }]}
                >
                  <TextArea
                    rows={3}
                    maxLength={2000}
                    showCount
                    placeholder="如材质、尺寸、工艺、安装要求等。"
                  />
                </Form.Item>
              </Col>
            )}
            <Col span={24}>
              <Form.Item name="requirement" label="需求说明 / 文案内容">
                <TextArea rows={4} maxLength={2000} showCount placeholder="协作需求、文案要点、风格、尺寸要求等" />
              </Form.Item>
            </Col>
            {/* [新增 2026-10-17] 文案附件（可选）：先收集，需求保存成功后自动逐个上传
                [调整 2026-11-04] 仅新增时或「排队 / 核对文案」阶段的编辑可上传
                （后端同口径：进入设计中后文案附件冻结，防止审核前被替换）。 */}
            {(isEdit ? ['queued', 'copy_check'].includes(taskStatus) : true) && (
            <Col span={24}>
              <Form.Item
                label="文案附件"
                extra={(
                  <Text style={{ fontSize: 11 }}>
                    可选：文案稿、参考图等（{TASK_ATTACHMENT_TIP}）；需求保存成功后自动上传
                  </Text>
                )}
              >
                <Upload
                  multiple
                  accept={TASK_ATTACHMENT_ACCEPT}
                  // [新增 2026-10-17] 图片按缩略图列表展示，并在提交前支持点击放大预览
                  listType="picture"
                  onPreview={handlePreviewFile}
                  fileList={fileList}
                  beforeUpload={(file) => {
                    if (file.size > TASK_ATTACHMENT_MAX_SIZE_MB * 1024 * 1024) {
                      message.warning(`${file.name} 超过 ${TASK_ATTACHMENT_MAX_SIZE_MB}MB，已跳过`);
                      return Upload.LIST_IGNORE;
                    }
                    return false; // 阻止自动上传：随表单提交后统一上传
                  }}
                  onChange={({ fileList: next }) => {
                    if (next.length > TASK_ATTACHMENT_MAX_COUNT) {
                      message.warning(`最多选择 ${TASK_ATTACHMENT_MAX_COUNT} 个附件`);
                      setFileList(next.slice(0, TASK_ATTACHMENT_MAX_COUNT));
                    } else {
                      setFileList(next);
                    }
                  }}
                >
                  <Button icon={<UploadOutlined />}>选择文件</Button>
                </Upload>
              </Form.Item>
            </Col>
            )}
            <Col span={24}>
              <Form.Item name="remark" label="备注">
                <TextArea rows={2} maxLength={500} showCount />
              </Form.Item>
            </Col>
          </Row>

          <Space>
            <Button type="primary" htmlType="submit" loading={submitting}>
              {isEdit ? '保存' : '提交需求'}
            </Button>
            <Button onClick={() => navigate(-1)}>取消</Button>
            {/* [新增 2026-11-03] 作废 / 删除：由详情页迁入编辑页 */}
            {isEdit && canStatus && !isTerminal && (
              <Button danger icon={<StopOutlined />} onClick={() => setCancelOpen(true)}>
                作废
              </Button>
            )}
            {isEdit && canDelete && taskStatus !== 'cancelled' && (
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
        </Form>

        {/* [新增 2026-11-03] 作废原因弹窗（由详情页迁入） */}
        <Modal
          open={cancelOpen}
          title="作废需求"
          onCancel={() => { setCancelOpen(false); setCancelReason(''); }}
          onOk={handleCancel}
          confirmLoading={cancelling}
          okText="确认作废"
          okButtonProps={{ danger: true }}
          destroyOnHidden
        >
          <Input.TextArea
            rows={3}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="请填写作废原因（必填），如：OA 流程取消"
            maxLength={500}
            showCount
          />
        </Modal>
        {/* [新增 2026-10-17] 附件大图预览：antd Image 受控模式（自身不渲染，仅承载预览层） */}
        <Image
          style={{ display: 'none' }}
          preview={{
            visible: previewOpen,
            src: previewSrc,
            onVisibleChange: (visible) => { if (!visible) closePreview(); },
          }}
        />
          </div>
        </section>
      </Spin>
    </PageContainer>
  );
};

export default TaskForm;
