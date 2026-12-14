import api, { uploadApi } from './client';

export interface Signage {
  id: number;
  code: string;
  name: string;
  category: string;
  category_type: string;
  material?: string;
  size_spec?: string;
  craft?: string;
  install_date?: string;
  warranty_expire?: string;
  validity_type?: string;
  validity_until?: string;
  zone_type: string;
  campus?: string;
  building?: string;
  floor?: string;
  area?: string;
  location_desc?: string;
  display_text_cn?: string;
  display_text_en?: string;
  department_id?: number;
  department_name?: string;
  status: string;
  oa_number?: string;
  manufacturer?: string;
  vendor_contact?: string;
  design_photo?: string | null;
  installation_photo?: string | null;
  design_file_id?: number | null;
  design_file_name?: string | null;
  last_inspection_date?: string;
  created_by?: string;
  created_at: string;
  updated_by?: string;
  updated_at: string;
}

export interface SignageListResponse {
  total: number;
  items: Signage[];
  page: number;
  page_size: number;
}

export interface SignageHistory {
  id: number;
  signage_id: number;
  field_name?: string;
  old_value?: string;
  new_value?: string;
  oa_number?: string;
  changed_by?: string;
  changed_at: string;
  snapshot?: string;
}

export interface SignageHistoryListResponse {
  total: number;
  items: SignageHistory[];
  page: number;
  page_size: number;
}

export interface FloorPlan {
  id: number;
  name: string;
  category: string;
  campus?: string | null;
  building?: string | null;
  floor?: string | null;
  image_url?: string;
  version: number;
  is_active: boolean;
  created_at: string;
  floor_code?: string | null;
  description?: string;
  floor_id?: number | null;
}

export interface SignagePoint {
  id: number;
  signage_id: number;
  floor_plan_id: number;
  x_percent: number;
  y_percent: number;
  pin_icon?: string;
  pin_color?: string;
  signage_category?: string;
  signage_code?: string;
  signage_name?: string;
}

export interface SignagePhoto {
  id: number;
  signage_id: number;
  photo_type?: string;
  photo_url?: string;
  caption?: string;
  uploaded_by?: string;
  uploaded_at: string;
}

export interface SignageInspectionRecord {
  id: number;
  signage_id: number;
  signage_code?: string;
  signage_name?: string;
  signage_status?: string;
  result: string;
  inspection_date?: string;
  inspector?: string;
  inspector_name?: string | null;
  notes?: string;
  photo?: string;
  created_at: string;
}

export interface InspectionDepartmentWarning {
  ok: false;
  warning: true;
  message: string;
}

export type RepairParty = 'vendor' | 'engineering';

export const startSignageRepair = (data: {
  signage_id: number;
  repair_party: RepairParty;
  oa_number?: string;
  supplier_id?: number;
}): Promise<{ id: number; signage_id: number; repair_party: string; supplier_name?: string; oa_number?: string; status: string }> =>
  api.post('/signage-alerts/repairs/start', data).then((r) => r.data);

export const uploadRepairPhoto = (file: File | Blob): Promise<{ file_path: string }> => {
  const fd = new FormData();
  fd.append('file', file);
  return api.post('/signage-alerts/repairs/photo', fd).then((r) => r.data);
};

export const completeSignageRepair = (
  id: number,
  photo?: string,
): Promise<{ id: number; signage_id: number; repair_photo?: string; status: string }> =>
  api.post(`/signage-alerts/repairs/${id}/complete`, { photo }).then((r) => r.data);

export interface SignageRepairRecord {
  id: number;
  signage_id: number;
  repair_party: string;
  supplier_name?: string;
  oa_number?: string;
  repair_photo_before?: string;
  repair_photo?: string;
  started_by?: string;
  started_at?: string;
  completed_by?: string;
  completed_at?: string;
}

export const getSignageRepairs = (signageId: number): Promise<SignageRepairRecord[]> =>
  api.get('/signage-alerts/repairs', { params: { signage_id: signageId } }).then((r) => r.data);

export interface AlertedSignageItem {
  id: number;
  alerts: string[];
}

export const getAlertedSignages = (): Promise<AlertedSignageItem[]> =>
  api.get('/signage-alerts/alerted-signage-ids').then((r) => r.data.items);


export interface OverviewKpi {
  total: number;
  normal: number;
  damaged: number;
  severely_damaged: number;
  repair_in_progress: number;
  removed: number;
  inspection_due_soon: number;
  inspection_overdue: number;
  temporary_expiring: number;
}

