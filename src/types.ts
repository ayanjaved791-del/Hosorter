export type HospitalRole = 'receptionist' | 'doctor' | 'pharmacist' | 'patient';

export interface Membership {
  id: string;
  hospital_id: string;
  hospital_name: string;
  hospital_status: string;
  role_code: HospitalRole;
  is_active: boolean;
}

export interface TotpFactor {
  id: string;
  friendlyName?: string;
  status: string;
}

export interface SessionState {
  user: {
    id: string;
    email: string;
    fullName: string;
  };
  aal: 'aal1' | 'aal2';
  isSuperAdmin: boolean;
  superAdminMfaEnforced: boolean;
  mfaRequired: boolean;
  totpFactors: TotpFactor[];
  memberships: Membership[];
}

export interface SystemStatus {
  supabaseConfigured: boolean;
  schemaReady?: boolean;
  missingVars?: string[];
  bootstrapRequired: boolean;
  paddleEnabled: boolean;
  message?: string;
}
