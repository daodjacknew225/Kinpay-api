import { randomUUID } from 'node:crypto';
import type {
  AccountWalletsDto,
  LedgerCheckDto,
  LedgerTransactionDetailDto,
  LedgerTransactionListResponse,
} from '../src/domain';
import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

let phoneSeq = 0;
function account(
  type: 'CLIENT' | 'AGENT' | 'MERCHANT' = 'AGENT',
  opts: { kycLevel?: number; status?: 'ACTIVE' | 'BLOCKED' } = {},
) {
  phoneSeq += 1;
  return db.account.create({
    data: {
      type,
      firstName: 'Kabila',
      lastName: `Agent${phoneSeq}`,
      phone: `+24381${String(1000000 + phoneSeq).slice(-7)}`,
      kycLevel: opts.kycLevel ?? 2,
      status: opts.status ?? 'ACTIVE',
    },
  });
}

const key = () => randomUUID();

function fund(auth: Record<string, string>, body: Record<string, unknown>) {
  return request(app)
    .post('/api/admin/transactions/agent-funding')
    .set(auth)
    .send({ currency: 'CDF', externalRef: 'BORD-001', idempotencyKey: key(), ...body });
}

function adjust(auth: Record<string, string>, body: Record<string, unknown>) {
  return request(app)
    .post('/api/admin/transactions/adjustments')
    .set(auth)
    .send({ currency: 'CDF', reason: 'Correction de saisie', idempotencyKey: key(), ...body });
}

function reverse(auth: Record<string, string>, id: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post(`/api/admin/transactions/${id}/reverse`)
    .set(auth)
    .send({ reason: 'Versement non reçu', idempotencyKey: key(), ...body });
}

async function balance(accountId: string, currency = 'CDF'): Promise<string> {
  const w = await db.wallet.findUnique({ where: { accountId_currency: { accountId, currency } } });
  return w ? w.balance.toFixed() : '0';
}

async function check(auth: Record<string, string>): Promise<LedgerCheckDto> {
  return (await request(app).get('/api/admin/transactions/ledger-check').set(auth).expect(200))
    .body as LedgerCheckDto;
}

describe('Grand livre : approvisionnement d’agent', () => {
  it('crédite l’agent, débite la trésorerie, journalise ; grand livre équilibré', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const res = await fund(auth, { agentId: agent.id, amount: '150 000', reason: 'Dépôt banque' });
    expect(res.status).toBe(201);
    expect(res.body.reference).toMatch(/^KP-\d{8}-000001$/);
    expect(await balance(agent.id)).toBe('150000');

    const treasury = await db.wallet.findFirstOrThrow({
      where: { internalKind: 'TREASURY', currency: 'CDF' },
    });
    expect(treasury.balance.toFixed()).toBe('-150000');

    const detail = (
      await request(app).get(`/api/admin/transactions/${res.body.id}`).set(auth).expect(200)
    ).body as LedgerTransactionDetailDto;
    expect(detail).toMatchObject({
      type: 'AGENT_FUNDING',
      amount: '150000',
      direction: 'CREDIT',
      externalRef: 'BORD-001',
      account: { id: agent.id, type: 'AGENT' },
    });
    expect(detail.entries.map((e) => [e.wallet.label, e.amount, e.balanceAfter])).toEqual([
      ['Trésorerie KinPay', '-150000', '-150000'],
      [`Kabila ${agent.lastName}`, '150000', '150000'],
    ]);

    const log = await db.auditLog.findFirstOrThrow({
      where: { action: 'TRANSACTION_AGENT_FUNDED' },
    });
    expect(log).toMatchObject({ targetType: 'ACCOUNT', targetId: agent.id });
    expect(log.detail).toContain('Versement : BORD-001');
    expect((await check(auth)).ok).toBe(true);
  });

  it('refuse un agent non éligible, un client, une devise inactive ou trop de décimales', async () => {
    const { auth } = await loginAs('Super Admin');
    const kyc1 = await account('AGENT', { kycLevel: 1 });
    expect((await fund(auth, { agentId: kyc1.id, amount: '100' })).body.error.code).toBe(
      'AGENT_NOT_ELIGIBLE',
    );
    const blocked = await account('AGENT', { status: 'BLOCKED' });
    expect((await fund(auth, { agentId: blocked.id, amount: '100' })).status).toBe(409);
    const client = await account('CLIENT');
    expect((await fund(auth, { agentId: client.id, amount: '100' })).status).toBe(409);

    const agent = await account();
    await db.currency.create({
      data: { code: 'BTC', name: 'Bitcoin', symbol: '₿', kind: 'CRYPTO', decimals: 8 },
    });
    const crypto = await fund(auth, { agentId: agent.id, amount: '1', currency: 'BTC' });
    expect(crypto.body.error.code).toBe('WALLET_CURRENCY_INVALID');
    const precision = await fund(auth, { agentId: agent.id, amount: '10.555' });
    expect(precision.body.error.code).toBe('AMOUNT_PRECISION');
    const zero = await fund(auth, { agentId: agent.id, amount: '0' });
    expect(zero.status).toBe(400);
    const noRef = await fund(auth, { agentId: agent.id, amount: '10', externalRef: '' });
    expect(noRef.body.error.fields.externalRef).toBeDefined();
    expect(await db.ledgerTransaction.count()).toBe(0);
  });

  it('même clé envoyée deux fois : une seule transaction ; autre contenu : refus', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const idempotencyKey = key();
    const a = await fund(auth, { agentId: agent.id, amount: '500', idempotencyKey });
    const b = await fund(auth, { agentId: agent.id, amount: '500', idempotencyKey });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.id).toBe(a.body.id);
    expect(await balance(agent.id)).toBe('500');
    expect(await auditCount({ action: 'TRANSACTION_AGENT_FUNDED' })).toBe(1);

    const other = await fund(auth, { agentId: agent.id, amount: '600', idempotencyKey });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('envois simultanés avec la même clé : une seule transaction', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const idempotencyKey = key();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        fund(auth, { agentId: agent.id, amount: '700', idempotencyKey }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await db.ledgerTransaction.count()).toBe(1);
    expect(await balance(agent.id)).toBe('700');
  });
});

