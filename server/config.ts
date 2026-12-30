import dotenv from 'dotenv';

dotenv.config();

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  appUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  superAdminEmail: string;
  superAdminPassword: string;
  cookieSameSiteMode: 'none' | 'lax';
  corsAllowedOrigins: string[];
  paddleEnabled: boolean;
}

export function loadConfig(): ServerConfig {
  const rawSameSite = (process.env.COOKIE_SAMESITE_MODE || 'none').toLowerCase();
  const cookieSameSiteMode = rawSameSite === 'lax' ? 'lax' : 'none';
  const corsRaw = process.env.CORS_ALLOWED_ORIGINS || '';
  const corsAllowedOrigins = corsRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    port: Number(process.env.PORT || 3000),
    nodeEnv: process.env.NODE_ENV || 'development',
    appUrl: process.env.APP_URL || '',
    supabaseUrl: (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || '').trim(),
    supabaseServiceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    superAdminEmail: (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase(),
    superAdminPassword: process.env.SUPER_ADMIN_PASSWORD || '',
    cookieSameSiteMode,
    corsAllowedOrigins,
    paddleEnabled: process.env.PADDLE_ENABLED === 'true',
  };
}

export const config = loadConfig();

export function getMissingSupabaseVars(): string[] {
  const missing: string[] = [];
  if (!config.supabaseUrl) missing.push('SUPABASE_URL');
  if (!config.supabaseAnonKey) missing.push('SUPABASE_ANON_KEY');
  if (!config.supabaseServiceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  return missing;
}

export function isSupabaseConfigured(): boolean {
  return getMissingSupabaseVars().length === 0;
}

export function hasEnvSuperAdminOverride(): boolean {
  return Boolean(config.superAdminEmail && config.superAdminPassword);
}
