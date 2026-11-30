import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadTestEnv } from './load-env';

/** Applique les migrations sur la base de test avant la suite. */
export default function globalSetup(): void {
  loadTestEnv();
  if (!/kinpay_test/.test(process.env['DATABASE_URL'] ?? '')) {
    throw new Error('Par sécurité, la base de test doit s’appeler kinpay_test.');
  }
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: process.env,
    stdio: 'pipe',
  });
}
