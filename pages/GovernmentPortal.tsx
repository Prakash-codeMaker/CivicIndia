import React from 'react';
import GovernmentAuth from '../components/GovernmentAuth';

interface AuthData {
  email: string;
  employeeId: string;
  department: string;
  role: string;
  sessionToken: string;
}

const GovernmentPortal: React.FC = () => {
  // Authentication is intentionally unavailable until the server-verified
  // government identity and trusted role-provisioning provider is implemented.
  return <GovernmentAuth />;
};

export default GovernmentPortal;
