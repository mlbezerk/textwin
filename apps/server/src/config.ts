export interface Config {
  /** Where this server is reached, without a trailing slash, e.g. https://textwin.example.org */
  publicUrl: string;
  port: number;
  databaseUrl: string;
  /** Master secret. Encryption and hashing keys are derived from it. */
  secret: string;
  /** Password for the admin pages. Unset: the admin pages are turned off. */
  adminPassword: string | null;
  maxUploadMb: number;
  maxFiles: number;
  sessionHours: number;
  /** Allow http:// platform addresses (for local testing only). */
  allowInsecurePlatforms: boolean;
  /** Keep the student's original files so teachers can open them. */
  keepFiles: boolean;
  trustProxy: boolean;
  /** Time zone for times shown on pages, e.g. America/New_York. */
  timeZone: string;
}

const num = (v: string | undefined, fallback: number, min: number, max: number) => {
  const n = v === undefined || v === '' ? fallback : Number(v);
  if (!Number.isFinite(n) || n < min || n > max)
    throw new Error(`Expected a number from ${min} to ${max}, got "${v}".`);
  return n;
};
const bool = (v: string | undefined, fallback: boolean) =>
  v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

function zone(z: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return z;
  } catch {
    throw new Error(`TIMEZONE "${z}" is not a time zone name like America/New_York.`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing = ['DATABASE_URL', 'TEXTWIN_SECRET'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Set ${missing.join(' and ')} before starting Textwin.`);
  const secret = env.TEXTWIN_SECRET!;
  if (secret.length < 32)
    throw new Error('TEXTWIN_SECRET must be at least 32 characters. Try: openssl rand -base64 48');
  const port = num(env.PORT, 3000, 1, 65535);
  const railway = env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : undefined;
  const publicUrl = (env.PUBLIC_URL || railway || `http://localhost:${port}`).replace(/\/+$/, '');
  const admin = env.ADMIN_PASSWORD || null;
  if (admin !== null && admin.length < 12)
    throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  return {
    publicUrl,
    port,
    databaseUrl: env.DATABASE_URL!,
    secret,
    adminPassword: admin,
    maxUploadMb: num(env.MAX_UPLOAD_MB, 25, 1, 200),
    maxFiles: num(env.MAX_FILES, 5, 1, 20),
    sessionHours: num(env.SESSION_HOURS, 4, 1, 24),
    allowInsecurePlatforms: bool(env.ALLOW_INSECURE_PLATFORMS, false),
    keepFiles: bool(env.KEEP_FILES, true),
    trustProxy: bool(env.TRUST_PROXY, !!env.RAILWAY_PUBLIC_DOMAIN),
    timeZone: zone(env.TIMEZONE || 'UTC'),
  };
}
