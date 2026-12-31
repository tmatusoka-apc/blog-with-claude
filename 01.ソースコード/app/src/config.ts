export interface Config {
  tableName: string;
  port: number;
  debugError: boolean;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const tableName = env.TABLE_NAME;
  if (!tableName) throw new ConfigError('TABLE_NAME is required');

  const rawPort = env.PORT || '8080';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) throw new ConfigError('PORT is invalid');

  return { tableName, port, debugError: env.ENABLE_DEBUG_ERROR === 'true' };
}
