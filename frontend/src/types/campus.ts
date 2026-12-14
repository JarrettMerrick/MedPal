
export interface Campus {
  id: number;
  name: string;
  description?: string;
  address?: string;
  code?: string;
  is_active: boolean;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  building_count: number;
}

export interface CampusCreate {
  name: string;
  description?: string;
  address?: string;
  code?: string;
  is_active?: boolean;
}

export interface CampusUpdate {
  name?: string;
  description?: string;
  address?: string;
  code?: string;
  is_active?: boolean;
}

export interface Building {
  id: number;
  campus_id: number;
  name: string;
  building_number: string;
  description?: string;
  is_active: boolean;
  campus_name?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  floor_count: number;
}

export interface BuildingCreate {
  campus_id: number;
  name: string;
  building_number: string;
  description?: string;
  is_active?: boolean;
}

export interface BuildingUpdate {
  campus_id?: number;
  name?: string;
  building_number?: string;
  description?: string;
  is_active?: boolean;
}

export interface Floor {
  id: number;
  building_id: number;
  floor_number: string;
  floor_name?: string;
  description?: string;
  is_active: boolean;
  building_name?: string;
  campus_id?: number;
  campus_name?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  area_count: number;
}

export interface FloorCreate {
  building_id: number;
  floor_number: string;
  floor_name?: string;
  description?: string;
  is_active?: boolean;
}

export interface FloorUpdate {
  building_id?: number;
  floor_number?: number;
  floor_name?: string;
  description?: string;
  is_active?: boolean;
}

export interface Area {
  id: number;
  floor_id: number;
  name: string;
  area_type: 'east' | 'west' | 'merged';
  description?: string;
  is_active: boolean;
  floor_name?: string;
  building_id?: number;
  building_name?: string;
  campus_id?: number;
  campus_name?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
}

export interface AreaCreate {
  floor_id: number;
  name: string;
  area_type: 'east' | 'west' | 'merged';
  description?: string;
  is_active?: boolean;
}

export interface AreaUpdate {
  floor_id?: number;
  name?: string;
  area_type?: 'east' | 'west' | 'merged';
  description?: string;
  is_active?: boolean;
}

export interface CampusTreeNode {
  id: number;
  name: string;
  children: BuildingTreeNode[];
}

export interface BuildingTreeNode {
  id: number;
  name: string;
  building_number: string;
  children: FloorTreeNode[];
}

export interface FloorTreeNode {
  id: number;
  floor_number: string;
  floor_name?: string;
  children: AreaTreeNode[];
}

export interface AreaTreeNode {
  id: number;
  name: string;
  area_type: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}