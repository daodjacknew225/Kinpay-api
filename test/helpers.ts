import type { LoginResponse } from '../src/domain';
import type { AdminStatus } from '@prisma/client';
import request from 'supertest';
import { seedBase } from '../prisma/seed-base';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { testOutbox } from '../src/lib/mailer';
import { prisma } from '../src/lib/prisma';

export const app = createApp();
export const db = prisma();
export const PASSWORD = 'Kinshasa-Test-2026';

/** Vide toutes les tables (TRUNCATE n'est pas concerné par le trigger UPDATE/DELETE) puis rejoue le seed de base. */
export async function resetDb(): Promise<void> {
  const tables = await db.$queryRaw<{ name: string }[]>`
    SELECT TABLE_NAME AS name FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> '_prisma_migrations'`;
  // Même connexion pour toutes les requêtes : la désactivation des clés étrangères vaut pour la session.
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of tables) await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${t.name}\``);
    await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
  });
  await seedBase(db);
  testOutbox.length = 0;
}

let counter = 0;

export async function createAdmin(
  roleName: string,
  opts: { status?: AdminStatus; mustChangePassword?: boolean; password?: string } = {},
) {
  counter += 1;
  const role = await db.role.findUniqueOrThrow({ where: { name: roleName } });
  return db.admin.create({
    data: {
      firstName: 'Test',
      lastName: `Admin${counter}`,
      email: `admin${counter}@test.kinpay.cd`,
      passwordHash: await hashPassword(opts.password ?? PASSWORD),
      roleId: role.id,
      status: opts.status ?? 'ACTIVE',
      mustChangePassword: opts.mustChangePassword ?? false,
    },
  });
}

/** Extrait les cookies « nom=valeur » d'une réponse. */
export function cookiesOf(res: request.Response): Record<string, string> {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const out: Record<string, string> = {};
  for (const c of raw ?? []) {
    const [pair] = c.split(';');
    const idx = pair!.indexOf('=');
    out[pair!.slice(0, idx)] = pair!.slice(idx + 1);
  }
  return out;
}

export interface Session {
  accessToken: string;
  refresh: string;
  csrf: string;
  body: LoginResponse;
}

export async function login(email: string, password = PASSWORD): Promise<Session> {
  const res = await request(app).post('/api/admin/auth/login').send({ email, password });
  if (res.status !== 200)
    throw new Error(`Connexion impossible (${res.status}) : ${JSON.stringify(res.body)}`);
  const cookies = cookiesOf(res);
  return {
    accessToken: res.body.accessToken,
    refresh: cookies['kp_refresh']!,
    csrf: cookies['kp_csrf']!,
    body: res.body,
  };
}

export async function loginAs(roleName: string) {
  const admin = await createAdmin(roleName);
  const session = await login(admin.email);
  return { admin, session, auth: { Authorization: `Bearer ${session.accessToken}` } };
}

/** Mot de passe temporaire contenu dans le dernier e-mail d'invitation. */
export function lastTemporaryPassword(): string {
  const mail = testOutbox.at(-1);
  const match = mail?.text.match(/Mot de passe temporaire : (\S+)/);
  if (!match) throw new Error('Aucun mot de passe temporaire dans le dernier e-mail');
  return match[1]!;
}

export function auditCount(where: { action?: string } = {}) {
  return db.auditLog.count({ where });
}
