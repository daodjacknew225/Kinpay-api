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

// ── Dépôts et retraits (D42) ──────────────────────────────────

function cash(
  kind: 'deposits' | 'withdrawals',
  auth: Record<string, string>,
  body: Record<string, unknown>,
) {
  return request(app)
    .post(`/api/admin/transactions/${kind}`)
    .set(auth)
    .send({ currency: 'CDF', idempotencyKey: key(), ...body });
}

function defund(auth: Record<string, string>, body: Record<string, unknown>) {
  return request(app)
    .post('/api/admin/transactions/agent-defunding')
    .set(auth)
    .send({ currency: 'CDF', externalRef: 'RECU-001', idempotencyKey: key(), ...body });
}

/** Nouvelle version de la ligne de frais (la plus récente est en vigueur). */
async function setFee(
  operation:
    'AGENT_DEPOSIT' | 'AGENT_WITHDRAWAL' | 'MOBILE_MONEY_DEPOSIT' | 'MOBILE_MONEY_WITHDRAWAL',
  tiers: { from: string; type: 'PERCENT' | 'FIXED'; value: string }[],
) {
  await db.fee.create({
    data: {
      operation,
      currency: 'CDF',
      payer: 'CLIENT',
      updatedAt: new Date(Date.now() + 60_000),
      tiers: { create: tiers },
    },
  });
}

async function internal(kind: 'TREASURY' | 'FEES'): Promise<string> {
  const w = await db.wallet.findFirst({ where: { internalKind: kind, currency: 'CDF' } });
  return w ? w.balance.toFixed() : '0';
}

