-- =============================================================================
-- Hosorter — Migration 0002: Helper Functions, Audit Immutability & FORCE RLS
-- Every sensitive table enforces Row Level Security with default-deny semantics.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Security Helper Functions (Pinned search_path, minimal privilege)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_super_admin_aal2()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = auth.uid()
      AND pa.is_active = true
      AND (
        pa.mfa_enforced = false
        OR coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_hospital_member(p_hospital_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.hospital_memberships hm
    WHERE hm.hospital_id = p_hospital_id
      AND hm.user_id = auth.uid()
      AND hm.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.has_hospital_role(p_hospital_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.hospital_memberships hm
    WHERE hm.hospital_id = p_hospital_id
      AND hm.user_id = auth.uid()
      AND hm.is_active = true
      AND hm.role_code = ANY (p_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_own_patient_record(p_hospital_id uuid, p_patient_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.patient_profiles pp
    WHERE pp.hospital_id = p_hospital_id
      AND pp.id = p_patient_id
      AND pp.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_doctor(p_hospital_id uuid, p_patient_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.doctor_profiles dp
    WHERE dp.hospital_id = p_hospital_id
      AND dp.user_id = auth.uid()
      AND dp.is_active = true
      AND (
        EXISTS (
          SELECT 1 FROM public.appointments a
          WHERE a.hospital_id = p_hospital_id
            AND a.doctor_id = dp.id
            AND a.patient_id = p_patient_id
        )
        OR EXISTS (
          SELECT 1 FROM public.medical_records mr
          WHERE mr.hospital_id = p_hospital_id
            AND mr.doctor_id = dp.id
            AND mr.patient_id = p_patient_id
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.has_cross_hospital_consent(
  p_source_hospital_id uuid,
  p_source_patient_id uuid,
  p_required_scope text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.patient_consents pc
    JOIN public.hospital_memberships hm
      ON hm.hospital_id = pc.target_hospital_id
     AND hm.user_id = auth.uid()
     AND hm.is_active = true
     AND hm.role_code = 'doctor'
    WHERE pc.source_hospital_id = p_source_hospital_id
      AND pc.source_patient_id = p_source_patient_id
      AND pc.revoked_at IS NULL
      AND pc.expires_at > now()
      AND p_required_scope = ANY (pc.scope)
  );
$$;

REVOKE ALL ON FUNCTION public.is_super_admin_aal2() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_hospital_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_hospital_role(uuid, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_own_patient_record(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_doctor(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_cross_hospital_consent(uuid, uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.is_super_admin_aal2() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_hospital_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_hospital_role(uuid, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_own_patient_record(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_assigned_doctor(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_cross_hospital_consent(uuid, uuid, text) TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Immutable Audit Log Protection Trigger
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are prohibited';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM anon, authenticated;

-- Prevent updating hospital_id on tenant-owned records after insert
CREATE OR REPLACE FUNCTION public.prevent_hospital_id_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.hospital_id <> OLD.hospital_id THEN
    RAISE EXCEPTION 'hospital_id is immutable once assigned';
  END IF;
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Enable & FORCE Row Level Security on ALL Sensitive Tables
-- -----------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins FORCE ROW LEVEL SECURITY;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_plans FORCE ROW LEVEL SECURITY;

ALTER TABLE public.hospitals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospitals FORCE ROW LEVEL SECURITY;

ALTER TABLE public.hospital_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.hospital_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_invitations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.doctor_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.doctor_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_availability FORCE ROW LEVEL SECURITY;

ALTER TABLE public.pharmacist_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pharmacist_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.patient_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.medical_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medical_records FORCE ROW LEVEL SECURITY;

ALTER TABLE public.consultations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consultations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.diagnoses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diagnoses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.prescription_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescription_items FORCE ROW LEVEL SECURITY;

ALTER TABLE public.patient_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_consents FORCE ROW LEVEL SECURITY;

ALTER TABLE public.medicine_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medicine_categories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.medicines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medicines FORCE ROW LEVEL SECURITY;

ALTER TABLE public.inventory_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_transactions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.medical_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medical_documents FORCE ROW LEVEL SECURITY;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. Explicit Restrictive Policies (Default-Deny)
-- -----------------------------------------------------------------------------

-- profiles
CREATE POLICY profiles_select_self_or_admin ON public.profiles
  FOR SELECT USING (
    id = auth.uid()
    OR public.is_super_admin_aal2()
    OR EXISTS (
      SELECT 1 FROM public.hospital_memberships mine
      JOIN public.hospital_memberships theirs ON theirs.hospital_id = mine.hospital_id
      WHERE mine.user_id = auth.uid() AND mine.is_active = true
        AND theirs.user_id = profiles.id
        AND mine.role_code IN ('receptionist', 'doctor')
    )
  );
CREATE POLICY profiles_update_self ON public.profiles
  FOR UPDATE USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- platform_admins (read-own or Super Admin aal2 only; NO INSERT/UPDATE/DELETE from authenticated)
CREATE POLICY platform_admins_select_self_or_sa ON public.platform_admins
  FOR SELECT USING (user_id = auth.uid() OR public.is_super_admin_aal2());

-- platform_settings
CREATE POLICY platform_settings_select_sa ON public.platform_settings
  FOR SELECT USING (public.is_super_admin_aal2());
CREATE POLICY platform_settings_update_sa ON public.platform_settings
  FOR UPDATE USING (public.is_super_admin_aal2()) WITH CHECK (public.is_super_admin_aal2());

-- subscription_plans (readable by authenticated users, writable only by Super Admin aal2)
CREATE POLICY plans_select_auth ON public.subscription_plans
  FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY plans_manage_sa ON public.subscription_plans
  FOR ALL USING (public.is_super_admin_aal2()) WITH CHECK (public.is_super_admin_aal2());

-- hospitals
CREATE POLICY hospitals_select_member_or_sa ON public.hospitals
  FOR SELECT USING (
    public.is_super_admin_aal2()
    OR public.is_hospital_member(id)
    OR (deleted_at IS NULL AND status IN ('trial', 'active'))
  );
CREATE POLICY hospitals_update_admin_or_sa ON public.hospitals
  FOR UPDATE USING (
    public.is_super_admin_aal2()
    OR public.has_hospital_role(id, ARRAY['receptionist'])
  ) WITH CHECK (
    public.is_super_admin_aal2()
    OR public.has_hospital_role(id, ARRAY['receptionist'])
  );

-- hospital_settings
CREATE POLICY hsettings_select_member_or_sa ON public.hospital_settings
  FOR SELECT USING (public.is_hospital_member(hospital_id) OR public.is_super_admin_aal2());
CREATE POLICY hsettings_update_admin_or_sa ON public.hospital_settings
  FOR UPDATE USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2())
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2());

-- subscriptions & payments
CREATE POLICY subscriptions_select_admin_or_sa ON public.subscriptions
  FOR SELECT USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2());
CREATE POLICY subscriptions_manage_sa ON public.subscriptions
  FOR ALL USING (public.is_super_admin_aal2()) WITH CHECK (public.is_super_admin_aal2());

CREATE POLICY payments_select_admin_or_sa ON public.payments
  FOR SELECT USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2());
CREATE POLICY payments_manage_sa ON public.payments
  FOR ALL USING (public.is_super_admin_aal2()) WITH CHECK (public.is_super_admin_aal2());

-- hospital_memberships (NEVER allows writing 'super_admin' — blocked by FK too)
CREATE POLICY memberships_select_self_admin_or_sa ON public.hospital_memberships
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR public.is_super_admin_aal2()
  );
CREATE POLICY memberships_update_admin_or_sa ON public.hospital_memberships
  FOR UPDATE USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2())
  WITH CHECK (
    (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2())
    AND role_code IN ('receptionist', 'doctor', 'pharmacist', 'patient')
  );
CREATE POLICY memberships_delete_admin_or_sa ON public.hospital_memberships
  FOR DELETE USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2());

-- departments
CREATE POLICY departments_select_member ON public.departments
  FOR SELECT USING (public.is_hospital_member(hospital_id) OR public.is_super_admin_aal2());
CREATE POLICY departments_manage_admin ON public.departments
  FOR ALL USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']))
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']));

-- staff_invitations (receptionist only within own hospital)
CREATE POLICY invitations_select_admin ON public.staff_invitations
  FOR SELECT USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']) OR public.is_super_admin_aal2());
CREATE POLICY invitations_insert_admin ON public.staff_invitations
  FOR INSERT WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']) AND invited_by = auth.uid());
CREATE POLICY invitations_update_admin ON public.staff_invitations
  FOR UPDATE USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']))
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']));

-- doctor_profiles & availability
CREATE POLICY doctors_select_member ON public.doctor_profiles
  FOR SELECT USING (public.is_hospital_member(hospital_id) OR public.is_super_admin_aal2());
CREATE POLICY doctors_insert_admin ON public.doctor_profiles
  FOR INSERT WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']));
CREATE POLICY doctors_update_admin_or_self ON public.doctor_profiles
  FOR UPDATE USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
  ) WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
  );

CREATE POLICY availability_select_member ON public.doctor_availability
  FOR SELECT USING (public.is_hospital_member(hospital_id) OR public.is_super_admin_aal2());
CREATE POLICY availability_manage_owner_or_admin ON public.doctor_availability
  FOR ALL USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = doctor_availability.hospital_id
        AND dp.id = doctor_availability.doctor_id
        AND dp.user_id = auth.uid()
    )
  ) WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = doctor_availability.hospital_id
        AND dp.id = doctor_availability.doctor_id
        AND dp.user_id = auth.uid()
    )
  );

-- pharmacist_profiles
CREATE POLICY pharmacists_select_staff ON public.pharmacist_profiles
  FOR SELECT USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist', 'pharmacist'])
    OR public.is_super_admin_aal2()
  );
CREATE POLICY pharmacists_manage_admin ON public.pharmacist_profiles
  FOR ALL USING (public.has_hospital_role(hospital_id, ARRAY['receptionist']))
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['receptionist']));

