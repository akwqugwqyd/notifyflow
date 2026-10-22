import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

describe('environment configuration', () => {
  it('defaults to port 3000', () => {
    expect(readConfig({})).toEqual({ port: 3000, host: '127.0.0.1' });
  });

  it('accepts a configured TCP port', () => {
    expect(readConfig({ PORT: '8080' })).toEqual({
      port: 8080,
      host: '127.0.0.1',
    });
  });
  it('uses a dual-stack production bind and permits explicit bind configuration', () => {
    expect(readConfig({ NODE_ENV: 'production', PORT: '8080' })).toEqual({
      port: 8080,
      host: '::',
    });
    expect(readConfig({ HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
    expect(() => readConfig({ HOST: 'example.com' })).toThrow('HOST');
  });

  it.each(['', '0', '-1', '65536', '3000abc', '1.5', ' 3000 '])(
    'rejects invalid PORT %j before starting a server',
    (port) => {
      expect(() => readConfig({ PORT: port })).toThrow(
        'PORT must be an integer between 1 and 65535',
      );
    },
  );
});
