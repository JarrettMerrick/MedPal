
export interface StaffCard {
  id: number;
  entity_type: 'doctor' | 'nurse' | 'technician' | 'admin';
  entity_id: string;
  card_photo: string;
  status: 'pending' | 'confirmed' | 'rejected';
  uploaded_by: string;
  uploaded_at: string;
  confirmed_by: string | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  reject_reason: string | null;
  can_confirm?: boolean;
}

export interface StaffCardListResponse {
  total: number;
  items: StaffCard[];
  page: number;
  page_size: number;
}
