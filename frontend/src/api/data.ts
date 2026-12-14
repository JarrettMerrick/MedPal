
import api, { uploadApi } from './client';
import { downloadBlob } from '../utils/fileUtils';


export const exportStaff = (params?: { work_type?: string; department?: string; status?: string; fields?: string }) =>
  api.get('/data/export/staff', { params, responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '人员信息.xlsx');
  });

export const exportDepartments = () =>
  api.get('/data/export/departments', { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '科室信息.xlsx');
  });

export const exportRegulations = () =>
  api.get('/data/export/regulations', { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '制度信息.xlsx');
  });


export const templateStaff = () =>
  api.get('/data/template/staff', { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '员工导入模板.xlsx');
  });

export const templateDepartments = () =>
  api.get('/data/template/departments', { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '科室导入模板.xlsx');
  });

export const templateRegulations = () =>
  api.get('/data/template/regulations', { responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, '制度导入模板.xlsx');
  });


export interface ImportResult {
  message: string;
  added: number;
  skipped: number;
  details?: { row: number; employee_id?: string; name?: string; status: string; reason?: string }[];
  warnings?: string[];
}

export const importStaff = (file: File, onProgress?: (percent: number) => void) => {
  const fd = new FormData();
  fd.append('file', file);
  return uploadApi.post<ImportResult>('/data/import/staff', fd, {
    onUploadProgress: (e) => { if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100)); },
  }).then((r) => r.data);
};

export const importDepartments = (file: File, onProgress?: (percent: number) => void) => {
  const fd = new FormData();
  fd.append('file', file);
  return uploadApi.post('/data/import/departments', fd, {
    onUploadProgress: (e) => { if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100)); },
  }).then((r) => r.data);
};

export const importRegulations = (file: File, onProgress?: (percent: number) => void) => {
  const fd = new FormData();
  fd.append('file', file);
  return uploadApi.post<{ message: string; added: number; skipped: number }>('/data/import/regulations', fd, {
    onUploadProgress: (e) => { if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100)); },
  }).then((r) => r.data);
};

export interface PhotoImportResult {
  message: string;
  imported: number;
  skipped: number;
  errors: string[];
}

export const importPhotos = (file: File, onProgress?: (percent: number) => void) => {
  const fd = new FormData();
  fd.append('file', file);
  return uploadApi.post<PhotoImportResult>('/data/import/photos', fd, {
    onUploadProgress: (e) => { if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100)); },
  }).then((r) => r.data);
};


export interface StaffVerifyItem {
  employee_id: string;
  name: string;
  work_type: 'doctor' | 'nurse' | 'technician' | 'admin';
  department: string | null;
  missing_fields: string[];
  missing_labels: string[];
}

export interface StaffVerifyResponse {
  total: number;
  missing_total: number;
  items: StaffVerifyItem[];
  page: number;
  page_size: number;
}

export const verifyStaff = (params: {
  page?: number;
  page_size?: number;
  work_type?: string;
  department?: string;
  status?: string;
  only_missing?: boolean;
}): Promise<StaffVerifyResponse> =>
  api.get('/data/verify-staff', { params }).then((r) => r.data);


export const backupDatabase = () =>
  api.post('/data/backup').then((r) => r.data);

export const getBackupList = () =>
  api.get<{ filename: string; size: number; created_at: string; modified_at: string }[]>('/data/backups').then((r) => r.data);

export const restoreBackup = (filename: string) =>
  api.post('/data/restore', null, { params: { filename } }).then((r) => r.data);

export const uploadRestoreBackup = (file: File, confirmPassword?: string, onProgress?: (percent: number) => void) => {
  const fd = new FormData();
  fd.append('file', file);
  if (confirmPassword) fd.append('confirm_password', confirmPassword);
  return uploadApi.post('/data/restore/upload', fd, {
    onUploadProgress: (e) => { if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100)); },
  }).then((r) => r.data);
};

export const downloadBackupFn = (filename: string) =>
  api.get('/data/download-backup', { params: { filename }, responseType: 'blob' }).then((r) => {
    downloadBlob(r.data, filename);
  });

export const deleteBackup = (filename: string) =>
  api.delete('/data/backups', { params: { filename } }).then((r) => r.data);


export const createPackage = (departmentId: number, photoTypes?: string[]) => {
  const params = new URLSearchParams();
  params.append('department_id', String(departmentId));
  if (photoTypes && photoTypes.length) {
    photoTypes.forEach((t) => params.append('photo_types', t));
  }
  return api
    .post<{ id: number; status: string; message: string; photo_types?: string }>(
      '/data/export/packages',
      null,
      { params },
    )
    .then((r) => r.data);
};

export const getPackageList = () =>
  api.get<PackageItem[]>('/data/export/packages').then((r) => r.data);

export const downloadPackage = async (packageId: number, filename: string) => {
  const res = await api.get(`/data/export/packages/${packageId}/download`, {
    responseType: 'blob',
  });
  downloadBlob(res.data as Blob, filename || `package_${packageId}.zip`);
};

export const deletePackage = (packageId: number) =>
  api.delete(`/data/export/packages/${packageId}`).then((r) => r.data);

export interface PackageItem {
  id: number;
  department_name: string;
  filename: string;
  file_size: number;
  status: 'packing' | 'completed' | 'expired' | 'failed';
  created_at: string;
  expires_at: string;
}


