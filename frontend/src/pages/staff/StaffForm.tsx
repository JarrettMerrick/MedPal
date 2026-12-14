

import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { Form, Input, Select, Button, Alert, Typography, Row, Col, App, Flex, theme } from 'antd';

const { useToken } = theme;
import { getStaff, createStaff, updateStaff } from '../../api/staff';
import { getDepartmentsByCategory } from '../../api/departments';
import { getCards, deleteCard } from '../../api/staff-cards';
import { WORK_TYPE_OPTIONS, WORK_TYPE_LABELS, WORK_TYPE_DEPT_CATEGORY, TITLE_OPTIONS_BY_WORK_TYPE } from '../../types/staff';
import type { StaffCard } from '../../types/staff-card';
import PhotoUpload from '../../components/PhotoUpload';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission, PERM_CARD_UPLOAD, PERM_STAFF_EDIT, PERM_STAFF_PHOTO_UPLOAD } from '../../utils/permissions';
import { getErrorMessage } from '../../utils/format';

const { TextArea } = Input;
const { Text } = Typography;

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token } = useToken();
  return (
    <Text strong style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, margin: '28px 0 16px' }}>
      <span style={{ width: 4, height: 14, borderRadius: 2, background: token.colorPrimary }} />
      {children}
    </Text>
  );
};

