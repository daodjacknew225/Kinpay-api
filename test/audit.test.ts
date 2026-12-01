import request from 'supertest';
import { testOutbox } from '../src/lib/mailer';
import { disconnectPrisma } from '../src/lib/prisma';
import {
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

describe('Chaque mutation crée une ligne dans le journal', () => {
  it('création de rôle et modification de permissions', async () => {
    const { admin, auth } = await loginAs('Super Admin');

    const created = await request(app)
      .post('/api/admin/roles')
      .set(auth)
      .send({ name: 'Audit interne', description: 'Contrôle' });
    expect(created.status).toBe(201);
    const roleLog = await db.auditLog.findFirstOrThrow({ where: { action: 'ROLE_CREATED' } });
    expect(roleLog).toMatchObject({ adminId: admin.id, type: 'ROLES', targetId: created.body.id });

    const updated = await request(app)
      .put(`/api/admin/roles/${created.body.id}/permissions`)
      .set(auth)
      .send({
        permissions: [
          { screen: 'AUDIT', action: 'VIEW' },
          { screen: 'SUPPORT', action: 'EDIT' },
        ],
      });
    expect(updated.status).toBe(200);
    expect(updated.body.permissions).toEqual(['AUDIT:VIEW', 'SUPPORT:EDIT']);

    const permLog = await db.auditLog.findFirstOrThrow({
      where: { action: 'ROLE_PERMISSIONS_UPDATED' },
    });
    expect(permLog.before).toEqual({ permissions: [] });
    expect(permLog.after).toEqual({ permissions: ['AUDIT:VIEW', 'SUPPORT:EDIT'] });
    expect(permLog.detail).toContain('Support : créer / modifier');
  });

  it("invitation, acceptation et désactivation d'un administrateur", async () => {
    const { auth } = await loginAs('Super Admin');
    const conformite = await db.role.findUniqueOrThrow({ where: { name: 'Conformité' } });

    const invited = await request(app).post('/api/admin/admins/invite').set(auth).send({
      firstName: 'Ruth',
      lastName: 'Nsimba',
      email: 'R.Nsimba@KinPay.cd',
      roleId: conformite.id,
    });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({
      status: 'INVITED',
      email: 'r.nsimba@kinpay.cd',
      shortName: 'R. Nsimba',
    });
    expect(await auditCount({ action: 'ADMIN_INVITED' })).toBe(1);

    // E-mail d'invitation en français : mot de passe temporaire valable 48 h
    expect(testOutbox).toHaveLength(1);
    expect(testOutbox[0]!.subject).toContain('Invitation');
    expect(testOutbox[0]!.text).toContain('48 heures');
    expect(testOutbox[0]!.text).toContain('/admin/connexion');
    const temporary = lastTemporaryPassword();
    expect(temporary).toMatch(/^(?=.*[a-zA-Z])(?=.*\d)[a-zA-Z\d]{12}$/);

    // Première connexion : le compte devient actif, changement de mot de passe exigé
    const first = await login('r.nsimba@kinpay.cd', temporary);
    expect(first.body.me.mustChangePassword).toBe(true);
    expect(await auditCount({ action: 'INVITE_ACCEPTED' })).toBe(1);
    expect((await db.admin.findUniqueOrThrow({ where: { id: invited.body.id } })).status).toBe(
      'ACTIVE',
    );

    const disabled = await request(app)
      .patch(`/api/admin/admins/${invited.body.id}`)
      .set(auth)
      .send({ status: 'DISABLED' });
    expect(disabled.status).toBe(200);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'ADMIN_DISABLED' } });
    expect(log.before).toEqual({ status: 'ACTIVE' });
    expect(log.after).toEqual({ status: 'DISABLED' });
  });

  it("un mot de passe d'invitation expiré est refusé", async () => {
    const { auth } = await loginAs('Super Admin');
    const support = await db.role.findUniqueOrThrow({ where: { name: 'Support' } });
    await request(app)
      .post('/api/admin/admins/invite')
      .set(auth)
      .send({ firstName: 'Jo', lastName: 'Mbala', email: 'jo@kinpay.cd', roleId: support.id });
    const temporary = lastTemporaryPassword();
    await db.adminToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: 'jo@kinpay.cd', password: temporary });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'LOGIN_FAILED' } });
    expect(log.detail).toBe('Invitation expirée');
  });

  it('une mutation refusée (403) ne laisse aucune trace de modification', async () => {
    const { auth } = await loginAs('Support');
    const before = await auditCount({ action: 'ROLE_CREATED' });
    const res = await request(app).post('/api/admin/roles').set(auth).send({ name: 'Pirate' });
    expect(res.status).toBe(403);
    expect(await auditCount({ action: 'ROLE_CREATED' })).toBe(before);
    expect(await db.role.count({ where: { name: 'Pirate' } })).toBe(0);
  });
});

describe('Journal append-only', () => {
  it('la table refuse UPDATE et DELETE', async () => {
    const admin = await createAdmin('Support');
    await login(admin.email);
    const log = await db.auditLog.findFirstOrThrow();

    await expect(
      db.$executeRaw`UPDATE journal_audit SET detail = 'falsifié' WHERE id = ${log.id}`,
    ).rejects.toThrow(/ni modifié ni supprimé/);
    await expect(db.$executeRaw`DELETE FROM journal_audit WHERE id = ${log.id}`).rejects.toThrow(
      /ni modifié ni supprimé/,
    );
    await expect(db.auditLog.deleteMany({})).rejects.toThrow();

    expect((await db.auditLog.findUniqueOrThrow({ where: { id: log.id } })).detail).toBe(
      log.detail,
    );
  });

  it('aucune route ne permet de modifier ou supprimer le journal', async () => {
    const { auth } = await loginAs('Super Admin');
    for (const method of ['put', 'patch', 'delete'] as const) {
      const res = await request(app)[method]('/api/admin/audit').set(auth);
      expect(res.status).toBe(404);
    }
  });
});

describe('Lecture du journal', () => {
  it('filtre par type, masque le dernier octet de l’IP et exporte en CSV', async () => {
    const { auth } = await loginAs('Super Admin');
    await request(app)
      .post('/api/admin/roles')
      .set(auth)
      .set('X-Forwarded-For', '197.157.12.34')
      .send({ name: 'Rôle test' });

    const res = await request(app).get('/api/admin/audit').query({ type: 'ROLES' }).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      type: 'ROLES',
      action: 'ROLE_CREATED',
      actionLabel: 'Rôle créé',
      targetLabel: 'Rôle Rôle test',
      ip: '197.157.12.x',
    });
    expect(res.body.items[0].adminName).toMatch(/^T\. Admin\d+$/);
    expect(res.body.admins.length).toBeGreaterThan(0);

    const csv = await request(app).get('/api/admin/audit/export.csv').set(auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(
      'Date et heure (Kinshasa);Administrateur;Type;Action;Cible;Détail;Adresse IP',
    );
    expect(csv.text).toContain('197.157.12.x');
    expect(csv.text).not.toContain('197.157.12.34');
  });
});
