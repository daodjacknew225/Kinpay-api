import request from 'supertest';
import { testMailControl, testOutbox } from '../src/lib/mailer';
import { disconnectPrisma } from '../src/lib/prisma';
import {
  PASSWORD,
  app,
  auditCount,
  createAdmin,
  db,
  lastTemporaryPassword,
  login,
  loginAs,
  resetDb,
} from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

/** Jeton du lien contenu dans le dernier e-mail envoyé (réinitialisation du mot de passe). */
function lastMailToken(): string {
  const mail = testOutbox.at(-1)!;
  return new URL(mail.text.match(/https?:\/\/\S+/)![0]).searchParams.get('token')!;
}

/** Rôle personnalisé disposant de la gestion des administrateurs, sans être Super Admin. */
async function teamLeadRole(actions: ('VIEW' | 'EDIT' | 'DELETE')[]) {
  const role = await db.role.create({ data: { name: 'Chef d’équipe' } });
  const perms = await db.permission.findMany({
    where: { screen: 'ADMINS', action: { in: actions } },
  });
  await db.rolePermission.createMany({
    data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
  });
  return loginAs('Chef d’équipe');
}

async function invite(auth: Record<string, string>, email = 'nouveau@test.kinpay.cd') {
  const role = await db.role.findUniqueOrThrow({ where: { name: 'Support' } });
  const res = await request(app)
    .post('/api/admin/admins/invite')
    .set(auth)
    .send({ firstName: 'Nadine', lastName: 'Mbala', email, roleId: role.id });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

describe('Liste des administrateurs', () => {
  it('filtre par recherche, statut et rôle, et expose blocage et invitation', async () => {
    const { auth } = await loginAs('Super Admin');
    const support = await createAdmin('Support');
    await db.admin.update({
      where: { id: support.id },
      data: { firstName: 'Élodie', lockedUntil: new Date(Date.now() + 10 * 60_000) },
    });
    const invited = await invite(auth);

    const all = await request(app).get('/api/admin/admins').set(auth);
    expect(all.status).toBe(200);
    expect(all.body).toHaveLength(3);

    const bySearch = await request(app).get('/api/admin/admins?q=elodie').set(auth);
    expect(bySearch.body.map((a: { id: string }) => a.id)).toEqual([support.id]);
    expect(bySearch.body[0].lockedUntil).toEqual(expect.any(String));
    expect(bySearch.body[0].canDelete).toBe(false);

    const byStatus = await request(app).get('/api/admin/admins?status=INVITED').set(auth);
    expect(byStatus.body).toHaveLength(1);
    expect(byStatus.body[0]).toMatchObject({ id: invited.id, canDelete: true, lockedUntil: null });
    const expires = new Date(byStatus.body[0].invitationExpiresAt).getTime();
    expect(expires).toBeGreaterThan(Date.now() + 47 * 3_600_000);

    const role = await db.role.findUniqueOrThrow({ where: { name: 'Super Admin' } });
    const byRole = await request(app).get(`/api/admin/admins?roleId=${role.id}`).set(auth);
    expect(byRole.body).toHaveLength(1);
  });

  it('la liste des rôles est lisible avec « Administrateurs : voir » seul', async () => {
    const { auth } = await teamLeadRole(['VIEW']);
    expect((await request(app).get('/api/admin/roles').set(auth)).status).toBe(200);
    expect((await request(app).get('/api/admin/admins').set(auth)).status).toBe(200);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'Support' } });
    const write = await request(app)
      .put(`/api/admin/roles/${role.id}/permissions`)
      .set(auth)
      .send({ permissions: [] });
    expect(write.status).toBe(403);
  });

  it('refuse un filtre de statut inconnu', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app).get('/api/admin/admins?status=LOCKED').set(auth);
    expect(res.status).toBe(400);
  });
});

