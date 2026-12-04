export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = env.PORT ?? '3000';
  const port = Number(value);

  if (!/^[1-9]\d*$/.test(value) || !Number.isInteger(port) || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const host = env.HOST ?? (env.NODE_ENV === 'production' ? '::' : '127.0.0.1');
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::', '::1'].includes(host))
    throw new Error('HOST must be a supported bind address');
  return { port, host };
}

export function readDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DATABASE_URL ?? '';
  try {
    const url = new URL(value);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      url.pathname.length <= 1
    ) {
      throw new Error();
    }
  } catch {
    throw new Error('DATABASE_URL must be a PostgreSQL connection URL');
  }
  return value;
}

export function readAdminConfig(env: NodeJS.ProcessEnv = process.env) {
  const origin = env.APP_ORIGIN ?? 'http://127.0.0.1:5173';
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol))
    throw new Error(
      'APP_ORIGIN must be an HTTP(S) origin without a trailing slash',
    );
  const passwordHash = env.ADMIN_PASSWORD_HASH ?? '';
  if (!/^scrypt:[a-f0-9]{64}:[a-f0-9]{128}$/.test(passwordHash))
    throw new Error('Run npm run admin:setup to configure ADMIN_PASSWORD_HASH');
  const secure = env.NODE_ENV === 'production' || url.protocol === 'https:';
  if (secure && url.protocol !== 'https:')
    throw new Error('Production APP_ORIGIN must use HTTPS');
  if (!secure && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('HTTP dashboard access is limited to loopback development');
  return { origin, passwordHash, secure };
}

export type TrustProxySetting = boolean | number | string;

export function readTrustProxy(
  env: NodeJS.ProcessEnv = process.env,
): TrustProxySetting {
  const raw = env.TRUST_PROXY;
  if (raw === undefined || raw === '')
    return 'loopback, linklocal, uniquelocal';
  if (raw === 'false') return false;
  if (/^[1-9]\d*$/.test(raw)) {
    const hops = Number(raw);
    if (Number.isSafeInteger(hops) && hops <= 10) return hops;
  }
  if (
    /^(loopback|linklocal|uniquelocal)(,\s*(loopback|linklocal|uniquelocal))*$/.test(
      raw,
    )
  ) {
    return raw;
  }
  throw new Error(
    'TRUST_PROXY must be false, a hop count (1-10), or trusted subnet names',
  );
}

export type AdminConfig = ReturnType<typeof readAdminConfig>;