-- patient_profiles (strict isolation: receptionist, assigned doctor, or self)
CREATE POLICY patients_select_authorized ON public.patient_profiles
  FOR SELECT USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
    OR public.is_assigned_doctor(hospital_id, id)
    OR public.has_cross_hospital_consent(hospital_id, id, 'medical_records')
  );
CREATE POLICY patients_insert_admin_or_self ON public.patient_profiles
  FOR INSERT WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
  );
CREATE POLICY patients_update_admin_or_self ON public.patient_profiles
  FOR UPDATE USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
  ) WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR user_id = auth.uid()
  );

-- appointments
CREATE POLICY appointments_select_authorized ON public.appointments
  FOR SELECT USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR public.is_own_patient_record(hospital_id, patient_id)
    OR EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = appointments.hospital_id
        AND dp.id = appointments.doctor_id
        AND dp.user_id = auth.uid()
    )
  );
CREATE POLICY appointments_insert_admin_or_patient ON public.appointments
  FOR INSERT WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR public.is_own_patient_record(hospital_id, patient_id)
  );
CREATE POLICY appointments_update_authorized ON public.appointments
  FOR UPDATE USING (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR public.is_own_patient_record(hospital_id, patient_id)
    OR EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = appointments.hospital_id
        AND dp.id = appointments.doctor_id
        AND dp.user_id = auth.uid()
    )
  ) WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    OR (public.is_own_patient_record(hospital_id, patient_id) AND status = 'cancelled')
    OR EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = appointments.hospital_id
        AND dp.id = appointments.doctor_id
        AND dp.user_id = auth.uid()
    )
  );

