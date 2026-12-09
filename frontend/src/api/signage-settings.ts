// [修复 2026-09-04] 标识设置相关的API接口
import api from './client';

// [修复 2026-09-04] 标识分类数据接口
export interface SignageCategory {
  id: number;
  name: string;
  code: string;
  description?: string;
  // [修复 2026-09-05] 新增 color 分类颜色（十六进制，用于标记点位着色）
  color?: string;
  // [修复 2026-09-05] 新增 shape 标记形状（circle/square/triangle/diamond/star/hydrant），与颜色组合渲染在标识平面图上
  shape?: string;
  // [新增 2026-09-05] 巡检周期（天）：用于巡检到期/超期预警；留空表示该分类不参与巡检预警
  inspection_cycle_days?: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// [修复 2026-09-04] 供应商数据接口
export interface Supplier {
  id: number;
  name: string;
  type: 'manufacturer'; // manufacturer: 制作厂商
  contact_person?: string;
  phone?: string;
  address?: string;
  email?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// [修复 2026-09-04] 获取标识分类列表
export const getSignageCategories = async (params?: {
  page?: number;
  page_size?: number;
  search?: string;
  is_active?: boolean;
}): Promise<{ total: number; items: SignageCategory[] }> => {
  try {
    const response = await api.get('/signage-categories', { params });
    return response.data;
  } catch (error) {
    console.error('获取标识分类列表失败:', error);
    // [修复 2026-11-30] 原实现返回硬编码的 5 条模拟分类：后端异常/超时/无权限时，
    // 界面会显示看起来完全正常的假数据，用户据此创建标识记录即产生脏数据且无从察觉。
    // 改为把错误抛给调用方，由页面统一 message.error(getErrorMessage(...)) 提示并展示空态。
    throw error;
  }
};

// [修复 2026-09-04] 创建标识分类
export const createSignageCategory = async (data: Omit<SignageCategory, 'id' | 'created_at' | 'updated_at'>): Promise<SignageCategory> => {
  try {
    const response = await api.post('/signage-categories', data);
    return response.data;
  } catch (error) {
    console.error('创建标识分类失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 更新标识分类
export const updateSignageCategory = async (id: number, data: Partial<SignageCategory>): Promise<SignageCategory> => {
  try {
    const response = await api.put(`/signage-categories/${id}`, data);
    return response.data;
  } catch (error) {
    console.error('更新标识分类失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 删除标识分类
export const deleteSignageCategory = async (id: number): Promise<void> => {
  try {
    await api.delete(`/signage-categories/${id}`);
  } catch (error) {
    console.error('删除标识分类失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 获取供应商列表
export const getSuppliers = async (params?: {
  page?: number;
  page_size?: number;
  search?: string;
  is_active?: boolean;
}): Promise<{ total: number; items: Supplier[] }> => {
  try {
    const response = await api.get('/suppliers', { params });
    return response.data;
  } catch (error) {
    console.error('获取供应商列表失败:', error);
    // [修复 2026-11-30] 原实现返回 3 条假供应商（含虚构电话/邮箱），
    // 生产环境接口异常时会被误认为真实数据。改为向上抛错。
    throw error;
  }
};

// [修复 2026-09-04] 创建供应商
export const createSupplier = async (data: Omit<Supplier, 'id' | 'created_at' | 'updated_at'>): Promise<Supplier> => {
  try {
    const response = await api.post('/suppliers', data);
    return response.data;
  } catch (error) {
    console.error('创建供应商失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 更新供应商
export const updateSupplier = async (id: number, data: Partial<Supplier>): Promise<Supplier> => {
  try {
    const response = await api.put(`/suppliers/${id}`, data);
    return response.data;
  } catch (error) {
    console.error('更新供应商失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 删除供应商
export const deleteSupplier = async (id: number): Promise<void> => {
  try {
    await api.delete(`/suppliers/${id}`);
  } catch (error) {
    console.error('删除供应商失败:', error);
    throw error;
  }
};

// [修复 2026-09-04] 获取启用的标识分类列表（用于下拉选择）
export const getActiveSignageCategories = async (): Promise<SignageCategory[]> => {
  try {
    const response = await api.get('/signage-categories/active');
    return response.data;
  } catch (error) {
    console.error('获取启用的标识分类列表失败:', error);
    // [修复 2026-11-30] 原实现返回 5 条假分类，会使「新建标识」下拉出现不存在的分类。
    // 改为向上抛错，由页面提示加载失败并禁用下拉。
    throw error;
  }
};

// [修复 2026-09-04] 获取启用的供应商列表（用于下拉选择）
export const getActiveSuppliers = async (): Promise<Supplier[]> => {
  try {
    const response = await api.get('/suppliers/active', { params: { type: 'manufacturer' } });
    return response.data;
  } catch (error) {
    console.error('获取启用的供应商列表失败:', error);
    // [修复 2026-11-30] 原实现返回 3 条假供应商，会使采购单录入到不存在的供应商。
    // 改为向上抛错。
    throw error;
  }
};
