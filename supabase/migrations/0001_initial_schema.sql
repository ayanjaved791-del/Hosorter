-- =============================================================================
-- Hosorter — Migration 0001: Normalized Multi-Tenant Schema & Integrity
-- Target: Supabase PostgreSQL (pgcrypto + btree_gist recommended)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Core Identity & Platform RBAC
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  username text UNIQUE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  phone text,
  avatar_url text,
  avatar_storage_key text,
  is_active boolean NOT NULL DEFAULT true,
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Isolated Super Admin table — NEVER writable by hospital admins or ordinary users.
-- Enforces platform-owner separation outside hospital_memberships.
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE RESTRICT,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  mfa_enforced boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.roles (
  code text PRIMARY KEY CHECK (code IN ('receptionist', 'doctor', 'pharmacist', 'patient')),
  name text NOT NULL,
  description text NOT NULL
);

INSERT INTO public.roles (code, name, description) VALUES
  ('receptionist', 'Hospital Administrator / Receptionist', 'Manages hospital operations, departments, staff invitations, patients, and appointments.'),
  ('doctor', 'Doctor', 'Manages schedule, authorized patients, consultations, diagnoses, and prescriptions.'),
  ('pharmacist', 'Pharmacist', 'Manages medicine catalogue, pricing, expiry, stock quantities, and movement ledger.'),
  ('patient', 'Patient', 'Connects to multiple hospitals, books appointments, reviews own records, and controls consent.')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.permissions (
  code text PRIMARY KEY,
  description text NOT NULL
);

INSERT INTO public.permissions (code, description) VALUES
  ('hospital:manage', 'Configure hospital profile and settings'),
  ('departments:manage', 'Create, edit, and archive hospital departments'),
  ('staff:invite', 'Create and revoke staff invitations'),
  ('staff:manage', 'Update and deactivate hospital staff memberships'),
  ('patients:manage', 'Register and edit hospital patient profiles'),
  ('patients:read', 'View authorized patient profiles'),
  ('appointments:manage', 'Manage all hospital appointments'),
  ('appointments:respond', 'Accept, reject, or complete assigned appointments'),
  ('appointments:book', 'Request and cancel own appointments'),
  ('medical_records:write', 'Create or update consultations, diagnoses, and medical records'),
  ('medical_records:read', 'View authorized medical records'),
  ('prescriptions:write', 'Create or update prescriptions'),
  ('prescriptions:read', 'View authorized prescriptions'),
  ('pharmacy:manage', 'Create/update medicines and record inventory transactions'),
  ('pharmacy:read', 'View medicine catalogue and stock status'),
  ('audit:read', 'View scoped hospital activity logs'),
  ('consents:manage', 'Grant and revoke own cross-hospital record consent')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_code text NOT NULL REFERENCES public.roles(code) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES public.permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_code, permission_code)
);

