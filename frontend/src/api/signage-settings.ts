import api from './client';

export interface SignageCategory {
  id: number;
  name: string;
  code: string;
  description?: string;
  color?: string;
  shape?: string;
  inspection_cycle_days?: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: number;
  name: string;
  type: 'manufacturer'; 
  contact_person?: string;
  phone?: string;
  address?: string;
  email?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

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
    throw error;
  }
};

export const createSignageCategory = async (data: Omit<SignageCategory, 'id' | 'created_at' | 'updated_at'>): Promise<SignageCategory> => {
  try {
    const response = await api.post('/signage-categories', data);
    return response.data;
  } catch (error) {
    console.error('创建标识分类失败:', error);
    throw error;
  }
};

export const updateSignageCategory = async (id: number, data: Partial<SignageCategory>): Promise<SignageCategory> => {
  try {
    const response = await api.put(`/signage-categories/${id}`, data);
    return response.data;
  } catch (error) {
    console.error('更新标识分类失败:', error);
    throw error;
  }
};

export const deleteSignageCategory = async (id: number): Promise<void> => {
  try {
    await api.delete(`/signage-categories/${id}`);
  } catch (error) {
    console.error('删除标识分类失败:', error);
    throw error;
  }
};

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
    throw error;
  }
};

export const createSupplier = async (data: Omit<Supplier, 'id' | 'created_at' | 'updated_at'>): Promise<Supplier> => {
  try {
    const response = await api.post('/suppliers', data);
    return response.data;
  } catch (error) {
    console.error('创建供应商失败:', error);
    throw error;
  }
};

export const updateSupplier = async (id: number, data: Partial<Supplier>): Promise<Supplier> => {
  try {
    const response = await api.put(`/suppliers/${id}`, data);
    return response.data;
  } catch (error) {
    console.error('更新供应商失败:', error);
    throw error;
  }
};

export const deleteSupplier = async (id: number): Promise<void> => {
  try {
    await api.delete(`/suppliers/${id}`);
  } catch (error) {
    console.error('删除供应商失败:', error);
    throw error;
  }
};

export const getActiveSignageCategories = async (): Promise<SignageCategory[]> => {
  try {
    const response = await api.get('/signage-categories/active');
    return response.data;
  } catch (error) {
    console.error('获取启用的标识分类列表失败:', error);
    throw error;
  }
};

export const getActiveSuppliers = async (): Promise<Supplier[]> => {
  try {
    const response = await api.get('/suppliers/active', { params: { type: 'manufacturer' } });
    return response.data;
  } catch (error) {
    console.error('获取启用的供应商列表失败:', error);
    throw error;
  }
};
