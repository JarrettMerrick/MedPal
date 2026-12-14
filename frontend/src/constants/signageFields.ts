
export const SIGNAGE_FIELD_LABELS: Record<string, string> = {
  code: '编码',
  name: '名称',
  category: '分类',
  category_type: '类别',
  material: '材质',
  size_spec: '规格尺寸',
  campus: '院区',
  building: '楼栋',
  floor: '楼层',
  area: '区域',
  zone_type: '所属区域',
  location_desc: '安装位置描述',
  display_text_cn: '中文文本',
  display_text_en: '英文文本',
  department_id: '所属科室',
  status: '状态',
  oa_number: 'OA单号',
  manufacturer: '制作厂商',
  vendor_contact: '厂商联系方式',
  install_date: '安装日期',
  warranty_expire: '质保到期日',
  validity_type: '有效期类型',
  validity_until: '有效期至',
  design_photo: '设计文件',
  installation_photo: '现场照片',
};

const SIGNAGE_VALUE_LABELS: Record<string, Record<string, string>> = {
  status: {
    normal: '正常',
    damaged: '轻微破损',
    severely_damaged: '严重损坏',
    repair_in_progress: '维修处理中',
    removed: '已拆除',
  },
  validity_type: {
    long_term: '长期',
    temporary: '临时',
  },
};

export const signageFieldLabel = (field?: string | null): string =>
  field ? (SIGNAGE_FIELD_LABELS[field] || field) : '';

export const formatSignageFieldValue = (field?: string | null, value?: string | null): string => {
  if (value === null || value === undefined || value === '') return '';
  const dict = field ? SIGNAGE_VALUE_LABELS[field] : undefined;
  return (dict && dict[value]) || value;
};