INSERT INTO public.role_permissions (role_code, permission_code) VALUES
  ('receptionist', 'hospital:manage'),
  ('receptionist', 'departments:manage'),
  ('receptionist', 'staff:invite'),
  ('receptionist', 'staff:manage'),
  ('receptionist', 'patients:manage'),
  ('receptionist', 'patients:read'),
  ('receptionist', 'appointments:manage'),
  ('receptionist', 'pharmacy:read'),
  ('receptionist', 'audit:read'),
  ('doctor', 'patients:read'),
  ('doctor', 'appointments:respond'),
  ('doctor', 'medical_records:write'),
  ('doctor', 'medical_records:read'),
  ('doctor', 'prescriptions:write'),
  ('doctor', 'prescriptions:read'),
  ('doctor', 'pharmacy:read'),
  ('pharmacist', 'pharmacy:manage'),
  ('pharmacist', 'pharmacy:read'),
  ('pharmacist', 'prescriptions:read'),
  ('patient', 'appointments:book'),
  ('patient', 'medical_records:read'),
  ('patient', 'prescriptions:read'),
  ('patient', 'pharmacy:read'),
  ('patient', 'consents:manage')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Platform Settings & Subscriptions (Paddle Disabled by Default)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  platform_name text NOT NULL DEFAULT 'Hosorter',
  default_trial_days integer NOT NULL DEFAULT 7 CHECK (default_trial_days BETWEEN 1 AND 90),
  late_fee_percent numeric(5,2) NOT NULL DEFAULT 5.00 CHECK (late_fee_percent >= 0 AND late_fee_percent <= 25),
  grace_period_days integer NOT NULL DEFAULT 5 CHECK (grace_period_days BETWEEN 0 AND 60),
  paddle_enabled boolean NOT NULL DEFAULT false,
  support_email text,
  maintenance_banner text,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  monthly_price_cents integer NOT NULL CHECK (monthly_price_cents >= 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  max_doctors integer NOT NULL DEFAULT 25 CHECK (max_doctors > 0),
  max_staff integer NOT NULL DEFAULT 50 CHECK (max_staff > 0),
  max_patients integer NOT NULL DEFAULT 10000 CHECK (max_patients > 0),
  storage_gb integer NOT NULL DEFAULT 25 CHECK (storage_gb > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Standard commercial plan catalogue (pricing metadata only, no fake hospital records)
INSERT INTO public.subscription_plans (code, name, description, monthly_price_cents, max_doctors, max_staff, max_patients, storage_gb) VALUES
  ('clinic', 'Clinic Essentials', 'For independent clinics and specialist practices.', 7900, 10, 20, 5000, 10),
  ('hospital', 'Hospital Standard', 'For mid-size hospitals with multi-department workflows and pharmacy.', 19900, 50, 150, 50000, 100),
  ('enterprise', 'Medical Centre Network', 'For large multi-wing medical centres requiring extended retention.', 49900, 250, 1000, 250000, 500)
ON CONFLICT (code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Multi-Tenant Hospitals & Memberships
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.hospitals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  email text NOT NULL,
  contact_number text NOT NULL,
  address text NOT NULL,
  city text NOT NULL,
  country text NOT NULL,
  logo_url text,
  logo_storage_key text,
  status text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'past_due', 'grace_period', 'suspended', 'cancelled', 'expired')),
  suspended_reason text,
  suspended_at timestamptz,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hospitals_status ON public.hospitals(status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hospitals_email ON public.hospitals(lower(email));

CREATE TABLE IF NOT EXISTS public.hospital_settings (
  hospital_id uuid PRIMARY KEY REFERENCES public.hospitals(id) ON DELETE CASCADE,
  timezone text NOT NULL DEFAULT 'UTC',
  currency text NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  appointment_slot_minutes integer NOT NULL DEFAULT 30 CHECK (appointment_slot_minutes BETWEEN 10 AND 120),
  default_low_stock_threshold integer NOT NULL DEFAULT 15 CHECK (default_low_stock_threshold >= 0),
  require_admin_mfa boolean NOT NULL DEFAULT false,
  allow_patient_self_registration boolean NOT NULL DEFAULT true,
  working_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL UNIQUE REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  plan_id uuid NOT NULL REFERENCES public.subscription_plans(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'past_due', 'grace_period', 'suspended', 'cancelled', 'expired')),
  trial_starts_at timestamptz NOT NULL DEFAULT now(),
  trial_ends_at timestamptz NOT NULL,
  current_period_start timestamptz,
  current_period_end timestamptz,
  grace_period_ends_at timestamptz,
  late_fee_applied_cents integer NOT NULL DEFAULT 0 CHECK (late_fee_applied_cents >= 0),
  paddle_subscription_id text,
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  late_fee_cents integer NOT NULL DEFAULT 0 CHECK (late_fee_cents >= 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  status text NOT NULL CHECK (status IN ('pending', 'recorded', 'overdue', 'refunded', 'void')),
  provider text NOT NULL DEFAULT 'manual' CHECK (provider IN ('manual', 'paddle')),
  external_reference text,
  notes text,
  recorded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_hospital ON public.payments(hospital_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.hospital_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role_code text NOT NULL REFERENCES public.roles(code) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, user_id, role_code),
  UNIQUE (hospital_id, id)
);

CREATE INDEX IF NOT EXISTS idx_memberships_user ON public.hospital_memberships(user_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_memberships_hospital_role ON public.hospital_memberships(hospital_id, role_code) WHERE is_active = true;

-- -----------------------------------------------------------------------------
-- 4. Departments, Staff Invitations & Tenant Profiles
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  description text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, name),
  UNIQUE (hospital_id, id)
);

CREATE TABLE IF NOT EXISTS public.staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  email text NOT NULL,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  role_code text NOT NULL CHECK (role_code IN ('receptionist', 'doctor', 'pharmacist')),
  department_id uuid,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  invited_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  accepted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CONSTRAINT fk_invite_department_same_hospital
    FOREIGN KEY (hospital_id, department_id)
    REFERENCES public.departments(hospital_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_invitations_hospital ON public.staff_invitations(hospital_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_hash ON public.staff_invitations(token_hash) WHERE used_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.doctor_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  department_id uuid,
  full_name text NOT NULL,
  qualifications text NOT NULL DEFAULT '',
  specialization text NOT NULL DEFAULT '',
  years_experience integer NOT NULL DEFAULT 0 CHECK (years_experience >= 0 AND years_experience <= 80),
  biography text NOT NULL DEFAULT '',
  consultation_fee_cents integer NOT NULL DEFAULT 0 CHECK (consultation_fee_cents >= 0),
  avatar_url text,
  avatar_storage_key text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, user_id),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_doctor_department_same_hospital
    FOREIGN KEY (hospital_id, department_id)
    REFERENCES public.departments(hospital_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_doctors_hospital ON public.doctor_profiles(hospital_id, is_active);

CREATE TABLE IF NOT EXISTS public.doctor_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  doctor_id uuid NOT NULL,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  slot_minutes integer NOT NULL DEFAULT 30 CHECK (slot_minutes BETWEEN 10 AND 120),
  is_active boolean NOT NULL DEFAULT true,
  CHECK (end_time > start_time),
  UNIQUE (hospital_id, doctor_id, day_of_week, start_time),
  CONSTRAINT fk_availability_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id)
    REFERENCES public.doctor_profiles(hospital_id, id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.pharmacist_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  license_number text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, user_id),
  UNIQUE (hospital_id, id)
);

CREATE TABLE IF NOT EXISTS public.patient_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  mrn text NOT NULL,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  date_of_birth date,
  gender text CHECK (gender IN ('female', 'male', 'other', 'prefer_not_to_say')),
  phone text,
  email text,
  blood_group text CHECK (blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  allergies text NOT NULL DEFAULT '',
  emergency_contact text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, mrn),
  UNIQUE (hospital_id, user_id),
  UNIQUE (hospital_id, id)
);