describe('Grand livre : ajustements et contre-passations', () => {
  it('crédit puis débit ; le solde d’un compte ne devient jamais négatif', async () => {
    const { auth } = await loginAs('Finance');
    const client = await account('CLIENT', { kycLevel: 0 });
    expect(
      (await adjust(auth, { accountId: client.id, direction: 'CREDIT', amount: '1000' })).status,
    ).toBe(201);
    expect(
      (await adjust(auth, { accountId: client.id, direction: 'DEBIT', amount: '400' })).status,
    ).toBe(201);
    expect(await balance(client.id)).toBe('600');

    const over = await adjust(auth, { accountId: client.id, direction: 'DEBIT', amount: '601' });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balance(client.id)).toBe('600');

    const noReason = await adjust(auth, {
      accountId: client.id,
      direction: 'CREDIT',
      amount: '1',
      reason: '',
    });
    expect(noReason.body.error.fields.reason).toBeDefined();

    const list = (
      await request(app).get('/api/admin/transactions').query({ accountId: client.id }).set(auth)
    ).body as LedgerTransactionListResponse;
    expect(list.items.map((t) => t.direction)).toEqual(['DEBIT', 'CREDIT']);
    expect(await auditCount({ action: 'TRANSACTION_ADJUSTED' })).toBe(2);
    expect((await check(auth)).ok).toBe(true);
  });

  it('contre-passe une seule fois ; une contre-passation ne se contre-passe pas', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const funded = await fund(auth, { agentId: agent.id, amount: '2000' });
    const rev = await reverse(auth, funded.body.id);
    expect(rev.status).toBe(201);
    expect(await balance(agent.id)).toBe('0');

    const again = await reverse(auth, funded.body.id);
    expect(again.body.error.code).toBe('TRANSACTION_ALREADY_REVERSED');
    const ofReversal = await reverse(auth, rev.body.id);
    expect(ofReversal.body.error.code).toBe('TRANSACTION_NOT_REVERSIBLE');

    const original = (await request(app).get(`/api/admin/transactions/${funded.body.id}`).set(auth))
      .body as LedgerTransactionDetailDto;
    expect(original.reversedBy).toEqual({ id: rev.body.id, reference: rev.body.reference });
    const reversal = (await request(app).get(`/api/admin/transactions/${rev.body.id}`).set(auth))
      .body as LedgerTransactionDetailDto;
    expect(reversal).toMatchObject({ type: 'REVERSAL', direction: 'DEBIT', amount: '2000' });
    expect(reversal.reverses?.id).toBe(funded.body.id);
    expect(await auditCount({ action: 'TRANSACTION_REVERSED' })).toBe(1);
    expect((await check(auth)).ok).toBe(true);
  });

  it('contre-passation refusée si l’agent n’a plus le solde', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const funded = await fund(auth, { agentId: agent.id, amount: '1000' });
    await adjust(auth, { accountId: agent.id, direction: 'DEBIT', amount: '300' });
    const rev = await reverse(auth, funded.body.id);
    expect(rev.status).toBe(409);
    expect(rev.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balance(agent.id)).toBe('700');
  });

  it('contre-passations simultanées : une seule passe', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const funded = await fund(auth, { agentId: agent.id, amount: '1000' });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => reverse(auth, funded.body.id)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await balance(agent.id)).toBe('0');
  });

  it('débits simultanés : le solde ne passe jamais sous zéro', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    await fund(auth, { agentId: agent.id, amount: '1000' });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        adjust(auth, { accountId: agent.id, direction: 'DEBIT', amount: '300' }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await balance(agent.id)).toBe('100');
    expect((await check(auth)).ok).toBe(true);
  });
});

