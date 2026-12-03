import request from 'supertest';
import { disconnectPrisma, prisma } from '../src/lib/prisma';
import { app, auditCount, createAdmin, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

/**
 * MariaDB 11.8 refuse par défaut, en REPEATABLE READ, d'écrire une ligne qui dépend d'une ligne
 * modifiée par une autre connexion depuis le début de la transaction (innodb_snapshot_isolation,
 * erreur 1020 « Record has changed since last read »). La « dernière activité » de l'administrateur,
 * mise à jour pendant une action, faisait ainsi échouer la première tentative (journal d'audit).
 */
describe('Transactions et écritures concurrentes', () => {
  it('une écriture concurrente sur l’administrateur ne fait pas échouer la transaction', async () => {
    const admin = await createAdmin('Super Admin');
    await prisma().$transaction(async (tx) => {
      // Lecture : la transaction prend sa photo de la base
      await tx.admin.findUniqueOrThrow({ where: { id: admin.id } });
      // Une autre connexion modifie l'administrateur (comme la « dernière activité »)
      await db.$executeRaw`UPDATE administrateurs SET derniere_activite_le = NOW() WHERE id = ${admin.id}`;
      // Écriture qui référence l'administrateur (clé étrangère du journal d'audit)
      await tx.auditLog.create({
        data: { adminId: admin.id, type: 'SETTINGS', action: 'MODULE_TOGGLED' },
      });
    });
    expect(await auditCount({ action: 'MODULE_TOGGLED' })).toBe(1);
  });

  it('première action après une minute d’inactivité : réussit du premier coup', async () => {
    const { admin, auth } = await loginAs('Super Admin');
    await db.admin.update({
      where: { id: admin.id },
      data: { lastActiveAt: new Date(Date.now() - 5 * 60_000) },
    });
    const res = await request(app)
      .put('/api/admin/settings/modules/transfers')
      .set(auth)
      .send({ enabled: true });
    expect(res.status).toBe(204);
    const updated = await db.admin.findUniqueOrThrow({ where: { id: admin.id } });
    expect(Date.now() - updated.lastActiveAt!.getTime()).toBeLessThan(60_000);
  });
});