CREATE INDEX IF NOT EXISTS idx_patients_hospital ON public.patient_profiles(hospital_id, is_active);
CREATE INDEX IF NOT EXISTS idx_patients_user ON public.patient_profiles(user_id) WHERE user_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Appointments, Clinical Records, Prescriptions & Patient Consent
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  department_id uuid,
  appointment_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'completed', 'cancelled')),
  reason text NOT NULL DEFAULT '',
  rejection_reason text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_appt_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id)
    REFERENCES public.patient_profiles(hospital_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_appt_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id)
    REFERENCES public.doctor_profiles(hospital_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_appt_department_same_hospital
    FOREIGN KEY (hospital_id, department_id)
    REFERENCES public.departments(hospital_id, id)
    ON DELETE SET NULL
);

-- Server/DB-level double-booking prevention for active appointments
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_unique_active_slot
  ON public.appointments (hospital_id, doctor_id, appointment_date, start_time)
  WHERE status IN ('pending', 'confirmed');

CREATE INDEX IF NOT EXISTS idx_appointments_hospital_date ON public.appointments(hospital_id, appointment_date DESC, status);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor ON public.appointments(hospital_id, doctor_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_patient ON public.appointments(hospital_id, patient_id, appointment_date DESC);

CREATE TABLE IF NOT EXISTS public.medical_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  appointment_id uuid,
  record_type text NOT NULL CHECK (record_type IN ('consultation', 'lab_report', 'imaging', 'discharge', 'note')),
  title text NOT NULL CHECK (char_length(trim(title)) >= 2),
  summary text NOT NULL DEFAULT '',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_medrec_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id) REFERENCES public.patient_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_medrec_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id) REFERENCES public.doctor_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_medrec_appt_same_hospital
    FOREIGN KEY (hospital_id, appointment_id) REFERENCES public.appointments(hospital_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_medrec_patient ON public.medical_records(hospital_id, patient_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.consultations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  appointment_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  chief_complaint text NOT NULL DEFAULT '',
  examination_notes text NOT NULL DEFAULT '',
  treatment_plan text NOT NULL DEFAULT '',
  follow_up_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, appointment_id),
  CONSTRAINT fk_consult_appt_same_hospital
    FOREIGN KEY (hospital_id, appointment_id) REFERENCES public.appointments(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_consult_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id) REFERENCES public.patient_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_consult_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id) REFERENCES public.doctor_profiles(hospital_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.diagnoses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  consultation_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  icd_code text,
  diagnosis_name text NOT NULL CHECK (char_length(trim(diagnosis_name)) >= 2),
  severity text NOT NULL DEFAULT 'moderate' CHECK (severity IN ('mild', 'moderate', 'severe', 'critical')),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_diag_consult_same_hospital
    FOREIGN KEY (hospital_id, consultation_id) REFERENCES public.consultations(hospital_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_diag_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id) REFERENCES public.patient_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_diag_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id) REFERENCES public.doctor_profiles(hospital_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  consultation_id uuid,
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  issued_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_rx_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id) REFERENCES public.patient_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_rx_doctor_same_hospital
    FOREIGN KEY (hospital_id, doctor_id) REFERENCES public.doctor_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_rx_consult_same_hospital
    FOREIGN KEY (hospital_id, consultation_id) REFERENCES public.consultations(hospital_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_rx_patient ON public.prescriptions(hospital_id, patient_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.prescription_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  prescription_id uuid NOT NULL,
  medicine_name text NOT NULL CHECK (char_length(trim(medicine_name)) >= 2),
  dosage text NOT NULL,
  frequency text NOT NULL,
  duration text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  CONSTRAINT fk_rxitem_rx_same_hospital
    FOREIGN KEY (hospital_id, prescription_id) REFERENCES public.prescriptions(hospital_id, id) ON DELETE CASCADE
);

-- Explicit, revocable, time-limited patient consent for cross-hospital sharing
CREATE TABLE IF NOT EXISTS public.patient_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  source_hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  source_patient_id uuid NOT NULL,
  target_hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  scope text[] NOT NULL CHECK (array_length(scope, 1) >= 1),
  purpose text NOT NULL CHECK (char_length(trim(purpose)) >= 3),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_hospital_id <> target_hospital_id),
  CHECK (expires_at > created_at),
  CONSTRAINT fk_consent_source_patient
    FOREIGN KEY (source_hospital_id, source_patient_id)
    REFERENCES public.patient_profiles(hospital_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_consents_patient ON public.patient_consents(patient_user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_consents_target ON public.patient_consents(target_hospital_id, source_hospital_id) WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- 6. Pharmacy Catalogue & Immutable Inventory Transactions (NO online checkout)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.medicine_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, name),
  UNIQUE (hospital_id, id)
);

