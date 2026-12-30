-- =============================================================================
-- Hosorter — Migration 0004: Transactional RPCs & Immutability Triggers
-- Multi-record atomic operations with pinned search_path.
-- =============================================================================

-- Prevent hospital_id tampering on UPDATE across core tenant tables
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'departments', 'doctor_profiles', 'pharmacist_profiles', 'patient_profiles',
    'appointments', 'medical_records', 'consultations', 'diagnoses',
    'prescriptions', 'medicines', 'inventory_transactions', 'medical_documents'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_immutable_hospital_id ON public.%I;', tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_immutable_hospital_id BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_hospital_id_change();',
      tbl
    );
  END LOOP;
END $$;

-- Atomic hospital self-registration (hospital + settings + 7-day trial + admin membership)
CREATE OR REPLACE FUNCTION public.register_hospital_atomic(
  p_owner_user_id uuid,
  p_name text,
  p_slug text,
  p_email text,
  p_contact_number text,
  p_address text,
  p_city text,
  p_country text,
  p_logo_url text DEFAULT NULL,
  p_logo_storage_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hospital_id uuid;
  v_plan_id uuid;
  v_trial_days integer;
BEGIN
  SELECT default_trial_days INTO v_trial_days FROM public.platform_settings WHERE id = 1;
  v_trial_days := coalesce(v_trial_days, 7);

  SELECT id INTO v_plan_id FROM public.subscription_plans WHERE code = 'hospital' LIMIT 1;
  IF v_plan_id IS NULL THEN
    SELECT id INTO v_plan_id FROM public.subscription_plans ORDER BY monthly_price_cents ASC LIMIT 1;
  END IF;

  INSERT INTO public.hospitals (
    slug, name, email, contact_number, address, city, country,
    logo_url, logo_storage_key, status, created_by
  )
  VALUES (
    p_slug, trim(p_name), lower(trim(p_email)), trim(p_contact_number),
    trim(p_address), trim(p_city), trim(p_country),
    p_logo_url, p_logo_storage_key, 'trial', p_owner_user_id
  )
  RETURNING id INTO v_hospital_id;

  INSERT INTO public.hospital_settings (hospital_id) VALUES (v_hospital_id);

  INSERT INTO public.subscriptions (hospital_id, plan_id, status, trial_starts_at, trial_ends_at)
  VALUES (v_hospital_id, v_plan_id, 'trial', now(), now() + make_interval(days => v_trial_days));

  INSERT INTO public.hospital_memberships (hospital_id, user_id, role_code, invited_by)
  VALUES (v_hospital_id, p_owner_user_id, 'receptionist', p_owner_user_id);

  INSERT INTO public.audit_logs (actor_id, hospital_id, action, resource_type, resource_id, metadata)
  VALUES (
    p_owner_user_id, v_hospital_id, 'hospital.registered', 'hospital',
    v_hospital_id::text, jsonb_build_object('trial_days', v_trial_days)
  );

  RETURN v_hospital_id;
END;
$$;

-- Atomic inventory stock adjustment + immutable ledger transaction
CREATE OR REPLACE FUNCTION public.adjust_medicine_stock(
  p_hospital_id uuid,
  p_medicine_id uuid,
  p_quantity_delta integer,
  p_transaction_type text,
  p_notes text DEFAULT ''
)
RETURNS public.medicines
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_updated public.medicines;
BEGIN
  IF NOT public.has_hospital_role(p_hospital_id, ARRAY['pharmacist']) THEN
    RAISE EXCEPTION 'Forbidden: pharmacist membership required for this hospital';
  END IF;

  IF p_quantity_delta = 0 THEN
    RAISE EXCEPTION 'quantity_delta cannot be zero';
  END IF;

  UPDATE public.medicines
  SET stock_quantity = stock_quantity + p_quantity_delta,
      updated_at = now()
  WHERE id = p_medicine_id
    AND hospital_id = p_hospital_id
    AND stock_quantity + p_quantity_delta >= 0
  RETURNING * INTO v_updated;

  IF v_updated.id IS NULL THEN
    RAISE EXCEPTION 'Medicine not found or insufficient stock for adjustment';
  END IF;

  INSERT INTO public.inventory_transactions (
    hospital_id, medicine_id, actor_id, transaction_type, quantity_delta, quantity_after, notes
  ) VALUES (
    p_hospital_id, p_medicine_id, auth.uid(), p_transaction_type,
    p_quantity_delta, v_updated.stock_quantity, coalesce(p_notes, '')
  );

  INSERT INTO public.audit_logs (actor_id, hospital_id, action, resource_type, resource_id, metadata)
  VALUES (
    auth.uid(), p_hospital_id, 'inventory.adjusted', 'medicine',
    p_medicine_id::text,
    jsonb_build_object('delta', p_quantity_delta, 'after', v_updated.stock_quantity, 'type', p_transaction_type)
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.register_hospital_atomic(uuid, text, text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_hospital_atomic(uuid, text, text, text, text, text, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.adjust_medicine_stock(uuid, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adjust_medicine_stock(uuid, uuid, integer, text, text) TO authenticated;
