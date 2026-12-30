-- =============================================================================
-- Hosorter — Migration 0003: Supabase Storage Buckets & Tenant RLS Policies
-- Private bucket for confidential medical files (signed URLs ONLY).
-- Public bucket strictly for hospital logos, doctor photos, and medicine photos.
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'hosorter-private',
    'hosorter-private',
    false,
    15728640, -- 15 MB
    ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
  ),
  (
    'hosorter-public',
    'hosorter-public',
    true,
    5242880, -- 5 MB
    ARRAY['image/png', 'image/jpeg', 'image/webp']
  )
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Object path convention:
--   hosorter-private: <hospital_id>/<patient_id>/<uuid>.<ext>
--   hosorter-public:  <hospital_id>/<category>/<uuid>.<ext>

-- Private medical documents: read allowed ONLY for authorized patient, assigned doctor,
-- or target hospital doctor holding active cross-hospital consent.
CREATE POLICY storage_private_select_authorized ON storage.objects
  FOR SELECT USING (
    bucket_id = 'hosorter-private'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND (storage.foldername(name))[2] ~* '^[0-9a-f-]{36}$'
    AND (
      public.is_own_patient_record(
        ((storage.foldername(name))[1])::uuid,
        ((storage.foldername(name))[2])::uuid
      )
      OR public.is_assigned_doctor(
        ((storage.foldername(name))[1])::uuid,
        ((storage.foldername(name))[2])::uuid
      )
      OR public.has_cross_hospital_consent(
        ((storage.foldername(name))[1])::uuid,
        ((storage.foldername(name))[2])::uuid,
        'documents'
      )
    )
  );

-- Private medical documents: upload allowed only for assigned doctors or hospital admins
CREATE POLICY storage_private_insert_authorized ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'hosorter-private'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND (storage.foldername(name))[2] ~* '^[0-9a-f-]{36}$'
    AND (
      public.is_assigned_doctor(
        ((storage.foldername(name))[1])::uuid,
        ((storage.foldername(name))[2])::uuid
      )
      OR public.has_hospital_role(((storage.foldername(name))[1])::uuid, ARRAY['receptionist'])
    )
  );

-- Public assets: controlled upload by hospital staff within their own hospital prefix
CREATE POLICY storage_public_insert_staff ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'hosorter-public'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND public.has_hospital_role(
      ((storage.foldername(name))[1])::uuid,
      ARRAY['receptionist', 'doctor', 'pharmacist']
    )
  );
