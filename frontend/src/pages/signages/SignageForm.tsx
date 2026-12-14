import React, { useState, useEffect } from 'react';
import { Form, Input, Select, DatePicker, Button, App, Row, Col, Upload, Image, Popconfirm } from 'antd';
import type { UploadProps } from 'antd';
import { useNavigate, useParams } from 'react-router-dom';
import { getSignage, createSignage, updateSignage, uploadSignagePhoto, deleteSignage } from '../../api/signage';
import { campusApi } from '../../api/campus';
import type { Campus, Building, Floor, Area } from '../../types/campus';
import { getActiveSignageCategories, getActiveSuppliers } from '../../api/signage-settings';
import type { SignageCategory, Supplier } from '../../api/signage-settings';
import { getAllDepartments } from '../../api/departments';
import dayjs from 'dayjs';
import { DeleteOutlined, EyeOutlined } from '@ant-design/icons';
import { getOriginalUrl } from '../../utils/imageUtils';
import { floorLabel } from '../../utils/floor';
import StandardFilePicker from '../files/components/StandardFilePicker';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import type { StandardFileOption } from '../../api/designFiles';
import { hasPermission, PERM_SIGNAGE_DELETE, PERM_FILE_VIEW } from '../../utils/permissions';
import { useAuth } from '../../contexts/AuthContext';
import { getSignageStatusLabel } from '../../constants/signageStatus';

const { Option } = Select;
const { TextArea } = Input;

const styles = {
  formLabel: {
    fontSize: 12,
    color: 'var(--text-2)',
    marginBottom: 5,
  },
  requiredMark: {
    color: 'var(--danger)',
  },
  optionalMark: {
    fontSize: 12,
    color: 'var(--text-placeholder)',
  },
  uploadArea: {
    border: '1px dashed var(--line-soft)',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  uploadBox: {
    height: 64,
    border: '1px solid var(--line-soft)',
    background: 'var(--bg-surface)',
    borderRadius: 8,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--text-placeholder)',
    fontSize: 12,
  },
  formInput: {
    height: 34,
    background: 'var(--bg-surface)',
    borderColor: 'var(--line-soft)',
  },
  dashedInput: {
    height: 34,
    background: 'var(--bg-surface)',
    borderColor: 'var(--line-soft)',
    borderStyle: 'dashed',
  },

  helpText: {
    fontSize: 12,
    color: 'var(--text-2)',
    marginTop: 4,
  },
};

interface SignageFormProps {
  recordHistory?: boolean;
}

