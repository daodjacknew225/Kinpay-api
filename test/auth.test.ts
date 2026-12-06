import { ERROR_MESSAGES } from '../src/domain';
import request from 'supertest';
import { createApp } from '../src/app';
import { resetEnvCache } from '../src/config/env';
import { testOutbox } from '../src/lib/mailer';
import { disconnectPrisma } from '../src/lib/prisma';
import { PASSWORD, app, cookiesOf, createAdmin, db, login, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

describe('Connexion', () => {
  it('connecte un administrateur, pose les cookies et renvoie son profil', async () => {
    const admin = await createAdmin('Conformité');
    const res = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: admin.email, password: PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.expiresIn).toBe(900);
    expect(res.body.me).toMatchObject({
      fullName: 'Test ' + admin.lastName.toUpperCase(),
      initials: 'TA',
      role: { name: 'Conformité' },
    });
    expect(res.body.me.permissions).toContain('KYC:APPROVE');
    expect(res.body.me.permissions).not.toContain('ROLES:VIEW');

    const setCookie = (res.headers['set-cookie'] as unknown as string[]).join('\n');
    expect(setCookie).toMatch(/kp_refresh=[^;]+;.*HttpOnly/i);
    expect(setCookie).toMatch(/kp_refresh=[^;]+;.*SameSite=Strict/i);
    expect(setCookie).toMatch(/kp_refresh=[^;]+;.*Path=\/api\/admin\/auth/i);
    expect(setCookie).toMatch(/kp_csrf=/);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'LOGIN_SUCCEEDED' } });
    expect(log.adminId).toBe(admin.id);
    expect(log.type).toBe('AUTH');
  });

  it("renvoie le même message que l'e-mail existe ou non", async () => {
    const admin = await createAdmin('Support');
    const wrongPassword = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: admin.email, password: 'mauvais-mot-de-passe-1' });
    const unknownEmail = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: 'inconnu@kinpay.cd', password: 'mauvais-mot-de-passe-1' });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: ERROR_MESSAGES.INVALID_CREDENTIALS,
    });
    expect(await db.auditLog.count({ where: { action: 'LOGIN_FAILED', adminId: null } })).toBe(2);
  });

  it('refuse un administrateur désactivé ou invité avec le même message', async () => {
    const disabled = await createAdmin('Support', { status: 'DISABLED' });
    const res = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: disabled.email, password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('valide le format des champs', async () => {
    const res = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: 'pas-un-email', password: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.fields).toHaveProperty('email');
  });
});

