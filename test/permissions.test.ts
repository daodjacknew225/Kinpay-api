import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, createAdmin, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

describe('Permissions vérifiées côté serveur', () => {
  it('un rôle sans droit reçoit 403', async () => {
    const { auth } = await loginAs('Support');
    const res = await request(app).get('/api/admin/audit').set(auth);
    expect(res.status).toBe(403);
    expect(res.body.error).toEqual({ code: 'FORBIDDEN', message: expect.any(String) });
  });

  it('Administrateurs et Rôles sont réservés au Super Admin', async () => {
    for (const role of ['Opérations', 'Conformité', 'Finance', 'Support']) {
      const { auth } = await loginAs(role);
      expect((await request(app).get('/api/admin/roles').set(auth)).status).toBe(403);
      expect((await request(app).get('/api/admin/admins').set(auth)).status).toBe(403);
    }
    const { auth } = await loginAs('Super Admin');
    expect((await request(app).get('/api/admin/roles').set(auth)).status).toBe(200);
    expect((await request(app).get('/api/admin/admins').set(auth)).status).toBe(200);
  });

  it('un rôle avec AUDIT:VIEW lit le journal', async () => {
    const { auth } = await loginAs('Finance');
    expect((await request(app).get('/api/admin/audit').set(auth)).status).toBe(200);
  });

  it("les permissions retirées s'appliquent immédiatement, sans reconnexion", async () => {
    const { auth } = await loginAs('Finance');
    const finance = await db.role.findUniqueOrThrow({ where: { name: 'Finance' } });
    const auditView = await db.permission.findUniqueOrThrow({
      where: { screen_action: { screen: 'AUDIT', action: 'VIEW' } },
    });
    await db.rolePermission.delete({
      where: { roleId_permissionId: { roleId: finance.id, permissionId: auditView.id } },
    });
    expect((await request(app).get('/api/admin/audit').set(auth)).status).toBe(403);
  });

  it('les matrices du seed correspondent aux décisions D3', async () => {
    const roles = await db.role.findMany({
      include: { permissions: { include: { permission: true } } },
    });
    const keys = (name: string) =>
      roles
        .find((r) => r.name === name)!
        .permissions.map((p) => `${p.permission.screen}:${p.permission.action}`)
        .sort();
    expect(keys('Super Admin')).toHaveLength(52);
    expect(keys('Support')).toEqual([
      'ACCOUNTS:VIEW',
      'DASHBOARD:VIEW',
      'KYC:VIEW',
      'NFC:VIEW',
      'SUPPORT:EDIT',
      'SUPPORT:VIEW',
      'TRANSACTIONS:VIEW',
    ]);
    // Transactions (D41) : Finance ajuste et contre-passe, Opérations approvisionne, les autres consultent
    expect(keys('Finance')).toEqual(
      expect.arrayContaining(['TRANSACTIONS:VIEW', 'TRANSACTIONS:APPROVE']),
    );
    expect(keys('Finance')).not.toContain('TRANSACTIONS:EDIT');
    expect(keys('Opérations')).toEqual(
      expect.arrayContaining(['TRANSACTIONS:VIEW', 'TRANSACTIONS:EDIT']),
    );
    expect(keys('Opérations')).not.toContain('TRANSACTIONS:APPROVE');
    expect(keys('Conformité')).toContain('TRANSACTIONS:VIEW');
    expect(keys('Conformité')).not.toContain('TRANSACTIONS:EDIT');
    // Puces NFC (D34) : Opérations et Conformité modifient, Finance et Support consultent
    expect(keys('Opérations')).toEqual(expect.arrayContaining(['NFC:VIEW', 'NFC:EDIT']));
    expect(keys('Conformité')).toEqual(expect.arrayContaining(['NFC:VIEW', 'NFC:EDIT']));
    expect(keys('Finance')).toContain('NFC:VIEW');
    expect(keys('Finance')).not.toContain('NFC:EDIT');
    expect(keys('Conformité')).not.toContain('MODULES:VIEW');
    expect(keys('Conformité')).toContain('KYC:APPROVE');
    expect(keys('Finance')).toEqual(
      expect.arrayContaining(['CURRENCIES:EDIT', 'FEES:EDIT', 'MODULES:VIEW', 'AUDIT:VIEW']),
    );
    for (const r of ['Opérations', 'Conformité', 'Finance', 'Support']) {
      expect(keys(r).some((k) => k.startsWith('ADMINS:') || k.startsWith('ROLES:'))).toBe(false);
    }
  });
});

describe('Règles sur les administrateurs', () => {
  it('un administrateur ne peut pas modifier son propre rôle', async () => {
    const { admin, auth } = await loginAs('Super Admin');
    const support = await db.role.findUniqueOrThrow({ where: { name: 'Support' } });
    const res = await request(app)
      .patch(`/api/admin/admins/${admin.id}`)
      .set(auth)
      .send({ roleId: support.id });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SELF_ROLE_CHANGE');
  });

  it('un Super Admin ne peut pas être désactivé par un rôle inférieur', async () => {
    // Rôle personnalisé disposant de la gestion des administrateurs, mais pas Super Admin
    const role = await db.role.create({ data: { name: 'Chef d’équipe' } });
    const perms = await db.permission.findMany({ where: { screen: 'ADMINS' } });
    await db.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    const { auth } = await loginAs('Chef d’équipe');

    const superAdmin = await createAdmin('Super Admin');
    const res = await request(app)
      .patch(`/api/admin/admins/${superAdmin.id}`)
      .set(auth)
      .send({ status: 'DISABLED' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SUPER_ADMIN_PROTECTED');

    // … mais peut désactiver un administrateur ordinaire
    const support = await createAdmin('Support');
    const ok = await request(app)
      .patch(`/api/admin/admins/${support.id}`)
      .set(auth)
      .send({ status: 'DISABLED' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('DISABLED');
  });

  it('un Super Admin peut désactiver un autre Super Admin, mais pas lui-même', async () => {
    const { admin, auth } = await loginAs('Super Admin');
    const other = await createAdmin('Super Admin');
    expect(
      (
        await request(app)
          .patch(`/api/admin/admins/${other.id}`)
          .set(auth)
          .send({ status: 'DISABLED' })
      ).status,
    ).toBe(200);
    const self = await request(app)
      .patch(`/api/admin/admins/${admin.id}`)
      .set(auth)
      .send({ status: 'DISABLED' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_DISABLE');
  });

  it('les permissions du rôle Super Admin sont verrouillées', async () => {
    const { auth } = await loginAs('Super Admin');
    const role = await db.role.findUniqueOrThrow({ where: { key: 'SUPER_ADMIN' } });
    const res = await request(app)
      .put(`/api/admin/roles/${role.id}/permissions`)
      .set(auth)
      .send({ permissions: [] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SYSTEM_ROLE_LOCKED');
  });
});
