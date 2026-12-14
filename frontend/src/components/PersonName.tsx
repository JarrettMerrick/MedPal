
import React from 'react';

import { useStaffProfile } from '../contexts/StaffProfileContext';

interface PersonNameProps {
  name?: string | null;
  employeeId?: string | null;
  hideId?: boolean;
  className?: string;
}

const PersonName: React.FC<PersonNameProps> = ({ name, employeeId, hideId, className }) => {
  const { openStaffProfile } = useStaffProfile();
  const displayName = (name || '').trim();
  const displayId = (employeeId || '').trim();

  if (!displayName && !displayId) return <span>-</span>;

  if (!displayId) return <span className={className}>{displayName}</span>;

  return (
    <button
      type="button"
      className={`person-name${className ? ` ${className}` : ''}`}
      title="点击查看人员简介"
      onClick={(event) => {
        event.stopPropagation();
        openStaffProfile(displayId);
      }}
    >
      {displayName || displayId}
      {!hideId && <span className="person-name__id">（{displayId}）</span>}
    </button>
  );
};

export default PersonName;
