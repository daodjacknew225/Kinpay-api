import { AUDIT_ACTIONS } from '../src/domain';
import type { AuditAction, DashboardDto } from '../src/domain';
import type { AccountStatus, AccountType, KycStatus } from '@prisma/client';
import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, createAdmin, db, login, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

const DAY = 24 * 60 * 60 * 1000;
let phoneSeq = 0;

function account(
  type: AccountType,
  opts: { status?: AccountStatus; kycLevel?: number; createdAt?: Date; name?: string } = {},
) {
  phoneSeq += 1;
  return db.account.create({
    data: {
      type,
      firstName: opts.name ?? 'Grâce',
      lastName: 'Mbuyi',
      businessName: type === 'MERCHANT' ? `Boutique ${phoneSeq}` : null,
      phone: `+24381${String(1000000 + phoneSeq).slice(-7)}`,
      status: opts.status ?? 'ACTIVE',
      kycLevel: opts.kycLevel ?? 0,
      createdAt: opts.createdAt,
    },
  });
}

function file(accountId: string, status: KycStatus, updatedAt = new Date()) {
  return db.kycSubmission.create({
    data: {
      accountId,
      profile: 'CLIENT',
      requestedLevel: 1,
      status,
      idType: 'VOTER_CARD',
      idNumberEncrypted: 'x',
      idLast4: '4821',
      checklist: {},
      updatedAt,
    },
  });
}

function dashboard(auth: Record<string, string>) {
  return request(app).get('/api/admin/dashboard').set(auth);
}