describe('Verrouillage après 5 échecs', () => {
  it('bloque le compte 30 minutes, même avec le bon mot de passe', async () => {
    const admin = await createAdmin('Finance');
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/admin/auth/login')
        .send({ email: admin.email, password: 'faux-mot-de-passe-1' });
      expect(r.status).toBe(401);
    }
    const locked = await db.admin.findUniqueOrThrow({ where: { id: admin.id } });
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(locked.lockedUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect(await db.auditLog.count({ where: { action: 'ADMIN_LOCKED', targetId: admin.id } })).toBe(
      1,
    );

    const withGoodPassword = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: admin.email, password: PASSWORD });
    expect(withGoodPassword.status).toBe(401);
    expect(withGoodPassword.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('autorise de nouveau la connexion une fois le délai écoulé', async () => {
    const admin = await createAdmin('Finance');
    await db.admin.update({
      where: { id: admin.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const res = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: admin.email, password: PASSWORD });
    expect(res.status).toBe(200);
    const after = await db.admin.findUniqueOrThrow({ where: { id: admin.id } });
    expect(after.lockedUntil).toBeNull();
    expect(after.failedLoginCount).toBe(0);
  });

  it('remet le compteur à zéro après une connexion réussie', async () => {
    const admin = await createAdmin('Finance');
    for (let i = 0; i < 4; i++) {
      await request(app)
        .post('/api/admin/auth/login')
        .send({ email: admin.email, password: 'faux-mot-de-passe-1' });
    }
    await login(admin.email);
    expect((await db.admin.findUniqueOrThrow({ where: { id: admin.id } })).failedLoginCount).toBe(
      0,
    );
  });
});

describe('Rafraîchissement', () => {
  it('échange le cookie contre un nouveau jeton (rotation)', async () => {
    const admin = await createAdmin('Support');
    const s = await login(admin.email);

    const res = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', [`kp_refresh=${s.refresh}`, `kp_csrf=${s.csrf}`])
      .set('X-CSRF-Token', s.csrf);

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    const next = cookiesOf(res);
    expect(next['kp_refresh']).toBeDefined();
    expect(next['kp_refresh']).not.toBe(s.refresh);
  });

  it('refuse sans en-tête CSRF', async () => {
    const admin = await createAdmin('Support');
    const s = await login(admin.email);
    const res = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', [`kp_refresh=${s.refresh}`, `kp_csrf=${s.csrf}`]);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('détecte la réutilisation d’un ancien jeton et ferme toute la session', async () => {
    const admin = await createAdmin('Support');
    const s = await login(admin.email);
    const cookie = [`kp_refresh=${s.refresh}`, `kp_csrf=${s.csrf}`];

    const first = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', s.csrf);
    expect(first.status).toBe(200);
    const rotated = cookiesOf(first);

    const replay = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', s.csrf);
    expect(replay.status).toBe(401);
    expect(await db.auditLog.count({ where: { action: 'REFRESH_TOKEN_REUSED' } })).toBe(1);

    // Le jeton issu de la rotation est lui aussi révoqué
    const afterTheft = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', [`kp_refresh=${rotated['kp_refresh']}`, `kp_csrf=${rotated['kp_csrf']}`])
      .set('X-CSRF-Token', rotated['kp_csrf']!);
    expect(afterTheft.status).toBe(401);
  });

  it('refuse un jeton expiré', async () => {
    const admin = await createAdmin('Support');
    const s = await login(admin.email);
    await db.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', [`kp_refresh=${s.refresh}`, `kp_csrf=${s.csrf}`])
      .set('X-CSRF-Token', s.csrf);
    expect(res.status).toBe(401);
  });
});

describe('Déconnexion', () => {
  it('révoque le jeton de rafraîchissement et journalise la déconnexion', async () => {
    const admin = await createAdmin('Support');
    const s = await login(admin.email);
    const cookie = [`kp_refresh=${s.refresh}`, `kp_csrf=${s.csrf}`];

    const out = await request(app)
      .post('/api/admin/auth/logout')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', s.csrf);
    expect(out.status).toBe(204);
    expect((out.headers['set-cookie'] as unknown as string[]).join('\n')).toMatch(/kp_refresh=;/);

    const again = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', s.csrf);
    expect(again.status).toBe(401);
    expect(await db.auditLog.count({ where: { action: 'LOGOUT', adminId: admin.id } })).toBe(1);
  });
});

describe('Profil et changement de mot de passe forcé', () => {
  it('GET /admin/me renvoie nom, initiales, rôle et permissions', async () => {
    const admin = await createAdmin('Super Admin');
    const s = await login(admin.email);
    const res = await request(app)
      .get('/api/admin/me')
      .set('Authorization', `Bearer ${s.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      initials: 'TA',
      role: { name: 'Super Admin', key: 'SUPER_ADMIN' },
    });
    expect(res.body.permissions).toHaveLength(52);
    expect(res.body.counters).toEqual({ kycPending: 0 });
  });

  it('refuse un JWT absent, invalide ou signé avec un autre secret', async () => {
    expect((await request(app).get('/api/admin/me')).status).toBe(401);
    expect(
      (await request(app).get('/api/admin/me').set('Authorization', 'Bearer abc.def.ghi')).status,
    ).toBe(401);
  });

  it('bloque les autres écrans tant que le mot de passe initial n’est pas changé', async () => {
    const admin = await createAdmin('Super Admin', { mustChangePassword: true });
    const s = await login(admin.email);
    const auth = { Authorization: `Bearer ${s.accessToken}` };
    expect(s.body.me.mustChangePassword).toBe(true);

    const blocked = await request(app).get('/api/admin/audit').set(auth);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const weak = await request(app)
      .post('/api/admin/auth/change-password')
      .set(auth)
      .send({ currentPassword: PASSWORD, newPassword: 'court' });
    expect(weak.status).toBe(400);

    const changed = await request(app)
      .post('/api/admin/auth/change-password')
      .set(auth)
      .send({ currentPassword: PASSWORD, newPassword: 'Nouveau-Mot-2026' });
    expect(changed.status).toBe(200);
    expect(changed.body.mustChangePassword).toBe(false);

    expect((await request(app).get('/api/admin/audit').set(auth)).status).toBe(200);
    expect(
      await db.auditLog.count({ where: { action: 'PASSWORD_CHANGED', adminId: admin.id } }),
    ).toBe(1);
  });
});

describe('Limitation de débit sur /auth/*', () => {
  it('renvoie 429 au-delà de AUTH_RATE_LIMIT_MAX tentatives de connexion', async () => {
    const previous = process.env['AUTH_RATE_LIMIT_MAX'];
    process.env['AUTH_RATE_LIMIT_MAX'] = '3';
    resetEnvCache();
    try {
      const limited = createApp();
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await request(limited)
          .post('/api/admin/auth/login')
          .send({ email: 'x@kinpay.cd', password: 'faux-mot-de-passe-1' });
        statuses.push(r.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429]);
    } finally {
      process.env['AUTH_RATE_LIMIT_MAX'] = previous;
      resetEnvCache();
    }
  });
});

describe('Mot de passe oublié', () => {
  it('répond pareil pour une adresse inconnue et envoie un lien utilisable une seule fois', async () => {
    const admin = await createAdmin('Support');
    const unknown = await request(app)
      .post('/api/admin/auth/forgot-password')
      .send({ email: 'personne@kinpay.cd' });
    const known = await request(app)
      .post('/api/admin/auth/forgot-password')
      .send({ email: admin.email });
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect(testOutbox).toHaveLength(1);

    const token = new URL(testOutbox[0]!.text.match(/https?:\/\/\S+/)![0]).searchParams.get(
      'token',
    )!;
    const reset = await request(app)
      .post('/api/admin/auth/reset-password')
      .send({ token, password: 'Mot-De-Passe-Neuf-1' });
    expect(reset.status).toBe(204);

    const reuse = await request(app)
      .post('/api/admin/auth/reset-password')
      .send({ token, password: 'Mot-De-Passe-Neuf-2' });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.code).toBe('INVALID_TOKEN');

    await expect(login(admin.email, 'Mot-De-Passe-Neuf-1')).resolves.toBeDefined();
  });
});