export interface DistributionItem { name: string; count: number }

export interface RepairSummary {
  month_started: number;
  month_completed: number;
  in_progress: number;
  avg_hours: number;
  party_vendor: number;
  party_engineering: number;
}

export interface OverviewRecentRepair {
  id: number; signage_id: number; code?: string; name?: string;
  repair_party: string; party_label: string; supplier_name?: string; oa_number?: string;
  status: 'in_progress' | 'completed';
  started_at?: string; completed_at?: string;
}

export interface OverviewRecentInspection {
  id: number; signage_id: number; code?: string; name?: string;
  result: string; result_label: string; inspector?: string; created_at?: string; photo?: string;
  inspector_name?: string | null;
}

export interface OverviewAlert { type: string; id: number; code?: string; name?: string; info: string }

export interface SignageOverviewData {
  kpi: OverviewKpi;
  category_distribution: DistributionItem[];
  campus_distribution: DistributionItem[];
  building_top: DistributionItem[];
  repair_summary: RepairSummary;
  recent_repairs: OverviewRecentRepair[];
  recent_inspections: OverviewRecentInspection[];
  recent_alerts: OverviewAlert[];
  generated_at: string;
}

export interface InspectionTrendItem { date: string; count: number }

export interface InspectionTrendResult { start_date: string; end_date: string; items: InspectionTrendItem[] }

export const getSignageOverview = (): Promise<SignageOverviewData> =>
  api.get('/signages/overview').then((r) => r.data);

export const getInspectionTrend = (params: { start_date: string; end_date: string }): Promise<InspectionTrendResult> =>
  api.get('/signages/overview/inspection-trend', { params }).then((r) => r.data);

export interface SignageRepairListItem {
  id: number;
  signage_id: number;
  code?: string;
  name?: string;
  category?: string;
  campus?: string;
  building?: string;
  floor?: string;
  repair_party: string;
  party_label: string;
  supplier_name?: string;
  oa_number?: string;
  repair_photo_before?: string;
  repair_photo_before_from_inspection?: boolean;
  repair_photo?: string;
  inspection_photo?: string | null;
  inspection_date?: string | null;
  inspection_inspector?: string | null;
  inspection_inspector_name?: string | null;
  started_by?: string;
  started_by_name?: string;
  started_at?: string;
  completed_by?: string;
  completed_by_name?: string;
  completed_at?: string;
  duration_hours?: number | null;
  status: 'pending' | 'in_progress' | 'completed';
  status_label: string;
  signage_status?: string | null;
  signage_status_label?: string | null;
}

export interface SignageRepairListResponse {
  total: number; page: number; page_size: number; items: SignageRepairListItem[];
}

export interface RepairListParams {
  page?: number;
  page_size?: number;
  keyword?: string;
  signage_id?: number;
  start_date?: string;
  end_date?: string;
  repair_party?: 'vendor' | 'engineering';
  supplier_id?: number;
  status?: 'pending' | 'in_progress' | 'completed';
}

const buildRepairQuery = (params: RepairListParams): string => {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.append(k, String(v));
  });
  const s = qs.toString();
  return s ? `?${s}` : '';
};

export const getSignageRepairList = (params: RepairListParams): Promise<SignageRepairListResponse> =>
  api.get('/signage-repairs', { params }).then((r) => r.data);

export const getSignageRepairCount = (params: RepairListParams): Promise<{ total: number }> =>
  api.get('/signage-repairs/count', { params }).then((r) => r.data);

export const getSignageRepairPendingCount = (): Promise<{
  total: number; pending: number; in_progress: number;
}> => api.get('/signage-repairs/pending-count').then((r) => r.data);

export const getRepairsExportUrl = (params: RepairListParams, format: 'xlsx' | 'csv'): string =>
  `/api/signage-repairs/export.${format}${buildRepairQuery(params)}`;

export const getSignageByCode = (code: string): Promise<Signage> =>
  api.get(`/signages/by-code/${encodeURIComponent(code)}`).then((r) => r.data);

export const createSignageInspection = (data: {
  code: string;
  result: string;
  notes?: string;
  photo?: string;
}): Promise<SignageInspectionRecord | InspectionDepartmentWarning> =>
  api.post('/signage-inspections', data).then((r) => r.data);

export const uploadInspectionPhoto = (code: string, file: File | Blob): Promise<{ file_path: string }> => {
  const fd = new FormData();
  fd.append('file', file);
  return api.post(`/signage-inspections/photo/${encodeURIComponent(code)}`, fd).then((r) => r.data);
};