-- medical_records (Pharmacist & Receptionist CANNOT mutate; cross-hospital requires explicit consent)
CREATE POLICY medrec_select_authorized ON public.medical_records
  FOR SELECT USING (
    public.is_own_patient_record(hospital_id, patient_id)
    OR public.is_assigned_doctor(hospital_id, patient_id)
    OR public.has_cross_hospital_consent(hospital_id, patient_id, 'medical_records')
  );
CREATE POLICY medrec_insert_doctor ON public.medical_records
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = medical_records.hospital_id
        AND dp.id = medical_records.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );
CREATE POLICY medrec_update_doctor ON public.medical_records
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = medical_records.hospital_id
        AND dp.id = medical_records.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = medical_records.hospital_id
        AND dp.id = medical_records.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );

-- consultations & diagnoses (Doctor writes only; Patient reads own or consented doctor reads)
CREATE POLICY consult_select_authorized ON public.consultations
  FOR SELECT USING (
    public.is_own_patient_record(hospital_id, patient_id)
    OR public.is_assigned_doctor(hospital_id, patient_id)
    OR public.has_cross_hospital_consent(hospital_id, patient_id, 'medical_records')
  );
CREATE POLICY consult_write_doctor ON public.consultations
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = consultations.hospital_id
        AND dp.id = consultations.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = consultations.hospital_id
        AND dp.id = consultations.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );

CREATE POLICY diag_select_authorized ON public.diagnoses
  FOR SELECT USING (
    public.is_own_patient_record(hospital_id, patient_id)
    OR public.is_assigned_doctor(hospital_id, patient_id)
    OR public.has_cross_hospital_consent(hospital_id, patient_id, 'medical_records')
  );
CREATE POLICY diag_write_doctor ON public.diagnoses
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = diagnoses.hospital_id
        AND dp.id = diagnoses.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = diagnoses.hospital_id
        AND dp.id = diagnoses.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );

-- prescriptions & items (Pharmacist can READ own hospital prescriptions to verify, NEVER modify)
CREATE POLICY rx_select_authorized ON public.prescriptions
  FOR SELECT USING (
    public.is_own_patient_record(hospital_id, patient_id)
    OR public.is_assigned_doctor(hospital_id, patient_id)
    OR public.has_hospital_role(hospital_id, ARRAY['pharmacist'])
    OR public.has_cross_hospital_consent(hospital_id, patient_id, 'prescriptions')
  );