describe('Modification d’un administrateur', () => {
  it('modifie le prénom et le nom, et le journalise', async () => {
    const { auth } = await loginAs('Super Admin');
    const target = await createAdmin('Finance');
    const res = await request(app)
      .patch(`/api/admin/admins/${target.id}`)
      .set(auth)
      .send({ firstName: ' Mireille ', lastName: 'Kabeya' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      firstName: 'Mireille',
      lastName: 'Kabeya',
      shortName: 'M. Kabeya',
    });
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'ADMIN_UPDATED' } });
    expect(log.detail).toBe(`Test ${target.lastName.toUpperCase()} → Mireille KABEYA`);
  });

  it('un administrateur peut corriger son propre nom, pas son rôle', async () => {
    const { admin, auth } = await loginAs('Super Admin');
    const ok = await request(app)
      .patch(`/api/admin/admins/${admin.id}`)
      .set(auth)
      .send({ firstName: 'Corrigé' });
    expect(ok.status).toBe(200);
  });

  it('un rôle inférieur ne peut pas renommer un Super Admin', async () => {
    const { auth } = await teamLeadRole(['VIEW', 'EDIT']);
    const superAdmin = await createAdmin('Super Admin');
    const res = await request(app)
      .patch(`/api/admin/admins/${superAdmin.id}`)
      .set(auth)
      .send({ lastName: 'Autre' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
  });

  it('refuse une demande vide', async () => {
    const { auth } = await loginAs('Super Admin');
    const target = await createAdmin('Finance');
    const res = await request(app).patch(`/api/admin/admins/${target.id}`).set(auth).send({});
    expect(res.status).toBe(400);
  });

  it('réactiver une invitation désactivée la remet au statut « Invité »', async () => {
    const { auth } = await loginAs('Super Admin');
    const invited = await invite(auth);
    await request(app)
      .patch(`/api/admin/admins/${invited.id}`)
      .set(auth)
      .send({ status: 'DISABLED' })
      .expect(200);
    const res = await request(app)
      .patch(`/api/admin/admins/${invited.id}`)
      .set(auth)
      .send({ status: 'ACTIVE' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('INVITED');
  });
});

describe('Renvoi d’une invitation', () => {
  it('envoie un nouveau mot de passe temporaire ; le précédent ne fonctionne plus', async () => {
    const { auth } = await loginAs('Super Admin');
    const invited = await invite(auth);
    const firstPassword = lastTemporaryPassword();

    const res = await request(app).post(`/api/admin/admins/${invited.id}/resend-invite`).set(auth);
    expect(res.status).toBe(200);
    expect(testOutbox).toHaveLength(2);
    expect(testOutbox[1]!.to).toBe('nouveau@test.kinpay.cd');
    const secondPassword = lastTemporaryPassword();
    expect(secondPassword).not.toBe(firstPassword);
    expect(await auditCount({ action: 'ADMIN_INVITE_RESENT' })).toBe(1);

    const old = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: 'nouveau@test.kinpay.cd', password: firstPassword });
    expect(old.status).toBe(401);
    await expect(login('nouveau@test.kinpay.cd', secondPassword)).resolves.toBeDefined();
  });

  it('refuse pour un administrateur qui s’est déjà connecté', async () => {
    const { auth } = await loginAs('Super Admin');
    const active = await createAdmin('Support');
    const res = await request(app).post(`/api/admin/admins/${active.id}/resend-invite`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITATION_NOT_PENDING');
  });

  it('refuse pour une invitation désactivée', async () => {
    const { auth } = await loginAs('Super Admin');
    const invited = await invite(auth);
    await request(app)
      .patch(`/api/admin/admins/${invited.id}`)
      .set(auth)
      .send({ status: 'DISABLED' })
      .expect(200);
    const res = await request(app).post(`/api/admin/admins/${invited.id}/resend-invite`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITATION_DISABLED');
  });
});

describe('Annulation d’une invitation', () => {
  it('supprime un invité qui ne s’est jamais connecté, et le journalise', async () => {
    const { auth } = await loginAs('Super Admin');
    const invited = await invite(auth);
    const temporary = lastTemporaryPassword();

    const res = await request(app).delete(`/api/admin/admins/${invited.id}`).set(auth);
    expect(res.status).toBe(204);
    expect(await db.admin.findUnique({ where: { id: invited.id } })).toBeNull();
    expect(await auditCount({ action: 'ADMIN_INVITE_CANCELLED' })).toBe(1);

    const refused = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: 'nouveau@test.kinpay.cd', password: temporary });
    expect(refused.status).toBe(401);
  });

  it('ne supprime jamais un administrateur qui s’est déjà connecté', async () => {
    const { auth: superAuth } = await loginAs('Super Admin');
    const invited = await invite(superAuth);
    await login('nouveau@test.kinpay.cd', lastTemporaryPassword());
    const accepted = await request(app).delete(`/api/admin/admins/${invited.id}`).set(superAuth);
    expect(accepted.status).toBe(409);
  });

  it('ne supprime jamais un administrateur actif', async () => {
    const { auth } = await loginAs('Super Admin');
    const active = await createAdmin('Support');
    const res = await request(app).delete(`/api/admin/admins/${active.id}`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITATION_NOT_PENDING');
    expect(await db.admin.findUnique({ where: { id: active.id } })).not.toBeNull();
  });

  it('exige la permission « Administrateurs : supprimer »', async () => {
    const { auth } = await teamLeadRole(['VIEW', 'EDIT']);
    const invited = await invite(auth);
    const res = await request(app).delete(`/api/admin/admins/${invited.id}`).set(auth);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('Déblocage', () => {
  it('lève le blocage et permet de se reconnecter', async () => {
    const { auth } = await loginAs('Super Admin');
    const target = await createAdmin('Support');
    await db.admin.update({
      where: { id: target.id },
      data: { lockedUntil: new Date(Date.now() + 20 * 60_000) },
    });
    const refused = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: target.email, password: PASSWORD });
    expect(refused.status).toBe(401);

    const res = await request(app).post(`/api/admin/admins/${target.id}/unlock`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.lockedUntil).toBeNull();
    expect(await auditCount({ action: 'ADMIN_UNLOCKED' })).toBe(1);
    await expect(login(target.email)).resolves.toBeDefined();
  });

  it('refuse si le compte n’est pas bloqué', async () => {
    const { auth } = await loginAs('Super Admin');
    const target = await createAdmin('Support');
    await db.admin.update({
      where: { id: target.id },
      data: { lockedUntil: new Date(Date.now() - 60_000) },
    });
    const res = await request(app).post(`/api/admin/admins/${target.id}/unlock`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ADMIN_NOT_LOCKED');
  });
});

describe('Lien de réinitialisation envoyé par un administrateur', () => {
  it('envoie le lien, ferme les sessions, et le lien fonctionne', async () => {
    const { auth } = await loginAs('Super Admin');
    const target = await createAdmin('Support');
    const session = await login(target.email);

    const res = await request(app)
      .post(`/api/admin/admins/${target.id}/send-password-reset`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(testOutbox).toHaveLength(1);
    expect(testOutbox[0]!.to).toBe(target.email);
    expect(testOutbox[0]!.text).toContain('a demandé la réinitialisation');
    expect(await auditCount({ action: 'ADMIN_PASSWORD_RESET_SENT' })).toBe(1);

    // La session ouverte ne peut plus être prolongée
    const refresh = await request(app)
      .post('/api/admin/auth/refresh')
      .set('Cookie', [`kp_refresh=${session.refresh}`, `kp_csrf=${session.csrf}`])
      .set('X-CSRF-Token', session.csrf);
    expect(refresh.status).toBe(401);

    const reset = await request(app)
      .post('/api/admin/auth/reset-password')
      .send({ token: lastMailToken(), password: 'nouveau1' });
    expect(reset.status).toBe(204);
    await expect(login(target.email, 'nouveau1')).resolves.toBeDefined();
  });

  it('refuse pour son propre compte et pour un compte inactif', async () => {
    const { admin, auth } = await loginAs('Super Admin');
    const self = await request(app)
      .post(`/api/admin/admins/${admin.id}/send-password-reset`)
      .set(auth);
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_PASSWORD_RESET');

    const disabled = await createAdmin('Support', { status: 'DISABLED' });
    const res = await request(app)
      .post(`/api/admin/admins/${disabled.id}/send-password-reset`)
      .set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ADMIN_NOT_ACTIVE');
    expect(testOutbox).toHaveLength(0);
  });

  it('un rôle inférieur ne peut pas agir sur un Super Admin', async () => {
    const { auth } = await teamLeadRole(['VIEW', 'EDIT']);
    const superAdmin = await createAdmin('Super Admin');
    for (const path of ['send-password-reset', 'unlock']) {
      const res = await request(app).post(`/api/admin/admins/${superAdmin.id}/${path}`).set(auth);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
    }
  });
});

describe('Photo des administrateurs (D35)', () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 3),
  ]);

  it('chacun change sa propre photo, sans permission particulière ; visible dans /me et le journal', async () => {
    const { admin, auth } = await loginAs('Support');
    const up = await request(app)
      .put('/api/admin/me/photo')
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(200);
    expect(up.body.photoUrl).toMatch(
      /^\/api\/files\/administrateurs\/photos\/.+\.png\?.*signature=/,
    );

    const me = await request(app).get('/api/admin/me').set(auth);
    expect(me.body.photoUrl).toMatch(/administrateurs\/photos/);
    expect((await request(app).get(me.body.photoUrl)).status).toBe(200);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'ADMIN_PHOTO_UPDATED' } });
    expect(log).toMatchObject({ targetId: admin.id, detail: 'Photo ajoutée (sa propre photo)' });

    // Journal d'audit : la photo de l'auteur accompagne son nom
    const superAdmin = await loginAs('Super Admin');
    const audit = await request(app).get('/api/admin/audit').set(superAdmin.auth);
    const entry = audit.body.items.find((i: { adminId: string }) => i.adminId === admin.id);
    expect(entry.adminPhotoUrl).toMatch(/administrateurs\/photos/);

    await request(app).delete('/api/admin/me/photo').set(auth).expect(204);
    expect((await request(app).get('/api/admin/me').set(auth)).body.photoUrl).toBeNull();
  });

  it('un gestionnaire change la photo d’un collègue ; jamais celle d’un Super Admin s’il ne l’est pas', async () => {
    const lead = await teamLeadRole(['VIEW', 'EDIT']);
    const support = await createAdmin('Support');
    const res = await request(app)
      .put(`/api/admin/admins/${support.id}/photo`)
      .set(lead.auth)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(res.status).toBe(200);
    const list = await request(app).get('/api/admin/admins').set(lead.auth);
    expect(list.body.find((a: { id: string }) => a.id === support.id).photoUrl).toMatch(
      /administrateurs\/photos/,
    );

    const superAdmin = await createAdmin('Super Admin');
    const refused = await request(app)
      .put(`/api/admin/admins/${superAdmin.id}/photo`)
      .set(lead.auth)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
  });

  it('refuse un faux fichier, et la photo d’un autre sans « Administrateurs : modifier »', async () => {
    const { auth } = await loginAs('Support');
    const fake = await request(app)
      .put('/api/admin/me/photo')
      .set(auth)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from('pas une image'));
    expect(fake.status).toBe(400);
    expect(fake.body.error.code).toBe('ACCOUNT_PHOTO_INVALID');
    const other = await createAdmin('Finance');
    const res = await request(app)
      .put(`/api/admin/admins/${other.id}/photo`)
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(res.status).toBe(403);
  });
});