describe('Grand livre : lecture, contrôles et droits', () => {
  it('soldes du compte : une ligne par monnaie active et dernières transactions', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    await fund(auth, { agentId: agent.id, amount: '12.50', currency: 'USD' });
    const dto = (
      await request(app).get(`/api/admin/accounts/${agent.id}/wallets`).set(auth).expect(200)
    ).body as AccountWalletsDto;
    expect(dto.wallets.map((w) => [w.currency, w.balance])).toEqual([
      ['CDF', '0'],
      ['USD', '12.5'],
    ]);
    expect(dto.recent).toHaveLength(1);
  });

  it('un compte créé depuis la console reçoit ses portefeuilles', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app)
      .post('/api/admin/accounts')
      .set(auth)
      .send({ type: 'AGENT', firstName: 'Mbala', lastName: 'Joseph', phone: '0812345678' });
    expect(res.status).toBe(201);
    const wallets = await db.wallet.findMany({ where: { accountId: res.body.id } });
    expect(wallets.map((w) => w.currency).sort()).toEqual(['CDF', 'USD']);
  });

  it('recherche par référence, nom ou référence du versement ; filtre par dates', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const first = await fund(auth, { agentId: agent.id, amount: '100', externalRef: 'BORD-XYZ' });
    await fund(auth, { agentId: agent.id, amount: '200' });
    const search = async (query: Record<string, string>) =>
      (
        (await request(app).get('/api/admin/transactions').query(query).set(auth))
          .body as LedgerTransactionListResponse
      ).total;
    expect(await search({})).toBe(2);
    expect(await search({ q: first.body.reference })).toBe(1);
    expect(await search({ q: 'BORD-XYZ' })).toBe(1);
    expect(await search({ q: agent.lastName! })).toBe(2);
    expect(await search({ from: '2000-01-01', to: '2000-01-02' })).toBe(0);
  });

  it('écritures et transactions ne se modifient ni ne se suppriment', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    await fund(auth, { agentId: agent.id, amount: '100' });
    await expect(db.$executeRaw`UPDATE transactions SET montant = 1`).rejects.toThrow();
    await expect(db.$executeRaw`DELETE FROM ecritures`).rejects.toThrow();
    await expect(db.$executeRaw`DELETE FROM portefeuilles`).rejects.toThrow();
    await expect(
      db.$executeRaw`UPDATE portefeuilles SET solde = -1 WHERE compte_id = ${agent.id}`,
    ).rejects.toThrow();
  });

  it('le contrôle signale un solde qui ne correspond pas aux écritures', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    await fund(auth, { agentId: agent.id, amount: '100' });
    await db.$executeRaw`UPDATE portefeuilles SET solde = 90 WHERE compte_id = ${agent.id}`;
    const res = await check(auth);
    expect(res.ok).toBe(false);
    expect(res.mismatches).toEqual([
      expect.objectContaining({ balance: '90', entriesTotal: '100', currency: 'CDF' }),
    ]);
    expect(res.currencies.find((c) => c.currency === 'CDF')).toMatchObject({ ok: false });
  });

  it('droits : Support voit, Opérations approvisionne, Finance ajuste et contre-passe', async () => {
    const agent = await account();
    const support = await loginAs('Support');
    await request(app).get('/api/admin/transactions').set(support.auth).expect(200);
    expect((await fund(support.auth, { agentId: agent.id, amount: '10' })).status).toBe(403);

    const ops = await loginAs('Opérations');
    const funded = await fund(ops.auth, { agentId: agent.id, amount: '10' });
    expect(funded.status).toBe(201);
    expect(
      (await adjust(ops.auth, { accountId: agent.id, direction: 'CREDIT', amount: '1' })).status,
    ).toBe(403);
    expect((await reverse(ops.auth, funded.body.id)).status).toBe(403);

    const finance = await loginAs('Finance');
    expect((await fund(finance.auth, { agentId: agent.id, amount: '10' })).status).toBe(403);
    expect((await reverse(finance.auth, funded.body.id)).status).toBe(201);
  });
});