CREATE POLICY rx_write_doctor ON public.prescriptions
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = prescriptions.hospital_id
        AND dp.id = prescriptions.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.doctor_profiles dp
      WHERE dp.hospital_id = prescriptions.hospital_id
        AND dp.id = prescriptions.doctor_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );

CREATE POLICY rx_items_select_authorized ON public.prescription_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions rx
      WHERE rx.hospital_id = prescription_items.hospital_id
        AND rx.id = prescription_items.prescription_id
    )
  );
CREATE POLICY rx_items_write_doctor ON public.prescription_items
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions rx
      JOIN public.doctor_profiles dp
        ON dp.hospital_id = rx.hospital_id AND dp.id = rx.doctor_id
      WHERE rx.hospital_id = prescription_items.hospital_id
        AND rx.id = prescription_items.prescription_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.prescriptions rx
      JOIN public.doctor_profiles dp
        ON dp.hospital_id = rx.hospital_id AND dp.id = rx.doctor_id
      WHERE rx.hospital_id = prescription_items.hospital_id
        AND rx.id = prescription_items.prescription_id
        AND dp.user_id = auth.uid()
        AND dp.is_active = true
    )
  );

-- patient_consents (Patient owns grants/revocations; target/source doctors can view active consent)
CREATE POLICY consents_select_authorized ON public.patient_consents
  FOR SELECT USING (
    patient_user_id = auth.uid()
    OR public.has_hospital_role(target_hospital_id, ARRAY['doctor'])
    OR public.has_hospital_role(source_hospital_id, ARRAY['receptionist', 'doctor'])
    OR public.is_super_admin_aal2()
  );
CREATE POLICY consents_insert_patient ON public.patient_consents
  FOR INSERT WITH CHECK (
    patient_user_id = auth.uid()
    AND public.is_own_patient_record(source_hospital_id, source_patient_id)
  );
CREATE POLICY consents_update_patient ON public.patient_consents
  FOR UPDATE USING (patient_user_id = auth.uid())
  WITH CHECK (patient_user_id = auth.uid());

-- medicines, categories & inventory transactions
CREATE POLICY medcat_select_member ON public.medicine_categories
  FOR SELECT USING (public.is_hospital_member(hospital_id));
CREATE POLICY medcat_manage_pharmacist ON public.medicine_categories
  FOR ALL USING (public.has_hospital_role(hospital_id, ARRAY['pharmacist']))
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['pharmacist']));

CREATE POLICY meds_select_member ON public.medicines
  FOR SELECT USING (public.is_hospital_member(hospital_id));
CREATE POLICY meds_manage_pharmacist ON public.medicines
  FOR ALL USING (public.has_hospital_role(hospital_id, ARRAY['pharmacist']))
  WITH CHECK (public.has_hospital_role(hospital_id, ARRAY['pharmacist']));

CREATE POLICY invtx_select_staff ON public.inventory_transactions
  FOR SELECT USING (public.has_hospital_role(hospital_id, ARRAY['pharmacist', 'receptionist']));
CREATE POLICY invtx_insert_pharmacist ON public.inventory_transactions
  FOR INSERT WITH CHECK (
    public.has_hospital_role(hospital_id, ARRAY['pharmacist'])
    AND actor_id = auth.uid()
  );

-- medical_documents (private metadata only)
CREATE POLICY docs_select_authorized ON public.medical_documents
  FOR SELECT USING (
    public.is_own_patient_record(hospital_id, patient_id)
    OR public.is_assigned_doctor(hospital_id, patient_id)
    OR public.has_cross_hospital_consent(hospital_id, patient_id, 'documents')
  );
CREATE POLICY docs_insert_doctor_or_admin ON public.medical_documents
  FOR INSERT WITH CHECK (
    uploaded_by = auth.uid()
    AND (
      public.is_assigned_doctor(hospital_id, patient_id)
      OR public.has_hospital_role(hospital_id, ARRAY['receptionist'])
    )
  );

-- notifications
CREATE POLICY notif_select_recipient ON public.notifications
  FOR SELECT USING (recipient_user_id = auth.uid());
CREATE POLICY notif_update_recipient ON public.notifications
  FOR UPDATE USING (recipient_user_id = auth.uid())
  WITH CHECK (recipient_user_id = auth.uid());

-- audit_logs (APPEND-ONLY: Super Admin aal2 sees all, receptionist sees own hospital; nobody can UPDATE/DELETE)
CREATE POLICY audit_select_scoped ON public.audit_logs
  FOR SELECT USING (
    public.is_super_admin_aal2()
    OR (hospital_id IS NOT NULL AND public.has_hospital_role(hospital_id, ARRAY['receptionist']))
  );
CREATE POLICY audit_insert_authenticated ON public.audit_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL AND actor_id = auth.uid());
