
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  App, Button, Checkbox, Col, DatePicker, Flex, Form, Image, Input, Modal, Popconfirm,
  Radio, Row, Select, Space, Spin, Typography, Upload,
} from 'antd';
import type { UploadFile } from 'antd';
import { DeleteOutlined, StopOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { isImageFile } from '../../utils/imageUtils';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import {
  changeTaskStatus, createTask, deleteTask, getMemberOptions, getOwnerOptions, getTask,
  updateTask,
} from '../../api/tasks';
import { uploadTaskAttachmentChunked } from '../../utils/chunkedUpload';
import { useUploadProgress } from '../../contexts/UploadProgressContext';
import { useAuth } from '../../contexts/AuthContext';
import { PERM_TASK_DELETE, PERM_TASK_STATUS, hasPermission } from '../../utils/permissions';
import type { MemberOption } from '../../types/task';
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
  const { trackUpload } = useUploadProgress();
  const [form] = Form.useForm<FormValues>();

  const [options, setOptions] = useState<MemberOption[]>([]);
  const [ownerOptions, setOwnerOptions] = useState<MemberOption[]>([]);
  const [ownerSearching, setOwnerSearching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [searching, setSearching] = useState(false);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');
  const previewBlobRef = useRef<string | null>(null);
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
  const needProduction = Form.useWatch('need_production', form);
  const hasOa = Form.useWatch('has_oa', form);

  const loadOptions = async (keyword?: string) => {
    setSearching(true);
    try {
      const list = await getMemberOptions(keyword);
      setOptions((prev) => {
        const merged = new Map(prev.map((item) => [item.employee_id, item]));
        list.forEach((item) => merged.set(item.employee_id, item));
        return Array.from(merged.values());
      });
    } catch {
    } finally {
      setSearching(false);
    }
  };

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
    loadOwnerOptions();
    if (!isEdit && user?.employee_id) {
      form.setFieldsValue({ owner_user_id: user.employee_id });
    }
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
        oa_no: values.oa_no?.trim() || null,
        has_oa: !!values.has_oa,
        title: values.title.trim(),
        task_type: values.task_type || null,
        requirement: values.requirement || null,
        need_production: !!values.need_production,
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
      { }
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
            { }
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
            { }
            <Col span={24}>
              <Form.Item
                name="title"
                label="标题"
                rules={[{ required: true, message: '请填写标题' }, { max: 200 }]}
              >
                <Input placeholder="如 门诊楼导视标识设计" maxLength={200} />
              </Form.Item>
            </Col>
            { }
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
            { }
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
            { }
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
                  listType="picture"
                  onPreview={handlePreviewFile}
                  fileList={fileList}
                  beforeUpload={(file) => {
                    if (file.size > TASK_ATTACHMENT_MAX_SIZE_MB * 1024 * 1024) {
                      message.warning(`${file.name} 超过 ${TASK_ATTACHMENT_MAX_SIZE_MB}MB，已跳过`);
                      return Upload.LIST_IGNORE;
                    }
                    return false; 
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
            { }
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

        { }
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
        { }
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
