import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

describe('environment configuration', () => {
  it('defaults to port 3000', () => {
    expect(readConfig({})).toEqual({ port: 3000 });
  });

  it('accepts a configured TCP port', () => {
    expect(readConfig({ PORT: '8080' })).toEqual({ port: 8080 });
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