CREATE TABLE IF NOT EXISTS public.medicines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  category_id uuid,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  description text NOT NULL DEFAULT '',
  manufacturer text NOT NULL DEFAULT '',
  batch_number text NOT NULL DEFAULT '',
  unit_price_cents integer NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  stock_quantity integer NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  low_stock_threshold integer NOT NULL DEFAULT 15 CHECK (low_stock_threshold >= 0),
  expiry_date date NOT NULL,
  image_url text,
  image_storage_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  CONSTRAINT fk_medicine_category_same_hospital
    FOREIGN KEY (hospital_id, category_id) REFERENCES public.medicine_categories(hospital_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_medicines_hospital ON public.medicines(hospital_id, expiry_date);

CREATE TABLE IF NOT EXISTS public.inventory_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  medicine_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  transaction_type text NOT NULL CHECK (transaction_type IN ('restock', 'dispense', 'adjustment', 'expired_writeoff', 'initial')),
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  quantity_after integer NOT NULL CHECK (quantity_after >= 0),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_invtx_medicine_same_hospital
    FOREIGN KEY (hospital_id, medicine_id) REFERENCES public.medicines(hospital_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_invtx_hospital_medicine ON public.inventory_transactions(hospital_id, medicine_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 7. Confidential File Metadata (Binaries NEVER stored in PostgreSQL)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.medical_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES public.hospitals(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  record_id uuid,
  bucket_name text NOT NULL DEFAULT 'hosorter-private' CHECK (bucket_name = 'hosorter-private'),
  storage_key text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 15728640),
  document_type text NOT NULL CHECK (document_type IN ('prescription', 'lab_report', 'imaging', 'referral', 'other')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_doc_patient_same_hospital
    FOREIGN KEY (hospital_id, patient_id) REFERENCES public.patient_profiles(hospital_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_doc_record_same_hospital
    FOREIGN KEY (hospital_id, record_id) REFERENCES public.medical_records(hospital_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_docs_hospital_patient ON public.medical_documents(hospital_id, patient_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 8. Notifications & Immutable Append-Only Audit Logs
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid REFERENCES public.hospitals(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  category text NOT NULL DEFAULT 'system' CHECK (category IN ('appointment', 'prescription', 'inventory', 'consent', 'subscription', 'security', 'system')),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications(recipient_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  hospital_id uuid REFERENCES public.hospitals(id) ON DELETE SET NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  request_id text,
  ip_address text,
  outcome text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failure')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_hospital_time ON public.audit_logs(hospital_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor_time ON public.audit_logs(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON public.audit_logs(action, created_at DESC);