const StaffForm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id && id !== 'new';
  const { user } = useAuth();
  const { message } = App.useApp();
  const { token } = useToken();

  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;

  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [departments, setDepartments] = useState<{ id: number; name: string; category: string }[]>([]);
  const [cardData, setCardData] = useState<StaffCard | null>(null);
  const [initialFrontPhoto, setInitialFrontPhoto] = useState<string>('');
  const [initialSidePhoto, setInitialSidePhoto] = useState<string>('');

  const canManageCard = hasPermission(user, PERM_CARD_UPLOAD);

  const workType = Form.useWatch('work_type', form);
  const employeeId = Form.useWatch('employee_id', form);
  const frontPhoto = Form.useWatch('front_photo', form);
  const sidePhoto = Form.useWatch('side_photo', form);
  const deptCategory = WORK_TYPE_DEPT_CATEGORY[workType] || '';
  const titleOptions = workType ? TITLE_OPTIONS_BY_WORK_TYPE[workType] || [] : [];
  const showAdvancedFields = workType === 'doctor' || workType === 'technician';
  const isNurse = workType === 'nurse';
  const isAdmin = workType === 'admin';

  const isSelf = !!user && !!employeeId && employeeId === user.employee_id;
  const canUploadPhoto = isSelf || hasPermission(user, PERM_STAFF_PHOTO_UPLOAD);
  const canDeletePhoto = isSelf || hasPermission(user, PERM_STAFF_EDIT);

  const allowedWorkTypes = user?.work_type_scope === 'all'
    ? null
    : new Set((user?.work_type_scope || '').split(',').filter(Boolean));
  const workTypeOptions = WORK_TYPE_OPTIONS.map((opt) => ({
    ...opt,
    disabled: allowedWorkTypes !== null && !allowedWorkTypes.has(opt.value),
  }));

  const isDeptScopeAll = !user || user.department_scope === 'all';
  const allowedDeptNames = new Set(user?.managed_departments || []);
  const deptOptions = departments.map((d) => ({
    value: d.name,
    label: d.name,
    disabled: !isDeptScopeAll && !allowedDeptNames.has(d.name),
  }));

  useEffect(() => {
    if (!workType) {
      setDepartments([]);
      return;
    }
    const expectedCategory = deptCategory; 
    getDepartmentsByCategory('').then((all) => {
      const valid = all.filter((d) => {
        if (d.allowed_work_types) {
          const allowed = d.allowed_work_types.split(',').map((s) => s.trim()).filter(Boolean);
          return allowed.includes(workType);
        }
        return d.category === expectedCategory;
      });
      setDepartments(valid);
    });
  }, [workType, deptCategory]);

  useEffect(() => {
    if (isEdit && id) {
      getStaff(id).then((data) => {
        form.setFieldsValue({
          employee_id: data.employee_id,
          name: data.name,
          work_type: data.work_type,
          education: data.education || '',
          title: data.title || '',
          department: data.department || '',
          position: data.position || '',
          expertise_short: data.expertise_short || '',
          expertise_standard: data.expertise_standard || '',
          social_appointments: data.social_appointments || '',
          honors: data.honors || '',
          remarks: data.remarks || '',
          front_photo: data.front_photo || '',
          side_photo: data.side_photo || '',
        });
        setInitialFrontPhoto(data.front_photo || '');
        setInitialSidePhoto(data.side_photo || '');
      });
      getCards({ entity_id: id, page_size: 1 }).then((data) => {
        if (data.items.length > 0) setCardData(data.items[0]);
      }).catch(() => {});
    }
  }, [id, isEdit, form]);

  const handleWorkTypeChange = (newType: string) => {
    form.setFieldsValue({ work_type: newType, department: undefined, title: undefined });
    setError('');
  };

  const handleSubmit = async (values: Record<string, unknown>) => {
    setError('');
    setLoading(true);
    try {
      if (isEdit && id) {
        const data = Object.fromEntries(
          Object.entries(values).map(([key, v]) => [
            key,
            key === 'front_photo' || key === 'side_photo' ? (v || undefined) : (!v && key !== 'work_type' && key !== 'department' ? null : v),
          ])
        );
        if ((data.front_photo || undefined) === (initialFrontPhoto || undefined)) {
          delete (data as Record<string, unknown>).front_photo;
        }
        if ((data.side_photo || undefined) === (initialSidePhoto || undefined)) {
          delete (data as Record<string, unknown>).side_photo;
        }
        await updateStaff(id, data as Parameters<typeof updateStaff>[1]);
      } else {
        await createStaff(values as Parameters<typeof createStaff>[0]);
      }
      message.success(isEdit ? '修改成功' : '创建成功');
      navigate(returnTo || '/staff');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleCardDelete = async () => {
    if (!cardData) return;
    try {
      await deleteCard(cardData.id);
      setCardData(null);
    } catch (err) {
      message.error(getErrorMessage(err, '删除卡片失败'));
    }
  };

  return (
    <PageContainer maxWidth={800}>
      <PageHeader
        title={isEdit ? '编辑人员信息' : '新增人员'}
        onBack={() => navigate(returnTo || '/staff')}
      />

      {error && <Alert message={error} type="error" showIcon closable onClose={() => setError('')} style={{ marginBottom: 16 }} />}

      <Form form={form} layout="vertical" onFinish={handleSubmit} initialValues={{}}>
        { }
        <SectionTitle>基本信息</SectionTitle>
        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item
              name="employee_id"
              label="工号"
              rules={[
                { required: true, message: '请输入工号' },
                { pattern: /^\d{6}$/, message: '请填写完整6位数工号' },
              ]}
            >
              <Input disabled={isEdit} maxLength={6} placeholder="请输入6位数字工号" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="name" label="姓名" rules={[{ required: true, message: '请输入姓名' }]}>
              <Input placeholder="请输入姓名" />
            </Form.Item>
          </Col>
        </Row>

        { }
        <SectionTitle>岗位信息</SectionTitle>
        <Form.Item name="work_type" label="工种" rules={[{ required: true, message: '请选择工种' }]}>
          <Select placeholder="请选择工种" onChange={handleWorkTypeChange} options={workTypeOptions} />
        </Form.Item>
        <Form.Item
          name="department"
          label={isNurse ? '所属病区' : isAdmin ? '所属部门' : '所属科室'}
          rules={[{ required: true, message: `请选择${isNurse ? '病区' : isAdmin ? '部门' : '科室'}` }]}
        >
          <Select
            placeholder={`请选择${isNurse ? '病区' : isAdmin ? '部门' : '科室'}`}
            options={deptOptions}
            showSearch
          />
        </Form.Item>
        <Text type="secondary" style={{ fontSize: 12, marginTop: -12, display: 'block', marginBottom: 16 }}>
          当前工种「{WORK_TYPE_LABELS[workType] || workType}」仅可选支持该工种的科室（含混合科室配置）
          {allowedWorkTypes !== null && '；灰色选项为当前账号无权新增的工种/科室'}
        </Text>
        <Row gutter={16}>
          { }
          {!isAdmin && (
            <Col xs={24} sm={showAdvancedFields ? 8 : 12}>
              <Form.Item name="title" label="职称">
                <Select placeholder="请选择职称" options={titleOptions.map((t) => ({ value: t, label: t }))} />
              </Form.Item>
            </Col>
          )}
          { }
          {showAdvancedFields && (
            <Col xs={24} sm={8}>
              <Form.Item name="education" label="学历">
                <Select
                  placeholder="请选择学历"
                  options={['博士', '硕士', '本科', '大专', '中专'].map((v) => ({ value: v, label: v }))}
                />
              </Form.Item>
            </Col>
          )}
          { }
          <Col xs={24} sm={isAdmin ? 24 : showAdvancedFields ? 8 : 12}>
            <Form.Item name="position" label="职务">
              <Input placeholder={isNurse ? '如：护士长' : '如：科室主任'} />
            </Form.Item>
          </Col>
        </Row>

        { }
        {isEdit && (
          <>
            <SectionTitle>形象照片</SectionTitle>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item name="front_photo">
                  <PhotoUpload
                    type={workType}
                    employeeId={employeeId}
                    photoType="front"
                    currentPhoto={frontPhoto}
                    label="正面形象照"
                    cropAspect={0.75}
                    disabled={!canUploadPhoto}
                    canDelete={canDeletePhoto}
                    disabledHint="无「照片上传」权限，仅可查看/下载照片；请联系管理员在「角色管理 → 人员管理」中授予"
                    onUploadSuccess={(v) => form.setFieldsValue({ front_photo: v })}
                    onDeleteSuccess={() => form.setFieldsValue({ front_photo: '' })}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item name="side_photo">
                  <PhotoUpload
                    type={workType}
                    employeeId={employeeId}
                    photoType="side"
                    currentPhoto={sidePhoto}
                    label="侧面形象照"
                    cropAspect={0.75}
                    disabled={!canUploadPhoto}
                    canDelete={canDeletePhoto}
                    disabledHint="无「照片上传」权限，仅可查看/下载照片；请联系管理员在「角色管理 → 人员管理」中授予"
                    onUploadSuccess={(v) => form.setFieldsValue({ side_photo: v })}
                    onDeleteSuccess={() => form.setFieldsValue({ side_photo: '' })}
                  />
                </Form.Item>
              </Col>
            </Row>
          </>
        )}

        { }
        {isEdit && canManageCard && (
          <>
            <SectionTitle>工卡照片</SectionTitle>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <Text strong style={{ fontSize: 14 }}>工卡照片</Text>
              {cardData && (
                <Text type={cardData.status === 'confirmed' ? 'success' : cardData.status === 'rejected' ? 'danger' : 'warning'}>
                  {cardData.status === 'confirmed' ? '已确认' : cardData.status === 'rejected' ? '已拒绝' : '待确认'}
                </Text>
              )}
            </div>
            {cardData?.status === 'rejected' && cardData.reject_reason && (
              <Alert message={`拒绝原因：${cardData.reject_reason}`} type="error" style={{ marginBottom: 8 }} />
            )}
            <PhotoUpload
              type={workType}
              employeeId={employeeId}
              photoType="card"
              currentPhoto={cardData?.card_photo || null}
              label="工卡照片"
              onUploadSuccess={() => {
                if (id) getCards({ entity_id: id, page_size: 1 }).then((d) => {
                  if (d.items.length > 0) setCardData(d.items[0]);
                });
              }}
              onDeleteSuccess={handleCardDelete}
            />
          </>
        )}

        { }
        {showAdvancedFields && (
          <>
            <SectionTitle>专业信息</SectionTitle>
            <Form.Item
              name="expertise_short"
              label="专业擅长（短）"
              extra="100 字以内，用于文字排版不能显示太多的地方"
              rules={[{ max: 100, message: '专业擅长（短）不能超过 100 字' }]}
            >
              <TextArea maxLength={100} showCount rows={2} placeholder="如：冠心病介入治疗" />
            </Form.Item>
            <Form.Item name="expertise_standard" label="专业擅长（标准）">
              <TextArea rows={4} placeholder="详细描述专业擅长领域" />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} sm={12}>
                <Form.Item name="social_appointments" label="社会任职">
                  <TextArea rows={3} placeholder="如：XX医学会委员" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12}>
                <Form.Item name="honors" label="获得荣誉">
                  <TextArea rows={3} placeholder="如：XX科技进步奖" />
                </Form.Item>
              </Col>
            </Row>
          </>
        )}

        { }
        <SectionTitle>备注</SectionTitle>
        <Form.Item name="remarks" label="备注" style={{ marginBottom: 0 }}>
          <TextArea rows={2} placeholder="其他需要说明的信息" />
        </Form.Item>

        { }
        <Flex
          justify="flex-end"
          gap={12}
          style={{
            marginTop: 28,
            paddingTop: 20,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            position: 'sticky',
            bottom: 0,
            background: token.colorBgContainer,
          }}
        >
          <Button onClick={() => navigate(returnTo || '/staff')}>取消</Button>
          <Button type="primary" htmlType="submit" loading={loading}>
            {isEdit ? '保存修改' : '创建人员'}
          </Button>
        </Flex>
      </Form>
    </PageContainer>
  );
};

export default StaffForm;
