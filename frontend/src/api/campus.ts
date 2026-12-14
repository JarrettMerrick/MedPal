import api from './client';
import type {
  Campus, Building, Floor, Area,
  CampusCreate, CampusUpdate,
  BuildingCreate, BuildingUpdate,
  FloorCreate, FloorUpdate,
  AreaCreate, AreaUpdate,
  CampusTreeNode,
  PaginatedResponse,
} from '../types/campus';

export const campusApi = {
  
  getCampuses: async (page: number = 1, pageSize: number = 20, search?: string): Promise<PaginatedResponse<Campus>> => {
    const params = new URLSearchParams();
    params.append('page', page.toString());
    params.append('page_size', pageSize.toString());
    if (search) params.append('search', search);
    
    const response = await api.get(`campus?${params.toString()}`);
    return response.data;
  },

  getAllCampuses: async () => {
    const response = await api.get('campus/all');
    return response.data;
  },

  getCampusTree: async (): Promise<CampusTreeNode[]> => {
    const response = await api.get('campus/tree');
    return response.data;
  },

  getCampus: async (id: number): Promise<Campus> => {
    const response = await api.get(`campus/${id}`);
    return response.data;
  },

  createCampus: async (data: CampusCreate): Promise<Campus> => {
    const response = await api.post('campus', data);
    return response.data;
  },

  updateCampus: async (id: number, data: CampusUpdate): Promise<Campus> => {
    const response = await api.put(`campus/${id}`, data);
    return response.data;
  },

  deleteCampus: async (id: number) => {
    const response = await api.delete(`campus/${id}`);
    return response.data;
  },

  
  getBuildings: async (campusId: number, page: number = 1, pageSize: number = 20, search?: string): Promise<PaginatedResponse<Building>> => {
    const params = new URLSearchParams();
    params.append('page', page.toString());
    params.append('page_size', pageSize.toString());
    if (search) params.append('search', search);
    
    const response = await api.get(`campus/${campusId}/buildings?${params.toString()}`);
    return response.data;
  },

  getBuilding: async (id: number): Promise<Building> => {
    const response = await api.get(`campus/buildings/${id}`);
    return response.data;
  },

  createBuilding: async (data: BuildingCreate): Promise<Building> => {
    const response = await api.post('campus/buildings', data);
    return response.data;
  },

  updateBuilding: async (id: number, data: BuildingUpdate): Promise<Building> => {
    const response = await api.put(`campus/buildings/${id}`, data);
    return response.data;
  },

  deleteBuilding: async (id: number) => {
    const response = await api.delete(`campus/buildings/${id}`);
    return response.data;
  },

  
  getFloors: async (buildingId: number, page: number = 1, pageSize: number = 20): Promise<PaginatedResponse<Floor>> => {
    const params = new URLSearchParams();
    params.append('page', page.toString());
    params.append('page_size', pageSize.toString());
    
    const response = await api.get(`campus/buildings/${buildingId}/floors?${params.toString()}`);
    return response.data;
  },

  getFloor: async (id: number): Promise<Floor> => {
    const response = await api.get(`campus/floors/${id}`);
    return response.data;
  },

  createFloor: async (data: FloorCreate): Promise<Floor> => {
    const response = await api.post('campus/floors', data);
    return response.data;
  },

  updateFloor: async (id: number, data: FloorUpdate): Promise<Floor> => {
    const response = await api.put(`campus/floors/${id}`, data);
    return response.data;
  },

  deleteFloor: async (id: number) => {
    const response = await api.delete(`campus/floors/${id}`);
    return response.data;
  },

  
  getAreas: async (floorId: number, page: number = 1, pageSize: number = 20): Promise<PaginatedResponse<Area>> => {
    const params = new URLSearchParams();
    params.append('page', page.toString());
    params.append('page_size', pageSize.toString());
    
    const response = await api.get(`campus/floors/${floorId}/areas?${params.toString()}`);
    return response.data;
  },

  getArea: async (id: number): Promise<Area> => {
    const response = await api.get(`campus/areas/${id}`);
    return response.data;
  },

  createArea: async (data: AreaCreate): Promise<Area> => {
    const response = await api.post('campus/areas', data);
    return response.data;
  },

  updateArea: async (id: number, data: AreaUpdate): Promise<Area> => {
    const response = await api.put(`campus/areas/${id}`, data);
    return response.data;
  },

  deleteArea: async (id: number) => {
    const response = await api.delete(`campus/areas/${id}`);
    return response.data;
  },
};