export const getSignageInspections = (params: {
  page?: number;
  page_size?: number;
  code?: string;
  inspector?: string;
  start_date?: string;
  end_date?: string;
}): Promise<{ total: number; items: SignageInspectionRecord[]; page: number; page_size: number }> =>
  api.get('/signage-inspections', { params }).then((r) => r.data);

export const getSignageList = (params: {
  page?: number;
  page_size?: number;
  search?: string;
  category?: string;
  status?: string;
  status_group?: 'all' | 'normal' | 'damaged' | 'removed';
  campus?: string;
  building?: string;
  floor?: string;
  exclude_marked?: boolean;
}): Promise<SignageListResponse> =>
  api.get('/signages', { params }).then((r) => r.data);

export const getSignageStatusCounts = (): Promise<{
  total: number; normal: number; damaged: number; removed: number;
}> => api.get('/signages/status-counts').then((r) => r.data);

export const getSignage = (id: number): Promise<Signage> =>
  api.get(`/signages/${id}`).then((r) => r.data);

export const createSignage = (data: Partial<Signage>): Promise<Signage> =>
  api.post('/signages', data).then((r) => r.data);

export const updateSignage = (
  id: number,
  data: Partial<Signage>,
  oa_number?: string,
  record_history?: boolean,
): Promise<Signage> =>
  api.put(`/signages/${id}`, data, {
    params: {
      oa_number: oa_number || '',
      ...(record_history ? { record_history: true } : {}),
    },
  }).then((r) => r.data);

export const deleteSignage = (id: number): Promise<void> =>
  api.delete(`/signages/${id}`).then((r) => r.data);

export const getSignageHistory = (id: number, params?: {
  page?: number;
  page_size?: number;
}): Promise<SignageHistoryListResponse> =>
  api.get(`/signages/${id}/history`, { params }).then((r) => r.data);

export const getSignagePhotos = (id: number): Promise<SignagePhoto[]> =>
  api.get(`/signages/${id}/photos`).then((r) => r.data);

export const createSignagePhoto = (id: number, data: {
  photo_type: string;
  caption?: string;
}): Promise<SignagePhoto> =>
  api.post(`/signages/${id}/photos`, data).then((r) => r.data);

export const getFloorPlanList = (params?: {
  campus?: string;
  building?: string;
  category?: string;
}): Promise<FloorPlan[]> =>
  api.get('/floor-plans', { params }).then((r) => r.data);

export const getFloorPlan = (id: number): Promise<FloorPlan> =>
  api.get(`/floor-plans/${id}`).then((r) => r.data);

export const createFloorPlan = (data: Partial<FloorPlan>): Promise<FloorPlan> =>
  api.post('/floor-plans', data).then((r) => r.data);

export const deleteFloorPlan = (id: number): Promise<void> =>
  api.delete(`/floor-plans/${id}`).then((r) => r.data);

export const getFloorPlanPoints = (planId: number): Promise<SignagePoint[]> =>
  api.get(`/floor-plans/${planId}/points`).then((r) => r.data);

export const createFloorPlanPoint = (planId: number, data: {
  signage_id: number;
  x_percent: number;
  y_percent: number;
  pin_icon?: string;
  pin_color?: string;
}, excludePointId?: number): Promise<SignagePoint> =>
  api.post(`/floor-plans/${planId}/points`, data, {
    params: excludePointId ? { exclude_point_id: excludePointId } : undefined,
  }).then((r) => r.data);

export const deleteFloorPlanPoint = (pointId: number): Promise<void> =>
  api.delete(`/floor-plans/points/${pointId}`).then((r) => r.data);

export const uploadFloorPlanImage = (planId: number, file: File): Promise<FloorPlan> => {
  const formData = new FormData();
  formData.append('file', file);
  return uploadApi.post(`/floor-plans/${planId}/upload`, formData).then((r) => r.data);
};

export const updateFloorPlan = (planId: number, data: Partial<FloorPlan>): Promise<FloorPlan> =>
  api.put(`/floor-plans/${planId}/image`, data).then((r) => r.data);

export const uploadSignagePhoto = (signageId: number, file: File, photoType: 'design' | 'installation' = 'design'): Promise<{
  message: string;
  file_path: string;
  photo_type: string;
}> => {
  const formData = new FormData();
  formData.append('file', file);
  return uploadApi.post(`/signages/${signageId}/upload?photo_type=${photoType}`, formData).then((r) => r.data);
};
