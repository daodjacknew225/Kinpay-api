import { config } from 'dotenv';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

/**
 * Charge le .env du projet (absent en CI : les variables viennent alors du workflow)
 * puis bascule sur la base de test.
 * Utilisé par globalSetup (processus principal) et setupFiles (chaque fichier de test).
 */
export function loadTestEnv(): void {
  config({ path: resolve(__dirname, '../.env'), quiet: true });
  const testUrl = process.env['DATABASE_URL_TEST'];
  if (!testUrl) throw new Error('DATABASE_URL_TEST manquant (voir .env.example).');
  Object.assign(process.env, {
    NODE_ENV: 'test',
    APP_ENV: 'local',
    DATABASE_URL: testUrl,
    STORAGE_DIR: resolve(tmpdir(), 'kinpay-test-storage'),
    AUTH_RATE_LIMIT_MAX: '100000',
    COOKIE_SECURE: 'false',
    LOG_LEVEL: 'silent',
    WEB_ORIGIN: 'http://localhost:4200',
  });
}
