import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config, isSupabaseConfigured } from './config.ts';

function assertConfigured(): void {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase environment variables are not configured on the server.');
  }
}

/**
 * Unauthenticated Supabase client using ONLY the public anon key.
 * Used exclusively for Supabase Auth entrypoints (login, signup, password reset).
 */
export function createAnonAuthClient(): SupabaseClient {
  assertConfigured();
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Request-scoped client bound strictly to the authenticated user's JWT.
 * PostgreSQL Row Level Security (RLS) is ALWAYS enforced on every query executed
 * through this client using auth.uid() and JWT assurance level (aal).
 */
export function createUserScopedClient(accessToken: string): SupabaseClient {
  assertConfigured();
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * RESTRICTED privileged client using SUPABASE_SERVICE_ROLE_KEY.
 *
 * CRITICAL RULE:
 * Never use this client for ordinary hospital user CRUD requests.
 * Ordinary requests MUST use createUserScopedClient(accessToken) so RLS is enforced.
 * This helper is restricted solely to explicitly audited system operations:
 *   1. First-run Super Admin bootstrap check & claim
 *   2. Atomic hospital registration RPC after Auth user signup
 *   3. Single-use staff invitation validation & acceptance
 *   4. Append-only security/failed-login audit log writes when unauthenticated
 *   5. Explicitly authorized Super Admin (aal2-verified) platform operations
 */
export function createRestrictedAdminClient(): SupabaseClient {
  assertConfigured();
  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