describe('Grand livre : dépôts et retraits (D42)', () => {
  it('dépôt chez un agent : l’agent cède son solde, le client reçoit le montant moins les frais', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const client = await account('CLIENT', { kycLevel: 0 });
    await fund(auth, { agentId: agent.id, amount: '10000' });
    await setFee('AGENT_DEPOSIT', [{ from: '0', type: 'PERCENT', value: '1' }]);

    const res = await cash('deposits', auth, {
      accountId: client.id,
      amount: '3000',
      channel: 'AGENT',
      agentId: agent.id,
    });
    expect(res.status).toBe(201);
    expect(await balance(client.id)).toBe('2970');
    expect(await balance(agent.id)).toBe('7000');
    expect(await internal('FEES')).toBe('30');

    const detail = (
      await request(app).get(`/api/admin/transactions/${res.body.id}`).set(auth).expect(200)
    ).body as LedgerTransactionDetailDto;
    expect(detail).toMatchObject({
      type: 'DEPOSIT',
      channel: 'AGENT',
      operator: null,
      amount: '3000',
      fee: '30',
      direction: 'CREDIT',
      account: { id: client.id },
      agent: { id: agent.id, displayName: `Kabila ${agent.lastName}` },
    });

    // Vu depuis l'agent : le même dépôt est un débit de son solde
    const ofAgent = (
      await request(app).get('/api/admin/transactions').query({ accountId: agent.id }).set(auth)
    ).body as LedgerTransactionListResponse;
    expect(ofAgent.items.map((t) => [t.type, t.direction])).toEqual([
      ['DEPOSIT', 'DEBIT'],
      ['AGENT_FUNDING', 'CREDIT'],
    ]);
    const wallets = (
      await request(app).get(`/api/admin/accounts/${agent.id}/wallets`).set(auth).expect(200)
    ).body as AccountWalletsDto;
    expect(wallets.recent).toHaveLength(2);
    const byAgentName = (
      await request(app)
        .get('/api/admin/transactions')
        .query({ q: agent.lastName!, type: 'DEPOSIT' })
        .set(auth)
    ).body as LedgerTransactionListResponse;
    expect(byAgentName.total).toBe(1);

    expect(await auditCount({ action: 'TRANSACTION_DEPOSITED' })).toBe(2);

    // Contre-passation : l'agent récupère son solde, le canal reste visible
    const rev = await reverse(auth, res.body.id);
    expect(rev.status).toBe(201);
    expect(await balance(agent.id)).toBe('10000');
    expect(await balance(client.id)).toBe('0');
    const reversal = (await request(app).get(`/api/admin/transactions/${rev.body.id}`).set(auth))
      .body as LedgerTransactionDetailDto;
    expect(reversal).toMatchObject({ channel: 'AGENT', agent: { id: agent.id } });
    expect((await check(auth)).ok).toBe(true);
  });

  it('dépôt refusé : agent sans solde ou non éligible, compte agent ou bloqué, champs manquants', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const client = await account('CLIENT', { kycLevel: 0 });
    const body = { accountId: client.id, amount: '100', channel: 'AGENT', agentId: agent.id };

    expect((await cash('deposits', auth, body)).body.error.code).toBe('AGENT_INSUFFICIENT_FUNDS');
    const kyc1 = await account('AGENT', { kycLevel: 1 });
    expect((await cash('deposits', auth, { ...body, agentId: kyc1.id })).body.error.code).toBe(
      'AGENT_NOT_ELIGIBLE',
    );
    expect((await cash('deposits', auth, { ...body, agentId: client.id })).body.error.code).toBe(
      'AGENT_NOT_ELIGIBLE',
    );
    expect((await cash('deposits', auth, { ...body, accountId: agent.id })).body.error.code).toBe(
      'AGENT_ACCOUNT_OPERATION',
    );
    const blocked = await account('CLIENT', { status: 'BLOCKED' });
    expect((await cash('deposits', auth, { ...body, accountId: blocked.id })).body.error.code).toBe(
      'ACCOUNT_BLOCKED_OPERATION',
    );

    const noAgent = await cash('deposits', auth, { ...body, agentId: undefined });
    expect(noAgent.body.error.fields.agentId).toBeDefined();
    const mm = { accountId: client.id, amount: '100', channel: 'MOBILE_MONEY' };
    const noOperator = await cash('deposits', auth, { ...mm, externalRef: 'MP123' });
    expect(noOperator.body.error.fields.operator).toBeDefined();
    const noRef = await cash('deposits', auth, { ...mm, operator: 'MPESA' });
    expect(noRef.body.error.fields.externalRef).toBeDefined();
    expect(await db.ledgerTransaction.count()).toBe(0);
  });

  it('mobile money : dépôt et retrait sur la trésorerie, frais du retrait en plus', async () => {
    const { auth } = await loginAs('Super Admin');
    const client = await account('MERCHANT', { kycLevel: 1 });
    const mm = { accountId: client.id, channel: 'MOBILE_MONEY', operator: 'MPESA' };
    const dep = await cash('deposits', auth, { ...mm, amount: '5000', externalRef: 'MP-A1' });
    expect(dep.status).toBe(201);
    expect(await balance(client.id)).toBe('5000');
    expect(await internal('TREASURY')).toBe('-5000');

    await setFee('MOBILE_MONEY_WITHDRAWAL', [{ from: '0', type: 'FIXED', value: '100' }]);
    const wd = await cash('withdrawals', auth, {
      ...mm,
      operator: 'ORANGE_MONEY',
      amount: '2000',
      externalRef: 'OM-B2',
    });
    expect(wd.status).toBe(201);
    expect(await balance(client.id)).toBe('2900');
    expect(await internal('TREASURY')).toBe('-3000');
    expect(await internal('FEES')).toBe('100');
    const detail = (await request(app).get(`/api/admin/transactions/${wd.body.id}`).set(auth))
      .body as LedgerTransactionDetailDto;
    expect(detail).toMatchObject({
      type: 'WITHDRAWAL',
      channel: 'MOBILE_MONEY',
      operator: 'ORANGE_MONEY',
      fee: '100',
      direction: 'DEBIT',
      agent: null,
    });

    const over = await cash('withdrawals', auth, { ...mm, amount: '2801', externalRef: 'MP-C3' });
    expect(over.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await auditCount({ action: 'TRANSACTION_WITHDRAWN' })).toBe(1);
    expect((await check(auth)).ok).toBe(true);
  });

  it('retrait chez un agent : reçu obligatoire, l’agent récupère la monnaie électronique', async () => {
    const { auth } = await loginAs('Super Admin');
    const agent = await account();
    const client = await account('CLIENT', { kycLevel: 0 });
    await cash('deposits', auth, {
      accountId: client.id,
      amount: '5000',
      channel: 'MOBILE_MONEY',
      operator: 'AIRTEL_MONEY',
      externalRef: 'AM-1',
    });
    const body = { accountId: client.id, amount: '1000', channel: 'AGENT', agentId: agent.id };
    const noRef = await cash('withdrawals', auth, body);
    expect(noRef.body.error.fields.externalRef).toBeDefined();
    const res = await cash('withdrawals', auth, { ...body, externalRef: 'RECU-42' });
    expect(res.status).toBe(201);
    expect(await balance(client.id)).toBe('4000');
    expect(await balance(agent.id)).toBe('1000');
    expect((await check(auth)).ok).toBe(true);
  });

  it('frais : plage applicable, devis avant confirmation, frais supérieurs au dépôt refusés', async () => {
    const { auth } = await loginAs('Opérations');
    await setFee('MOBILE_MONEY_DEPOSIT', [
      { from: '0', type: 'FIXED', value: '500' },
      { from: '10000', type: 'PERCENT', value: '1' },
    ]);
    const quote = async (amount: string, type = 'DEPOSIT') =>
      (
        await request(app)
          .get('/api/admin/transactions/fee-quote')
          .query({ type, channel: 'MOBILE_MONEY', currency: 'CDF', amount })
          .set(auth)
          .expect(200)
      ).body;
    expect(await quote('20000')).toEqual({ fee: '200', accountAmount: '19800' });
    expect(await quote('9999')).toEqual({ fee: '500', accountAmount: '9499' });
    expect(await quote('1000', 'WITHDRAWAL')).toEqual({ fee: '0', accountAmount: '1000' });

    const client = await account('CLIENT', { kycLevel: 0 });
    const res = await cash('deposits', auth, {
      accountId: client.id,
      amount: '500',
      channel: 'MOBILE_MONEY',
      operator: 'MPESA',
      externalRef: 'MP-9',
    });
    expect(res.body.error.code).toBe('FEE_EXCEEDS_AMOUNT');
  });

  it('plafonds KYC renseignés : par transaction, solde maximum, par jour (hors contre-passations)', async () => {
    const { auth } = await loginAs('Super Admin');
    const client = await account('CLIENT', { kycLevel: 0 });
    await db.kycLevelLimit.update({
      where: { level_currency: { level: 0, currency: 'CDF' } },
      data: { perTransaction: '1000', perDay: '1500', maxBalance: '1200' },
    });
    const mm = (amount: string) => ({
      accountId: client.id,
      amount,
      channel: 'MOBILE_MONEY',
      operator: 'MPESA',
      externalRef: `MP-${amount}`,
    });
    expect((await cash('deposits', auth, mm('1001'))).body.error.code).toBe(
      'KYC_LIMIT_TRANSACTION',
    );
    expect((await cash('deposits', auth, mm('1000'))).status).toBe(201);
    expect((await cash('deposits', auth, mm('300'))).body.error.code).toBe('KYC_LIMIT_BALANCE');
    const wd = await cash('withdrawals', auth, mm('400'));
    expect(wd.status).toBe(201);
    expect((await cash('deposits', auth, mm('200'))).body.error.code).toBe('KYC_LIMIT_DAY');
    await reverse(auth, wd.body.id);
    expect((await cash('deposits', auth, mm('200'))).status).toBe(201);
    expect(await balance(client.id)).toBe('1200');
  });

  it('retrait d’agent : KinPay lui remet du liquide, son solde baisse', async () => {
    const { auth } = await loginAs('Opérations');
    const agent = await account();
    await fund(auth, { agentId: agent.id, amount: '1000' });
    const res = await defund(auth, { agentId: agent.id, amount: '400' });
    expect(res.status).toBe(201);
    expect(await balance(agent.id)).toBe('600');
    expect(await internal('TREASURY')).toBe('-600');
    expect((await defund(auth, { agentId: agent.id, amount: '700' })).body.error.code).toBe(
      'INSUFFICIENT_FUNDS',
    );
    const client = await account('CLIENT');
    expect((await defund(auth, { agentId: client.id, amount: '1' })).body.error.code).toBe(
      'AGENT_REQUIRED',
    );
    expect((await defund(auth, { agentId: agent.id, amount: '1', externalRef: '' })).status).toBe(
      400,
    );
    expect(await auditCount({ action: 'TRANSACTION_AGENT_DEFUNDED' })).toBe(1);
  });

  it('droits : Opérations enregistre dépôts et retraits, Support et Finance non', async () => {
    const client = await account('CLIENT', { kycLevel: 0 });
    const body = {
      accountId: client.id,
      amount: '100',
      channel: 'MOBILE_MONEY',
      operator: 'MPESA',
      externalRef: 'MP-1',
    };
    for (const role of ['Support', 'Finance']) {
      const { auth } = await loginAs(role);
      expect((await cash('deposits', auth, body)).status).toBe(403);
      expect((await cash('withdrawals', auth, body)).status).toBe(403);
    }
    const ops = await loginAs('Opérations');
    expect((await cash('deposits', ops.auth, body)).status).toBe(201);
    expect((await cash('withdrawals', ops.auth, body)).status).toBe(201);
  });
});
