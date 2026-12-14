
import React from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission } from '../utils/permissions';

const RoleGuard: React.FC<{
  children: React.ReactNode;
  permissions?: string[];
  allowSelf?: boolean;
}> = ({ children, permissions, allowSelf = false }) => {
  const { user, isLoading } = useAuth();
  const params = useParams();
  if (isLoading) {
    return null;
  }
  if (!user) {
    return <Navigate to="/dashboard" replace />;
  }
  const isSelf = allowSelf && params.id != null && user.employee_id === params.id;
  if (permissions && permissions.length > 0 && (isSelf || hasAnyPermission(user, ...permissions))) {
    return <>{children}</>;
  }
  return <Navigate to="/dashboard" replace />;
};

export default RoleGuard;