const SignageForm: React.FC<SignageFormProps> = ({ recordHistory = false }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [form] = Form.useForm();
  const validityType = Form.useWatch('validity_type', form);
  const selectedCategory = Form.useWatch<string>('category', form);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const isEdit = !!id;
  const { message: messageApi } = App.useApp();
  
  const [campuses, setCampuses] = useState<Campus[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [selectedCampusId, setSelectedCampusId] = useState<number | undefined>();
  const [selectedBuildingId, setSelectedBuildingId] = useState<number | undefined>();
  const [selectedFloorId, setSelectedFloorId] = useState<number | undefined>();

  const buildingValue = Form.useWatch<string | undefined>('building', form);
  const isCampusLevel = buildingValue === CAMPUS_LEVEL_VALUE;
  const campusValue = Form.useWatch<string | undefined>('campus', form);
  const campusLabel = campuses.find(c => c.id === selectedCampusId)?.name || campusValue;

  const [areas, setAreas] = useState<Area[]>([]);
  
  const [designPhotoUrl, setDesignPhotoUrl] = useState<string | undefined>();
  const [installationPhotoUrl, setInstallationPhotoUrl] = useState<string | undefined>();
  const [designPreviewOpen, setDesignPreviewOpen] = useState(false);
  const [uploadingDesign, setUploadingDesign] = useState(false);
  const [uploadingInstallation, setUploadingInstallation] = useState(false);
  
  const [localDesignFile, setLocalDesignFile] = useState<File | null>(null);
  const [localInstallationFile, setLocalInstallationFile] = useState<File | null>(null);
  const [designFileId, setDesignFileId] = useState<number | undefined>(undefined);
  const [designFileName, setDesignFileName] = useState<string | undefined>(undefined);
  const [designFileCategoryName, setDesignFileCategoryName] = useState<string | undefined>(undefined);
  const [standardPickerOpen, setStandardPickerOpen] = useState(false);

  useEffect(() => {
    if (!designFileName || !designFileCategoryName || !selectedCategory) return;
    if (designFileCategoryName === selectedCategory) return;
    messageApi.warning(
      `标识分类已改为「${selectedCategory}」，而当前引用的标准设计文件属于「${designFileCategoryName}」；`
      + '保存会被拒绝，请重新选择同分类文件或解除引用。',
    );
  }, [selectedCategory, designFileName, designFileCategoryName, messageApi]);

  const [categories, setCategories] = useState<SignageCategory[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [currentStatus, setCurrentStatus] = useState<string>('normal');
  const [departments, setDepartments] = useState<{ id: number; name: string }[]>([]);

  useEffect(() => {
    campusApi.getAllCampuses()
      .then(setCampuses)
      .catch(() => messageApi.error('获取院区列表失败'));
  }, [messageApi]);

  useEffect(() => {
    getActiveSignageCategories()
      .then(setCategories)
      .catch(() => messageApi.error('获取标识分类列表失败'));
    
    getActiveSuppliers()
      .then(setSuppliers)
      .catch(() => messageApi.error('获取供应商列表失败'));

    getAllDepartments()
      .then((list) => setDepartments(list.map((d) => ({ id: d.id, name: d.name }))))
      .catch(() => messageApi.error('获取科室列表失败'));
  }, [messageApi]);

  useEffect(() => {
    if (selectedCampusId) {
      campusApi.getBuildings(selectedCampusId)
        .then(r => setBuildings(r.items))
        .catch(() => messageApi.error('获取楼栋列表失败'));
      setSelectedBuildingId(undefined);
      setSelectedFloorId(undefined);
      setFloors([]);
    } else {
      setBuildings([]);
      setFloors([]);
    }
  }, [selectedCampusId, messageApi]);

  useEffect(() => {
    if (selectedBuildingId) {
      campusApi.getFloors(selectedBuildingId)
        .then(r => setFloors(r.items))
        .catch(() => messageApi.error('获取楼层列表失败'));
      setSelectedFloorId(undefined);
    } else {
      setFloors([]);
    }
  }, [selectedBuildingId, messageApi]);

  useEffect(() => {
    if (selectedFloorId) {
      campusApi.getAreas(selectedFloorId, 1, 500)
        .then(r => setAreas(r.items))
        .catch(() => messageApi.error('获取区域列表失败'));
    } else {
      setAreas([]);
    }
  }, [selectedFloorId, messageApi]);

  useEffect(() => {
    if (isEdit) {
      setLoading(true);
      getSignage(Number(id))
        .then((data) => {
          form.setFieldsValue({
            ...data,
            area: data.area ? data.area.split(',').map(v => v.trim()).filter(Boolean) : [],
            install_date: data.install_date ? dayjs(data.install_date) : undefined,
            warranty_expire: data.warranty_expire ? dayjs(data.warranty_expire) : undefined,
            validity_until: data.validity_until ? dayjs(data.validity_until) : undefined,
          });
          
          if (!data.building) {
            form.setFieldsValue({ building: CAMPUS_LEVEL_VALUE });
          }
          if (data.status) {
            setCurrentStatus(data.status);
          }
          
          setDesignPhotoUrl(data.design_photo ?? undefined);
          setInstallationPhotoUrl(data.installation_photo ?? undefined);
          setDesignFileId(data.design_file_id ?? undefined);
          setDesignFileName(data.design_file_name ?? undefined);
          
          if (data.campus) {
            const foundCampus = campuses.find(c => c.name === data.campus);
            if (foundCampus) {
              setSelectedCampusId(foundCampus.id);
              campusApi.getBuildings(foundCampus.id).then(r => {
                setBuildings(r.items);
                if (data.building) {
                  const foundBuilding = r.items.find(b => `${b.building_number}-${b.name}` === data.building || b.name === data.building);
                  if (foundBuilding) {
                    setSelectedBuildingId(foundBuilding.id);
                    campusApi.getFloors(foundBuilding.id).then(r2 => {
                      setFloors(r2.items);
                      if (data.floor) {
                        const foundFloor = r2.items.find(f =>
                          floorLabel(f) === data.floor
                          || f.floor_name === data.floor
                          || f.floor_number === data.floor,
                        );
                        if (foundFloor) {
                          setSelectedFloorId(foundFloor.id);
                        }
                      }
                    });
                  }
                }
              });
            }
          }
        })
        .catch(() => messageApi.error('获取标识信息失败'))
        .finally(() => setLoading(false));
    }
  }, [id]);

  const handleSubmit = async (values: Record<string, unknown>) => {
    const oa_number = values.oa_number as string || '';

    setLoading(true);
    try {
      const campusLevel = values.building === CAMPUS_LEVEL_VALUE;
      const submitData = {
        ...values,
        status: currentStatus,
        install_date: values.install_date ? (values.install_date as dayjs.Dayjs).format('YYYY-MM-DD') : undefined,
        warranty_expire: values.warranty_expire ? (values.warranty_expire as dayjs.Dayjs).format('YYYY-MM-DD') : undefined,
        validity_type: (values.validity_type as string) || 'long_term',
        validity_until: values.validity_until ? (values.validity_until as dayjs.Dayjs).format('YYYY-MM-DD') : undefined,
        building: campusLevel ? '' : ((values.building as string) || ''),
        floor: campusLevel ? '' : ((values.floor as string) || ''),
        area: Array.isArray(values.area) ? (values.area as string[]).join(',') : '',
        zone_type: campusLevel ? '院区导视/宣传' : '楼层导视/宣传',
        design_photo: designPhotoUrl ?? null,
        installation_photo: installationPhotoUrl ?? null,
        design_file_id: designFileId ?? null,
      };

      let newSignageId: number;
      
      if (isEdit) {
        delete (submitData as Record<string, unknown>).oa_number;
        await updateSignage(Number(id), submitData, oa_number, recordHistory);
        newSignageId = Number(id);
        messageApi.success(recordHistory ? '版本更新成功，本次修改已记录到历史版本' : '更新成功');
      } else {
        const result = await createSignage(submitData);
        newSignageId = result.id;
        messageApi.success('创建成功');
      }
      
      if (!isEdit) {
        const uploadPromises: Promise<void>[] = [];
        
        if (localDesignFile) {
          uploadPromises.push(
            uploadSignagePhoto(newSignageId, localDesignFile, 'design')
              .then(result => {
                setDesignPhotoUrl(result.file_path);
              })
              .catch(error => {
                console.error('设计文件上传失败:', error);
                messageApi.warning('设计文件上传失败，请稍后手动上传');
              })
          );
        }
        
        if (localInstallationFile) {
          uploadPromises.push(
            uploadSignagePhoto(newSignageId, localInstallationFile, 'installation')
              .then(result => {
                setInstallationPhotoUrl(result.file_path);
              })
              .catch(error => {
                console.error('现场照片上传失败:', error);
                messageApi.warning('现场照片上传失败，请稍后手动上传');
              })
          );
        }
        
        if (uploadPromises.length > 0) {
          await Promise.all(uploadPromises);
        }
      }
      
      navigate('/signages');
    } catch {
      messageApi.error(isEdit ? '更新失败' : '创建失败');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!id) return;
    setDeleting(true);
    try {
      await deleteSignage(Number(id));
      messageApi.success('删除成功');
      navigate('/signages');
    } catch {
      messageApi.error('删除失败');
      setDeleting(false);
    }
  };

  const handleDesignUpload: UploadProps['customRequest'] = async (options) => {
    const file = options.file as File;
    
    if (!isEdit) {
      setLocalDesignFile(file);
      const localUrl = URL.createObjectURL(file);
      setDesignPhotoUrl(localUrl);
      messageApi.success('设计文件已选择，创建标识后将自动上传');
      options.onSuccess?.({ message: '文件已保存到本地' });
      return;
    }
    
    setUploadingDesign(true);
    try {
      const result = await uploadSignagePhoto(Number(id), file, 'design');
      setDesignPhotoUrl(result.file_path);
      setDesignFileId(undefined);
      setDesignFileName(file.name);
      messageApi.success('设计文件上传成功');
      options.onSuccess?.(result);
    } catch (error) {
      messageApi.error('设计文件上传失败');
      options.onError?.(error as Error);
    } finally {
      setUploadingDesign(false);
    }
  };

  const handleInstallationUpload: UploadProps['customRequest'] = async (options) => {
    const file = options.file as File;
    
    if (!isEdit) {
      setLocalInstallationFile(file);
      const localUrl = URL.createObjectURL(file);
      setInstallationPhotoUrl(localUrl);
      messageApi.success('现场照片已选择，创建标识后将自动上传');
      options.onSuccess?.({ message: '文件已保存到本地' });
      return;
    }
    
    setUploadingInstallation(true);
    try {
      const result = await uploadSignagePhoto(Number(id), file, 'installation');
      setInstallationPhotoUrl(result.file_path);
      messageApi.success('现场照片上传成功');
      options.onSuccess?.(result);
    } catch (error) {
      messageApi.error('现场照片上传失败');
      options.onError?.(error as Error);
    } finally {
      setUploadingInstallation(false);
    }
  };

  return (
    <PageContainer maxWidth={920}>
      { }
      <PageHeader
        title={isEdit ? (recordHistory ? '版本更新' : '编辑标识') : '新建标识'}
        onBack={() => navigate('/signages')}
        extra={(
          <>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-2)' }}>
              状态
              <span className="person-card__type">
                { }
                <i
                  className="person-card__dot"
                  style={{
                    background: currentStatus === 'severely_damaged'
                      ? 'var(--danger)'
                      : (currentStatus === 'normal' || currentStatus === 'removed')
                        ? 'var(--text-3)'
                        : 'var(--warn)',
                  }}
                />
                {getSignageStatusLabel(currentStatus)}
              </span>
            </span>
            { }
            {recordHistory && (
              <span style={{
                fontSize: 12,
                color: 'var(--warn)',
                background: 'var(--warn-soft)',
                borderRadius: 6,
                padding: '4px 10px',
              }}>
                版本更新模式：保存后本次修改将记录到历史版本
              </span>
            )}
            { }
            {isEdit && !recordHistory && hasPermission(user, PERM_SIGNAGE_DELETE) && (
              <Popconfirm
                title="确认删除该标识？"
                description="删除后不可恢复，该标识的照片、平面点位等关联数据会一并清理。"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true, loading: deleting }}
                onConfirm={handleDelete}
              >
                <Button danger icon={<DeleteOutlined />} loading={deleting}>删除标识</Button>
              </Popconfirm>
            )}
            <Button
              type="primary"
              onClick={() => form.submit()}
              loading={loading}
            >
              {isEdit ? (recordHistory ? '保存版本更新' : '保存修改') : '创建标识'}
            </Button>
          </>
        )}
      />

      <Form form={form} layout="vertical" onFinish={handleSubmit}
        initialValues={{ status: 'normal', category_type: '标识标牌', validity_type: 'long_term' }}>
        
        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">基本信息</span>
          </div>
          <div className="panel__body">

          
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>标识名称 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="name" noStyle rules={[{ required: true, message: '请输入标识名称' }]}>
                <Input placeholder="请输入标识名称" style={styles.formInput} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>分类 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="category" noStyle rules={[{ required: true, message: '请选择分类' }]}>
                <Select placeholder="请选择分类" style={{ height: 34 }}>
                  {categories.map((c) => (
                    <Option key={c.id} value={c.name}>{c.name}</Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>类别 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="category_type" noStyle rules={[{ required: true, message: '请选择类别' }]}>
                <Select placeholder="请选择类别" style={{ height: 34 }}>
                  {CATEGORY_TYPE_OPTIONS.map((item) => (
                    <Option key={item.value} value={item.value}>{item.label}</Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
          </Row>

          { }
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>标识有效期 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="validity_type" noStyle rules={[{ required: true, message: '请选择有效期类型' }]}>
                <Select
                  style={{ height: 34 }}
                  onChange={(v) => {
                    if (v === 'long_term') form.setFieldsValue({ validity_until: undefined });
                  }}
                >
                  <Option value="long_term">长期标识</Option>
                  <Option value="temporary">临时标识</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>
                有效期限
                {validityType === 'temporary' && <span style={styles.requiredMark}> *</span>}
              </div>
              <Form.Item
                name="validity_until"
                noStyle
                rules={[({ getFieldValue }) => ({
                  validator(_, value) {
                    if (getFieldValue('validity_type') !== 'temporary' || value) return Promise.resolve();
                    return Promise.reject(new Error('临时标识必须填写有效期限'));
                  },
                })]}
              >
                <DatePicker
                  style={{ width: '100%', height: 34, background: 'var(--bg-surface)', borderStyle: 'dashed' }}
                  placeholder={validityType === 'temporary' ? '请选择有效期限' : '长期标识无需选择'}
                  disabled={validityType !== 'temporary'}
                />
              </Form.Item>
            </Col>
            { }
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>所属科室 <span style={styles.optionalMark}>（选填）</span></div>
              <Form.Item name="department_id" noStyle>
                <Select
                  placeholder="请选择所属科室"
                  style={{ height: 34 }}
                  showSearch
                  allowClear
                  optionFilterProp="label"
                  filterOption={(input, option) => (option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
                  options={departments.map((d) => ({ value: d.id, label: d.name }))}
                />
              </Form.Item>
            </Col>
          </Row>
          
          <div>
            <div style={styles.formLabel}>OA单号 <span style={styles.optionalMark}>（选填）</span></div>
            <Form.Item name="oa_number" noStyle>
              <Input placeholder="请输入OA单号（选填）" style={styles.dashedInput} />
            </Form.Item>

          </div>
          </div>
        </section>

        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">物理规格</span>
          </div>
          <div className="panel__body">
          
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <div style={styles.formLabel}>材质 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="material" noStyle>
                <Input placeholder="请输入材质" style={styles.formInput} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <div style={styles.formLabel}>规格尺寸（宽 × 高，mm）<span style={styles.requiredMark}>*</span></div>
              <Form.Item name="size_spec" noStyle>
                <Input placeholder="如：1200 x 800" style={styles.formInput} />
              </Form.Item>

            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={24}>
              { }
              <div style={styles.formLabel}>工艺 <span style={styles.optionalMark}>（选填）</span></div>
              <Form.Item name="craft" noStyle>
                <Input placeholder="如：8mm 亚克力激光雕刻 + 咖啡色烤漆 PANTONE 2477C + 文字丝印" style={styles.formInput} />
              </Form.Item>
            </Col>
          </Row>
          </div>
        </section>

        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">位置信息</span>
          </div>
          <div className="panel__body">
          
          <Row gutter={16} style={{ marginBottom: 16 }}>
            { }
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>院区 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="campus" noStyle rules={[{ required: true, message: '请选择院区' }]}>
                <Select 
                  placeholder="请选择院区"
                  style={{ height: 34 }}
                  value={selectedCampusId}
                  onChange={(value) => {
                    setSelectedCampusId(value);
                    const campusName = campuses.find(c => c.id === value)?.name;
                    form.setFieldsValue({ campus: campusName, building: undefined, floor: undefined, area: [] });
                  }}
                  showSearch
                  optionFilterProp="label"
                >
                  {campuses.map(c => (
                    <Option key={c.id} value={c.id}>{c.name}</Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>楼栋 <span style={styles.requiredMark}>*</span></div>
              <Form.Item name="building" noStyle rules={[{
                required: true,
                message: '请选择楼栋；院区级标识请选择与院区同名的选项',
              }]}>
                <Select 
                  placeholder={selectedCampusId ? '请选择楼栋（院区级标识选与院区同名的选项）' : '请先选择院区'}
                  style={{ height: 34 }}
                  value={selectedBuildingId}
                  onChange={(value: number | string) => {
                    if (value === CAMPUS_LEVEL_VALUE) {
                      setSelectedBuildingId(undefined);
                      setSelectedFloorId(undefined);
                      form.setFieldsValue({ building: CAMPUS_LEVEL_VALUE, floor: undefined, area: [] });
                      return;
                    }
                    const buildingId = typeof value === 'number' ? value : undefined;
                    setSelectedBuildingId(buildingId);
                    const b = buildings.find(item => item.id === buildingId);
                    form.setFieldsValue({ building: b ? `${b.building_number}-${b.name}` : undefined, floor: undefined, area: [] });
                  }}
                  allowClear
                  disabled={!selectedCampusId}
                  showSearch
                  optionFilterProp="label"
                >
                  { }
                  {campusLabel && (
                    <Option key="campus-level" value={CAMPUS_LEVEL_VALUE} label={campusLabel}>{campusLabel}</Option>
                  )}
                  {buildings.map(b => (
                    <Option key={b.id} value={b.id} label={`${b.building_number}-${b.name}`}>{b.building_number}-{b.name}</Option>
                  ))}
                </Select>
              </Form.Item>
              {isCampusLevel && (
                <div style={styles.helpText}>院区级标识：不属于任何具体楼栋，楼层与区域不适用</div>
              )}
            </Col>
            <Col xs={24} sm={12} md={8}>
              <div style={styles.formLabel}>
                楼层 {isCampusLevel
                  ? <span style={styles.optionalMark}>（院区级无需选择）</span>
                  : <span style={styles.requiredMark}>*</span>}
              </div>
              <Form.Item name="floor" noStyle rules={[{
                required: !isCampusLevel,
                message: '请选择楼层',
              }]}>
                <Select 
                  placeholder={isCampusLevel ? '院区级标识无需选择楼层' : (selectedBuildingId ? '请选择楼层' : '请先选择楼栋')}
                  style={{ height: 34 }}
                  value={selectedFloorId}
                  onChange={(value) => {
                    setSelectedFloorId(value);
                    const selected = floors.find(item => item.id === value);
                    form.setFieldsValue({ floor: selected ? floorLabel(selected) : undefined, area: [] });
                  }}
                  allowClear
                  disabled={!selectedBuildingId || isCampusLevel}
                  showSearch
                  optionFilterProp="label"
                >
                  {floors.map(f => (
                    <Option key={f.id} value={f.id} label={floorLabel(f)}>
                      {floorLabel(f)}
                    </Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
          </Row>

          { }
          <div style={{ marginBottom: 16 }}>
            <div style={styles.formLabel}>
              区域 <span style={styles.optionalMark}>（选填，可多选）</span>
            </div>
            <Form.Item name="area" noStyle>
              <Select
                mode="multiple"
                placeholder={isCampusLevel
                  ? '院区级标识无需选择区域'
                  : (selectedFloorId ? '可不选，也可以选择多个区域' : '请先选择楼层')}
                style={{ width: '100%' }}
                allowClear
                disabled={!selectedFloorId || isCampusLevel}
                optionFilterProp="label"
                options={buildAreaOptions(areas)}
              />
            </Form.Item>
            <div style={styles.helpText}>
              {isCampusLevel
                ? '院区级标识不属于任何楼层，区域不适用'
                : selectedFloorId
                  ? (areas.length > 0
                    ? '区域数据来源于「院区管理」中该楼层的区域划分；不选或选择多个均可保存'
                    : '该楼层尚未划分区域，可前往「院区管理」添加后再选（本项为选填，可直接保存）')
                  : '请先选择楼层后再选择区域（本项为选填）'}
            </div>
          </div>

          <div>
            { }
            <div style={styles.formLabel}>安装位置描述 <span style={styles.optionalMark}>（选填）</span></div>
            <Form.Item name="location_desc" noStyle>
              <TextArea 
                rows={2} 
                placeholder="如：门诊前立柱旁" 
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--line-soft)' }} 
              />
            </Form.Item>
            <div style={styles.helpText}>示例：门诊前立柱旁</div>
          </div>
          </div>
        </section>

        { }

        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">安装信息</span>
          </div>
          <div className="panel__body">
          
          <Row gutter={16}>
            <Col xs={24} sm={12} md={6}>
              { }
              <div style={styles.formLabel}>安装日期 <span style={styles.optionalMark}>（选填）</span></div>
              <Form.Item name="install_date" noStyle>
                <DatePicker 
                  style={{ width: '100%', height: 34, background: 'var(--bg-surface)' }} 
                  placeholder="选择安装日期"
                  onChange={(date) => {
                    if (date) {
                      const warrantyDate = date.add(365, 'day');
                      form.setFieldsValue({ warranty_expire: warrantyDate });
                    }
                  }}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <div style={styles.formLabel}>质保到期日 <span style={styles.optionalMark}>（自动计算）</span></div>
              <Form.Item name="warranty_expire" noStyle>
                <DatePicker style={{ width: '100%', height: 34, background: 'var(--bg-surface)', borderStyle: 'dashed' }} placeholder="选择质保到期日" />
              </Form.Item>
              <div style={styles.helpText}>默认安装日期 + 365天，可手动修改</div>
            </Col>
            <Col xs={24} sm={12} md={6}>
              { }
              <div style={styles.formLabel}>供应商 <span style={styles.optionalMark}>（选填）</span></div>
              <Form.Item name="manufacturer" noStyle>
                <Select 
                  placeholder="请选择供应商" 
                  style={{ height: 34 }} 
                  allowClear
                  onChange={(value) => {
                    if (value) {
                      const selectedSupplier = suppliers.find(s => s.name === value);
                      if (selectedSupplier?.phone) {
                        form.setFieldsValue({ vendor_contact: selectedSupplier.phone });
                      }
                    }
                  }}
                >
                  {suppliers.map((s) => (
                    <Option key={s.id} value={s.name}>{s.name}</Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <div style={styles.formLabel}>联系电话 <span style={styles.optionalMark}>（选填）</span></div>
              <Form.Item name="vendor_contact" noStyle>
                <Input placeholder="支持手机或固定电话" style={styles.formInput} />
              </Form.Item>
              <div style={styles.helpText}>默认使用供应商设置中的联系电话</div>
            </Col>
          </Row>
          </div>
        </section>

        { }
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">附件上传</span>
          </div>
          <div className="panel__body">
          
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <div style={styles.uploadArea}>
                { }
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>
                  设计文件
                  { }
                  {hasPermission(user, PERM_FILE_VIEW) && (
                    <a
                      style={{ marginLeft: 8, fontSize: 12 }}
                      onClick={() => {
                        if (!selectedCategory) {
                          messageApi.warning('请先选择标识分类，再选择标准设计文件');
                          return;
                        }
                        setStandardPickerOpen(true);
                      }}
                    >
                      从标准库选择
                    </a>
                  )}
                </div>
                <div style={styles.uploadBox}>
                  <Upload
                    accept=".jpg,.jpeg,.png,.webp,.ai,.pdf"
                    showUploadList={false}
                    customRequest={handleDesignUpload}
                    disabled={uploadingDesign}
                  >
                    <div style={{ cursor: 'pointer' }}>
                      点击或拖拽上传 · 支持 JPG/PNG/WebP/AI/PDF · ≤20MB
                    </div>
                  </Upload>
                </div>
                {designPhotoUrl && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <span style={{ fontSize: 12, background: 'var(--accent-soft)', color: 'var(--accent)', borderRadius: 4, padding: '2px 6px' }}>
                      {designPhotoUrl.startsWith('blob:') && localDesignFile
                        ? localDesignFile.name.split('.').pop()?.toUpperCase()
                        : getFileExtension(designPhotoUrl).toUpperCase()}
                    </span>
                    <div>
                      <span style={{ fontSize: 12 }}>
                        { }
                        {designFileName
                          || (designPhotoUrl.startsWith('blob:') && localDesignFile
                            ? localDesignFile.name
                            : designPhotoUrl.split('/').pop())}
                      </span>
                      {!isEdit && localDesignFile && (
                        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                          创建标识后自动上传
                        </div>
                      )}
                    </div>
                    { }
                    <span
                      style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--accent)', cursor: 'pointer' }}
                      onClick={() => {
                        const isBlob = designPhotoUrl.startsWith('blob:');
                        const extSource = isBlob && localDesignFile
                          ? localDesignFile.name
                          : designPhotoUrl;
                        const ext = extSource.split('?')[0].split('.').pop() || '';
                        if (/^(jpe?g|png|webp|gif|bmp|svg)$/i.test(ext)) {
                          setDesignPreviewOpen(true);
                        } else {
                          const href = isBlob
                            ? designPhotoUrl
                            : (getOriginalUrl(designPhotoUrl) || designPhotoUrl);
                          window.open(href, '_blank', 'noopener');
                        }
                      }}
                    >
                      预览
                    </span>
                    <span 
                      style={{ fontSize: 12, color: 'var(--danger)', cursor: 'pointer' }}
                      onClick={() => {
                        setDesignPhotoUrl(undefined);
                        setLocalDesignFile(null);
                        setDesignFileId(undefined);
                        setDesignFileName(undefined);
                        setDesignFileCategoryName(undefined);
                      }}
                    >
                      删除
                    </span>
                  </div>
                )}
              </div>
            </Col>
            <Col xs={24} sm={12}>
              <div style={styles.uploadArea}>
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>现场照片</div>
                <div style={styles.uploadBox}>
                  <Upload
                    accept="image/*"
                    showUploadList={false}
                    customRequest={handleInstallationUpload}
                    disabled={uploadingInstallation}
                  >
                    <div style={{ cursor: 'pointer' }}>
                      点击或拖拽上传 · 支持 JPG/PNG/WebP · ≤20MB
                    </div>
                  </Upload>
                </div>

                {installationPhotoUrl && (
                  <div style={{ marginTop: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Image
                        src={installationPhotoUrl?.startsWith('blob:') ? installationPhotoUrl : (getOriginalUrl(installationPhotoUrl) || installationPhotoUrl)}
                        width={60}
                        height={60}
                        style={{ objectFit: 'cover', borderRadius: 4 }}
                        preview={{ mask: <EyeOutlined /> }}
                      />
                      <div>
                        <span 
                          style={{ fontSize: 12, color: 'var(--danger)', cursor: 'pointer' }}
                          onClick={() => {
                            setInstallationPhotoUrl(undefined);
                            setLocalInstallationFile(null);
                          }}
                        >
                          删除
                        </span>
                        {!isEdit && localInstallationFile && (
                          <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                            创建标识后自动上传
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </Col>
          </Row>
          </div>
        </section>

        { }
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
          <Button onClick={() => navigate('/signages')}>取消</Button>
          <Button type="primary" htmlType="submit" loading={loading}>
            {isEdit ? (recordHistory ? '保存版本更新' : '保存修改') : '创建标识'}
          </Button>
        </div>
      </Form>

      { }
      <StandardFilePicker
        open={standardPickerOpen}
        onClose={() => setStandardPickerOpen(false)}
        categoryName={selectedCategory || undefined}
        onSelect={(file: StandardFileOption) => {
          setDesignPhotoUrl(file.stored_path);
          setDesignFileId(file.id);
          setDesignFileName(file.name);
          setDesignFileCategoryName(file.category_name || undefined);
          setLocalDesignFile(null);
          messageApi.success(`已引用标准设计文件「${file.name}」，保存后生效`);
        }}
      />

      { }
      <Image
        style={{ display: 'none' }}
        preview={{
          visible: designPreviewOpen,
          src: designPhotoUrl
            ? (designPhotoUrl.startsWith('blob:')
              ? designPhotoUrl
              : (getOriginalUrl(designPhotoUrl) || designPhotoUrl))
            : '',
          onVisibleChange: (visible) => setDesignPreviewOpen(visible),
        }}
      />
    </PageContainer>
  );
};

const CATEGORY_TYPE_OPTIONS = [
  { value: '标识标牌', label: '标识标牌' },
  { value: '平面宣传', label: '平面宣传' },
];

const CAMPUS_LEVEL_VALUE = '__campus_level__';

const AREA_TYPE_LABELS: Record<string, string> = {
  east: '东区',
  west: '西区',
  merged: '合并区域',
};

const buildAreaOptions = (areas: Area[]) => {
  const seen = new Set<string>();
  return areas
    .filter(a => (seen.has(a.name) ? false : (seen.add(a.name), true)))
    .map(a => ({
      value: a.name,
      label: `${a.name}（${AREA_TYPE_LABELS[a.area_type] || a.area_type}）`,
    }));
};

const getFileExtension = (filePath: string): string => {
  return filePath.split('.').pop() || '';
};

export default SignageForm;