describe('Tableau de bord (D38)', () => {
  it('compte les clients, agents et marchands ; chaque client une seule fois par statut', async () => {
    const now = Date.now();
    await account('CLIENT'); // sans KYC
    await account('CLIENT', { createdAt: new Date(now - 10 * DAY) }); // sans KYC, inscrit avant la semaine
    await account('CLIENT', { kycLevel: 1 }); // validé
    const pending = await account('CLIENT');
    await file(pending.id, 'PENDING');
    const info = await account('CLIENT', { kycLevel: 1 }); // niveau 1 qui demande le niveau 2
    await file(info.id, 'INFO_REQUESTED');
    const blocked = await account('CLIENT', { status: 'BLOCKED', kycLevel: 1 });
    await file(blocked.id, 'PENDING');
    await account('AGENT');
    await account('AGENT', { status: 'BLOCKED' });
    const activating = await account('MERCHANT');
    await file(activating.id, 'INFO_REQUESTED');
    const approved = await account('MERCHANT', { kycLevel: 1 });
    await file(approved.id, 'APPROVED');

    const { auth } = await loginAs('Super Admin');
    const res = await dashboard(auth);
    expect(res.status).toBe(200);
    const body = res.body as DashboardDto;
    expect(body.accounts).toMatchObject({
      clients: { total: 6, newThisWeek: 5 },
      agents: { total: 2, active: 1 },
      merchants: { total: 2, activating: 1 },
      clientsByStatus: { verified: 1, pending: 2, none: 2, blocked: 1 },
    });
    const s = body.accounts!.clientsByStatus;
    expect(s.verified + s.pending + s.none + s.blocked).toBe(body.accounts!.clients.total);

    // Courbe des inscriptions : 30 jours (heure de Kinshasa), du plus ancien à aujourd'hui
    const signups = body.accounts!.signups;
    const day = (offset: number) =>
      new Date(now + 3_600_000 - offset * DAY).toISOString().slice(0, 10);
    expect(signups).toHaveLength(30);
    expect(signups[0]!.date).toBe(day(29));
    expect(signups[29]).toEqual({ date: day(0), clients: 5, agents: 2, merchants: 2 });
    expect(signups[19]).toEqual({ date: day(10), clients: 1, agents: 0, merchants: 0 });
    const total = signups.reduce((n, d) => n + d.clients + d.agents + d.merchants, 0);
    expect(total).toBe(10);
  });

  it('un compte inscrit il y a plus de 30 jours sort de la courbe', async () => {
    await account('AGENT', { createdAt: new Date(Date.now() - 31 * DAY) });
    const { auth } = await loginAs('Super Admin');
    const body = (await dashboard(auth)).body as DashboardDto;
    expect(body.accounts!.agents.total).toBe(1);
    expect(body.accounts!.signups.every((d) => d.agents === 0)).toBe(true);
  });

  it('file KYC : nombre en attente (comme la pastille du menu) et les 5 plus anciens', async () => {
    const now = Date.now();
    const names = ['Six', 'Cinq', 'Quatre', 'Trois', 'Deux', 'Un'];
    for (const [i, name] of names.entries()) {
      const a = await account('CLIENT', { name });
      // 0,5 j, 1,5 j, 2,5 j… : quatre dossiers au-delà de 48 h
      await file(a.id, 'PENDING', new Date(now - i * DAY - DAY / 2));
    }
    const other = await account('CLIENT');
    await file(other.id, 'INFO_REQUESTED', new Date(now - 30 * DAY)); // pas dans la file « en attente »

    const { auth } = await loginAs('Conformité');
    const body = (await dashboard(auth)).body as DashboardDto;
    expect(body.kyc!.pending).toBe(6);
    expect(body.kyc!.late).toBe(4);
    expect(body.kyc!.oldest.map((k) => k.account.displayName)).toEqual([
      'Un Mbuyi',
      'Deux Mbuyi',
      'Trois Mbuyi',
      'Quatre Mbuyi',
      'Cinq Mbuyi',
    ]);
    expect(body.kyc!.oldest[0]).toMatchObject({
      profile: 'CLIENT',
      requestLabel: expect.stringContaining('1'),
      account: { type: 'CLIENT', phone: expect.stringMatching(/^\+24381/) },
    });

    const me = await request(app).get('/api/admin/me').set(auth);
    expect(me.body.counters.kycPending).toBe(body.kyc!.pending);
  });

  it('5 dernières actions des administrateurs, sans les connexions', async () => {
    const { auth, admin } = await loginAs('Super Admin'); // écrit « Connexion réussie »
    const base = Date.now() - 60_000;
    const actions: AuditAction[] = [
      'ACCOUNT_BLOCKED',
      'KYC_APPROVED',
      'FEES_UPDATED',
      'ROLE_CREATED',
      'ACCOUNT_UNBLOCKED',
      'KYC_REJECTED',
    ];
    for (const [i, action] of actions.entries()) {
      await db.auditLog.create({
        data: {
          adminId: admin.id,
          type: AUDIT_ACTIONS[action].type,
          action,
          targetLabel: `Cible ${i}`,
          createdAt: new Date(base + i * 1000),
        },
      });
    }
    const body = (await dashboard(auth)).body as DashboardDto;
    expect(body.recentActivity!.map((a) => a.action)).toEqual([
      'KYC_REJECTED',
      'ACCOUNT_UNBLOCKED',
      'ROLE_CREATED',
      'FEES_UPDATED',
      'KYC_APPROVED',
    ]);
    expect(body.recentActivity![0]).toMatchObject({
      adminName: expect.any(String),
      actionLabel: expect.any(String),
      targetLabel: 'Cible 5',
    });
  });

  it('KYC : compléments demandés et dossiers validés sur 7 jours', async () => {
    const now = Date.now();
    const a = await account('CLIENT');
    await file(a.id, 'INFO_REQUESTED');
    const b = await account('CLIENT', { kycLevel: 1 });
    const recent = await file(b.id, 'APPROVED');
    await db.kycSubmission.update({ where: { id: recent.id }, data: { reviewedAt: new Date() } });
    const c = await account('CLIENT', { kycLevel: 1 });
    const old = await file(c.id, 'APPROVED');
    await db.kycSubmission.update({
      where: { id: old.id },
      data: { reviewedAt: new Date(now - 10 * DAY) },
    });
    const { auth } = await loginAs('Conformité');
    const body = (await dashboard(auth)).body as DashboardDto;
    expect(body.kyc).toMatchObject({ pending: 0, infoRequested: 1, approvedThisWeek: 1 });
  });

  it('NFC : puces actives, paiements réussis sur 7 jours (et avant), volumes, derniers paiements', async () => {
    const now = Date.now();
    const client = await account('CLIENT', { name: 'Payeur' });
    const merchant = await account('MERCHANT');
    const chip = await db.nfcChip.create({ data: { uid: '04A1B2C3', accountId: client.id } });
    await db.nfcChip.create({
      data: {
        uid: '04A1B2C4',
        accountId: client.id,
        status: 'BLOCKED',
        createdAt: new Date(now - 20 * DAY),
      },
    });
    const pay = (amount: string, currency: string, status: 'SUCCEEDED' | 'FAILED', ago: number) =>
      db.nfcTransaction.create({
        data: {
          chipId: chip.id,
          accountId: client.id,
          merchantId: merchant.id,
          amount,
          currency,
          feePayer: 'MERCHANT',
          status,
          createdAt: new Date(now - ago),
        },
      });
    await pay('25000', 'CDF', 'SUCCEEDED', DAY);
    await pay('15000.5', 'CDF', 'SUCCEEDED', 2 * DAY);
    await pay('12', 'USD', 'SUCCEEDED', 3 * DAY);
    await pay('9', 'USD', 'FAILED', 60_000); // le plus récent, mais pas compté
    await pay('1000', 'CDF', 'SUCCEEDED', 10 * DAY); // semaine d'avant

    const { auth } = await loginAs('Super Admin');
    const body = (await dashboard(auth)).body as DashboardDto;
    expect(body.nfc).toMatchObject({
      activeChips: 1,
      newChipsThisWeek: 1,
      payments: {
        count: 3,
        previousCount: 1,
        volumes: [
          { currency: 'CDF', total: '40000.5' },
          { currency: 'USD', total: '12' },
        ],
      },
    });
    expect(body.nfc!.recentPayments).toHaveLength(5);
    expect(body.nfc!.recentPayments[0]).toMatchObject({
      status: 'FAILED',
      amount: '9',
      currency: 'USD',
      account: { displayName: 'Payeur Mbuyi' },
      merchant: { displayName: expect.stringMatching(/^Boutique/) },
    });
  });

  it('chaque bloc suit la permission de son écran', async () => {
    // Finance : comptes et journal, pas de KYC
    const finance = await loginAs('Finance');
    const f = (await dashboard(finance.auth)).body as DashboardDto;
    expect(f.accounts).not.toBeNull();
    expect(f.kyc).toBeNull();
    expect(f.recentActivity).not.toBeNull();

    // Support : comptes et KYC, pas de journal d'audit
    const support = await loginAs('Support');
    const s = (await dashboard(support.auth)).body as DashboardDto;
    expect(s.accounts).not.toBeNull();
    expect(s.kyc).not.toBeNull();
    expect(s.recentActivity).toBeNull();
  });

  it('sans « Puces NFC : voir », pas de bloc NFC', async () => {
    const perms = await db.permission.findMany({
      where: {
        OR: [
          { screen: 'DASHBOARD', action: 'VIEW' },
          { screen: 'ACCOUNTS', action: 'VIEW' },
        ],
      },
    });
    await db.role.create({
      data: {
        name: 'Tableau et comptes',
        permissions: { create: perms.map((p) => ({ permissionId: p.id })) },
      },
    });
    const admin = await createAdmin('Tableau et comptes');
    const session = await login(admin.email);
    const body = (await dashboard({ Authorization: `Bearer ${session.accessToken}` }))
      .body as DashboardDto;
    expect(body.accounts).not.toBeNull();
    expect(body.nfc).toBeNull();
    expect(body.kyc).toBeNull();
    expect(body.recentActivity).toBeNull();
  });

  it('refuse un rôle sans « Tableau de bord : voir »', async () => {
    await db.role.create({ data: { name: 'Sans droit' } });
    const admin = await createAdmin('Sans droit');
    const session = await login(admin.email);
    const res = await dashboard({ Authorization: `Bearer ${session.accessToken}` });
    expect(res.status).toBe(403);
  });
});
