import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { hashPassword, randomToken } from '../src/security.js';

// Writes only the ignored local .env. Never changes a configured account silently.
const path = '.env';
const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
const printHash = process.argv.includes('--print-hash');
if (
  !printHash &&
  /^ADMIN_PASSWORD_HASH=.+$/m.test(current) &&
  !process.argv.includes('--replace')
) {
  console.info(
    'Admin is already configured. Use --replace to change its password.',
  );
} else {
  const password = process.env.NOTIFYFLOW_ADMIN_PASSWORD ?? randomToken();
  if (password.length < 16 || password.length > 256)
    throw new Error('Admin password must be 16..256 characters');
  const hash = await hashPassword(password);
  if (printHash) console.info(`ADMIN_PASSWORD_HASH=${hash}`);
  else {
    const updated = current.replace(/^ADMIN_PASSWORD_HASH=.*\r?\n?/gm, '');
    writeFileSync(path, `${updated.trimEnd()}\nADMIN_PASSWORD_HASH=${hash}\n`, {
      mode: 0o600,
    });
  }
  if (!process.env.NOTIFYFLOW_ADMIN_PASSWORD) {
    // Deliberately displayed once locally; never logged by the running server.
    console.info(
      `Local admin password (save in your password manager): ${password}`,
    );
    if (process.stdin.isTTY) {
      const prompt = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      await prompt.question('Press Enter after saving the password.');
      prompt.close();
    }
  } else console.info('Local admin password hash configured.');
}