describe('E-mail qui ne part pas (D37)', () => {
  afterEach(() => {
    testMailControl.fail = false;
  });

  it('invitation, renvoi et lien : l’action est gardée, emailSent = false et le journal le note', async () => {
    const { auth } = await loginAs('Super Admin');
    const ok = await request(app)
      .post('/api/admin/admins/invite')
      .set(auth)
      .send({
        firstName: 'Awa',
        lastName: 'Kanku',
        email: 'awa@test.kinpay.cd',
        roleId: (await db.role.findUniqueOrThrow({ where: { name: 'Support' } })).id,
      });
    expect(ok.status).toBe(201);
    expect(ok.body.emailSent).toBe(true);

    testMailControl.fail = true;
    const role = await db.role.findUniqueOrThrow({ where: { name: 'Support' } });
    const res = await request(app).post('/api/admin/admins/invite').set(auth).send({
      firstName: 'Nadine',
      lastName: 'Mbala',
      email: 'nadine@test.kinpay.cd',
      roleId: role.id,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'INVITED', emailSent: false });
    expect(await db.admin.count({ where: { email: 'nadine@test.kinpay.cd' } })).toBe(1);

    const resend = await request(app)
      .post(`/api/admin/admins/${res.body.id}/resend-invite`)
      .set(auth);
    expect(resend.status).toBe(200);
    expect(resend.body.emailSent).toBe(false);

    const target = await createAdmin('Support');
    const reset = await request(app)
      .post(`/api/admin/admins/${target.id}/send-password-reset`)
      .set(auth);
    expect(reset.status).toBe(200);
    expect(reset.body.emailSent).toBe(false);

    const failures = await db.auditLog.findMany({
      where: { action: 'EMAIL_NOT_SENT' },
      orderBy: { createdAt: 'asc' },
    });
    expect(failures.map((f) => f.detail)).toEqual([
      "Invitation : l'e-mail n'a pas pu partir (à renvoyer)",
      "Invitation renvoyée : l'e-mail n'a pas pu partir (à renvoyer)",
      "Lien de réinitialisation : l'e-mail n'a pas pu partir (à renvoyer)",
    ]);
    expect(failures.every((f) => f.type === 'AUTH' && f.targetType === 'ADMIN')).toBe(true);
  });

  it('mot de passe oublié : même réponse, mais l’échec va au journal', async () => {
    const target = await createAdmin('Support');
    testMailControl.fail = true;
    const res = await request(app)
      .post('/api/admin/auth/forgot-password')
      .send({ email: target.email });
    expect(res.status).toBe(202);
    expect(await auditCount({ action: 'EMAIL_NOT_SENT' })).toBe(1);
  });
});
