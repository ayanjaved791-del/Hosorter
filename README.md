# Hosorter — Smarter Hospital Management

Production-oriented, multi-tenant Hospital Management SaaS platform built with **React + Vite + TypeScript + Tailwind CSS v4**, an **Express** security gateway, and external **Supabase PostgreSQL + Auth + Storage**.

## Architecture Highlights

- **Strict Multi-Tenant Isolation**: Every hospital-owned table enforces `hospital_id NOT NULL`, composite tenant-safe foreign keys `(hospital_id, id)`, immutability triggers, and `FORCE ROW LEVEL SECURITY` with default-deny policies.
- **JWT-Scoped RLS Execution**: Ordinary application queries run through a per-request Supabase client bound to the authenticated user's JWT so PostgreSQL RLS enforces tenant and role boundaries directly. `SUPABASE_SERVICE_ROLE_KEY` stays strictly server-side and is restricted to narrow, audited system operations.
- **Manual Auth & Super Admin MFA**: Email/password authentication via **Supabase Auth** (no Google/Facebook/social sign-in), hardened `HttpOnly; Secure; SameSite=None; Partitioned` cookies (configurable to `lax` for standalone production), CSRF origin/header checks, login rate limiting/lockout, global session revocation, single-use staff invitations, and mandatory **TOTP MFA (`aal2`)** for Super Admin accounts.
- **Patient Privacy & Consent**: One global patient account connects to multiple isolated hospitals; cross-hospital record access requires explicit, revocable, time-limited `patient_consents` entries logged to immutable `audit_logs`.
- **Two-Tier Storage**: Confidential medical files live in private bucket `hosorter-private` and are served exclusively via 120-second signed URLs after RLS authorization checks. Logos, doctor avatars, and medicine images live in `hosorter-public`.
- **Subscription Lifecycle**: New hospitals receive a 7-day free trial with configurable grace periods and late-fee rules. Paddle automated billing remains intentionally disabled (`PADDLE_ENABLED=false`). Medical records are never deleted due to subscription expiration.

## Setup Instructions

### 1. Environment Variables

Copy `.env.example` to `.env` (or add secrets via your host's environment panel):

```env
APP_URL=https://your-domain.example
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_ANON_KEY=<your-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>
COOKIE_SAMESITE_MODE=none   # Use "lax" for standalone first-party production domains
PADDLE_ENABLED=false
```

Never prefix `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_DB_URL` with `VITE_`.

### 2. Run Supabase SQL Migrations

Run the four migration files in order inside your **Supabase SQL Editor** (or via Supabase CLI):

1. `supabase/migrations/0001_initial_schema.sql`
2. `supabase/migrations/0002_rls_policies.sql`
3. `supabase/migrations/0003_storage_policies.sql`
4. `supabase/migrations/0004_functions_and_audit.sql`

### 3. Configure Supabase Auth

1. Enable **Email** provider (manual email/password).
2. Keep all social providers disabled.
3. Enable **TOTP Multi-Factor Authentication (MFA)** under *Authentication → Sign In / MFA*.
4. Configure your Site URL and Redirect URLs to match `APP_URL`.

### 4. Local Development & Security Tests

```bash
npm install
npm run dev
npm run test:security
```

## First-Run Bootstrap

Start the app against an empty migrated Supabase database. The one-time **Super Admin Setup** form lets you claim platform ownership and immediately enroll a TOTP authenticator app. Setup locks permanently once claimed (or when `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` environment variables are set).

## Backups & Disaster Recovery

- Enable **Daily Encrypted Backups** and **Point-in-Time Recovery (PITR)** in your Supabase dashboard.
- Regularly test restoring backups into a staging project.
- All hospital archives are soft-deleted (`deleted_at`) so clinical records and immutable `audit_logs` remain preserved for legal retention.
