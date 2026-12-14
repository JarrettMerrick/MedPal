
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Descriptions, Modal, Spin } from 'antd';

import { getStaff } from '../api/staff';
import type { Staff } from '../types/staff';
import { WORK_TYPE_HEX, WORK_TYPE_LABELS } from '../types/staff';
import SafeImage from '../components/SafeImage';

interface StaffProfileValue {
  openStaffProfile: (employeeId?: string | null) => void;
}

const StaffProfileContext = createContext<StaffProfileValue>({ openStaffProfile: () => {} });

export const useStaffProfile = () => useContext(StaffProfileContext);

export const StaffProfileProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const openStaffProfile = useCallback((id?: string | null) => {
    const next = (id || '').trim();
    if (!next) return;
    setEmployeeId(next);
  }, []);

  useEffect(() => {
    if (!employeeId) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setStaff(null);
    getStaff(employeeId)
      .then((data) => { if (!cancelled) setStaff(data); })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [employeeId]);

  const close = () => { setEmployeeId(null); setStaff(null); setFailed(false); };

  const photo = staff ? (staff.front_photo || staff.side_photo) : null;

  return (
    <StaffProfileContext.Provider value={{ openStaffProfile }}>
      {children}
      <Modal
        open={Boolean(employeeId)}
        onCancel={close}
        footer={null}
        width={440}
        title="人员简介"
        destroyOnHidden
        styles={{ body: { paddingTop: 20 } }}
      >
        {loading ? (
          <div style={{ padding: '40px 0', textAlign: 'center' }}><Spin /></div>
        ) : failed || !staff ? (
          <div style={{ padding: '24px 0', color: 'var(--text-3)', fontSize: 13 }}>
            未能读取该人员信息（可能已删除，或你无查看权限）。
          </div>
        ) : (
          <>
            <div className="profile-summary">
              <div className="profile-summary__photo">
                {photo ? (
                  <SafeImage
                    src={photo}
                    alt={staff.name}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <span className="person-card__initial">{staff.name.charAt(0)}</span>
                )}
              </div>
              <div className="profile-summary__info">
                <span className="profile-summary__name">{staff.name}</span>
                <span className="person-card__type">
                  <i
                    className="person-card__dot"
                    style={{ background: WORK_TYPE_HEX[staff.work_type] || 'var(--text-3)' }}
                  />
                  {WORK_TYPE_LABELS[staff.work_type] || staff.work_type}
                </span>
                <span className="profile-summary__id">{staff.employee_id}</span>
                {staff.status === 'resigned' && (
                  <span className="person-card__pending">已离职</span>
                )}
              </div>
            </div>

            <Descriptions
              column={1}
              size="small"
              colon={false}
              labelStyle={{ color: 'var(--text-3)', width: 64 }}
            >
              <Descriptions.Item label="科室">{staff.department || '-'}</Descriptions.Item>
              <Descriptions.Item label="职务">{staff.position || '-'}</Descriptions.Item>
              <Descriptions.Item label="职称">{staff.title || '-'}</Descriptions.Item>
            </Descriptions>

            <Link to={`/staff/view/${staff.employee_id}`}>
              <Button type="primary" block style={{ marginTop: 20 }}>查看完整资料</Button>
            </Link>
          </>
        )}
      </Modal>
    </StaffProfileContext.Provider>
  );
};
