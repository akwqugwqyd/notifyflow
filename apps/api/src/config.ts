export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = env.PORT ?? '3000';
  const port = Number(value);

  if (!/^[1-9]\d*$/.test(value) || !Number.isInteger(port) || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return { port };
}
