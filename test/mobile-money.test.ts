import { createHmac, randomUUID } from 'node:crypto';
import type {
  AdminMobileMoneyOperationDto,
  LedgerCheckDto,
  MobileMoneyAvailabilityDto,
  MobileMoneyOperationDto,
  PartnerCountryDto,
  MobileMoneyOperationListResponse,
  SpaceLoginResponse,
} from '../src/domain';
import request from 'supertest';
import { resetEnvCache } from '../src/config/env';
import { hashPassword } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { setPartnerFetch } from '../src/lib/saspay';
import { clearNetworkCache, sweep } from '../src/modules/mobile-money/mobile-money.service';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

const WEBHOOK_SECRET = 'whsec_test_kinpay_0123456789';
const SAVED = { ...process.env };

/** Faux partenaire : enregistre les appels et répond selon l'état voulu par le test. */
interface FakeOp {
  kind: 'payment' | 'payout';
  status: string;
  body: Record<string, unknown>;
  key: string | null;
}
const partner = {
  ops: new Map<string, FakeOp>(),
  calls: [] as { method: string; path: string }[],
  /** Réponse forcée au prochain envoi (refus, panne). */
  next: null as { status: number; body: unknown } | null,
  down: false,
  /** Réponse de GET /pricing/my-rates/ (null : liste indisponible, catalogue proposé). */
  rates: null as unknown[] | null,
};

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const path = url.replace(/^https?:\/\/[^/]+\/api\/v1/, '');
  if (path.startsWith('/pricing/my-rates/')) {
    const body = partner.rates ?? { success: false, error: { code: 'not_found', message: '—' } };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: partner.rates ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }
  partner.calls.push({ method: init.method ?? 'GET', path });
  if (partner.down) return Promise.reject(new Error('ECONNREFUSED'));
  const json = (status: number, body: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  if (partner.next) {
    const n = partner.next;
    partner.next = null;
    return json(n.status, n.body);
  }
  const headers = init.headers as Record<string, string>;
  if (init.method === 'POST') {
    const key = headers['Idempotency-Key'] ?? null;
    const existing = [...partner.ops.entries()].find(([, o]) => key && o.key === key);
    if (existing) return json(200, { success: true, data: { id: existing[0], status: 'PENDING' } });
    const id = `sp_${partner.ops.size + 1}`;
    partner.ops.set(id, {
      kind: path.startsWith('/payments') ? 'payment' : 'payout',
      status: 'PENDING',
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      key,
    });
    const hosted = ['card', 'crypto'].includes(String(partner.ops.get(id)!.body['network']));
    return json(201, {
      success: true,
      data: { id, status: 'PENDING', checkout_url: hosted ? `https://pay.saspay.test/${id}` : '' },
    });
  }
  const id = /\/(payments|payouts)\/([^/]+)\/verify/.exec(path)?.[2] ?? '';
  const op = partner.ops.get(id);
  if (!op) return json(404, { success: false, error: { code: 'not_found', message: 'Inconnu' } });
  return json(200, {
    success: true,
    data: { id, status: op.status, reference: `TXN-${id}`, client_fee: '250.00' },
  });
}

function configure(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    SASPAY_API_URL: 'https://sandbox-api.saspay.me/api/v1',
    SASPAY_SECRET_KEY: 'sk_test_kinpay_0123456789',
    SASPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    SASPAY_TEST_MAX_AMOUNT: '',
    SASPAY_TEST_MAX_AMOUNT_USD: '',
    SASPAY_TEST_ALLOWED_PHONES: '',
    ...extra,
  });
  resetEnvCache();
}

beforeEach(async () => {
  await resetDb();
  partner.ops.clear();
  partner.calls.length = 0;
  partner.next = null;
  partner.down = false;
  partner.rates = null;
  clearNetworkCache();
  setPartnerFetch(fakeFetch);
  configure();
});
afterAll(async () => {
  setPartnerFetch(null);
  process.env = SAVED;
  resetEnvCache();
  await disconnectPrisma();
});

const PIN = '481516';
let phoneSeq = 0;
const key = () => randomUUID();
type Auth = Record<string, string>;

async function holder(opts: { type?: 'CLIENT' | 'AGENT' | 'MERCHANT'; kycLevel?: number } = {}) {
  phoneSeq += 1;
  const account = await db.account.create({
    data: {
      type: opts.type ?? 'CLIENT',
      firstName: 'Grâce',
      lastName: 'Test',
      phone: `+24399${String(3000000 + phoneSeq).slice(-7)}`,
      kycLevel: opts.kycLevel ?? 1,
      pinHash: await hashPassword(PIN),
      activatedAt: new Date(),
    },
  });
  const res = await request(app)
    .post('/api/me/auth/login')
    .send({ phone: account.phone, pin: PIN });
  return {
    account,
    auth: { Authorization: `Bearer ${(res.body as SpaceLoginResponse).accessToken}` } as Auth,
  };
}

async function credit(admin: Auth, accountId: string, amount: string) {
  const res = await request(app).post('/api/admin/transactions/adjustments').set(admin).send({
    accountId,
    currency: 'CDF',
    direction: 'CREDIT',
    amount,
    reason: 'Solde de départ',
    idempotencyKey: key(),
  });
  expect(res.status).toBe(201);
}

async function balance(
  where: { accountId: string } | { internalKind: 'FEES' | 'PAYMENT_PARTNER' },
) {
  const w = await db.wallet.findFirst({ where: { ...where, currency: 'CDF' } });
  return w ? w.balance.toFixed() : '0';
}

async function setFee(
  operation: 'MOBILE_MONEY_DEPOSIT' | 'MOBILE_MONEY_WITHDRAWAL',
  value: string,
) {
  await db.fee.create({
    data: {
      operation,
      currency: 'CDF',
      payer: 'CLIENT',
      updatedAt: new Date(Date.now() + 60_000),
      tiers: { create: [{ from: '0', type: 'PERCENT', value }] },
    },
  });
}

function webhook(body: unknown, opts: { secret?: string; timestamp?: number } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET)
    .update(`${ts}.${raw}`)
    .digest('hex');
  return request(app)
    .post('/api/webhooks/saspay')
    .set('Content-Type', 'application/json')
    .set('X-Webhook-Signature', signature)
    .set('X-Webhook-Timestamp', ts)
    .set('X-Webhook-Event', (body as { event: string }).event)
    .send(raw);
}

function deposit(auth: Auth, phone: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/me/mobile-money/deposits')
    .set(auth)
    .send({
      currency: 'CDF',
      amount: '10000',
      operator: 'AIRTEL_MONEY',
      phone,
      idempotencyKey: key(),
      ...body,
    });
}

function withdraw(auth: Auth, phone: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/me/mobile-money/withdrawals')
    .set(auth)
    .send({
      currency: 'CDF',
      amount: '10000',
      operator: 'AIRTEL_MONEY',
      phone,
      pin: PIN,
      idempotencyKey: key(),
      ...body,
    });
}

async function ledgerBalanced(admin: Auth) {
  const res = await request(app).get('/api/admin/transactions/ledger-check').set(admin);
  expect((res.body as LedgerCheckDto).ok).toBe(true);
}

describe('Mobile money par SasPay (D45)', () => {
  it('ajout d’argent : rien au grand livre avant la confirmation, crédit à la notification', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await setFee('MOBILE_MONEY_DEPOSIT', '1');

    const quote = await request(app)
      .get('/api/me/mobile-money/quote')
      .query({ direction: 'DEPOSIT', currency: 'CDF', amount: '10000' })
      .set(grace.auth);
    expect(quote.body).toEqual({
      fee: '100',
      accountAmount: '9900',
      currency: 'CDF',
      localCurrency: 'CDF',
      localFee: '100',
      rate: '1',
    });

    const res = await deposit(grace.auth, grace.account.phone);
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({ status: 'PENDING', amount: '10000', fee: '100' });
    const sent = partner.ops.get('sp_1')!;
    expect(sent.kind).toBe('payment');
    expect(sent.key).toBe(op.id);
    expect(sent.body).toMatchObject({
      amount: '10000',
      currency: 'CDF',
      country: 'CD',
      network: 'airtel_cd',
      fee_charge_mode: 'DEDUCTED',
    });
    expect(await balance({ accountId: grace.account.id })).toBe('0');

    partner.ops.get('sp_1')!.status = 'SUCCESS';
    const hook = await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    expect(hook.status).toBe(200);
    expect(await balance({ accountId: grace.account.id })).toBe('9900');
    expect(await balance({ internalKind: 'FEES' })).toBe('100');
    expect(await balance({ internalKind: 'PAYMENT_PARTNER' })).toBe('-10000');

    // Notification renvoyée : aucun second crédit
    await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    expect(await balance({ accountId: grace.account.id })).toBe('9900');

    const after = await request(app)
      .get(`/api/me/mobile-money/operations/${op.id}`)
      .set(grace.auth);
    expect(after.body).toMatchObject({ status: 'SUCCESS', accountAmount: '9900' });
    expect((after.body as MobileMoneyOperationDto).transactionRef).toMatch(/^KP-/);
    const row = await db.mobileMoneyOperation.findUniqueOrThrow({ where: { id: op.id } });
    expect(row.providerRef).toBe('TXN-sp_1');
    expect(row.providerFee?.toFixed()).toBe('250');
    expect(await auditCount({ action: 'MOBILE_MONEY_SUCCEEDED' })).toBe(1);
    await ledgerBalanced(admin);
  });

  it('ajout d’argent refusé ou annulé : aucune écriture, opération échouée', async () => {
    const grace = await holder();
    const res = await deposit(grace.auth, grace.account.phone);
    partner.ops.get('sp_1')!.status = 'CANCELLED';
    await webhook({ event: 'transaction.cancelled', data: { id: 'sp_1' } });
    const op = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (res.body as MobileMoneyOperationDto).id },
    });
    expect(op.status).toBe('FAILED');
    expect(op.transactionId).toBeNull();
    expect(await balance({ accountId: grace.account.id })).toBe('0');
  });

  it('notification non signée, mal signée, trop ancienne ou inconnue : 200 sans effet', async () => {
    const grace = await holder();
    await deposit(grace.auth, grace.account.phone);
    partner.ops.get('sp_1')!.status = 'SUCCESS';
    const body = { event: 'transaction.success', data: { id: 'sp_1' } };

    const unsigned = await request(app)
      .post('/api/webhooks/saspay')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));
    expect(unsigned.status).toBe(200);
    expect((await webhook(body, { secret: 'whsec_autre_secret_000' })).status).toBe(200);
    const old = Math.floor(Date.now() / 1000) - 600;
    expect((await webhook(body, { timestamp: old })).status).toBe(200);
    expect((await webhook({ event: 'transaction.success', data: { id: 'sp_x' } })).status).toBe(
      200,
    );
    expect((await webhook({ event: 'webhook.test', data: {} })).status).toBe(200);
    expect(await balance({ accountId: grace.account.id })).toBe('0');
    expect((await request(app).get('/api/webhooks/saspay')).status).toBe(200);
  });

  it('vers mobile money : débit immédiat, paiement confirmé, contrôle du PIN', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await credit(admin, grace.account.id, '50000');
    await setFee('MOBILE_MONEY_WITHDRAWAL', '2');

    const badPin = await withdraw(grace.auth, '+243991234567', { pin: '000000' });
    expect(badPin.status).toBe(400);
    expect(badPin.body.error.code).toBe('TRANSFER_PIN_INVALID');
    expect(partner.ops.size).toBe(0);

    const res = await withdraw(grace.auth, '+243991234567');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'PENDING', accountAmount: '10200' });
    expect(partner.ops.get('sp_1')!.body).toMatchObject({
      method: 'airtel_cd',
      recipient: { msisdn: '+243991234567' },
      fee_charge_mode: 'ADD_ON',
    });
    expect(await balance({ accountId: grace.account.id })).toBe('39800');
    expect(await balance({ internalKind: 'PAYMENT_PARTNER' })).toBe('10000');

    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    const op = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (res.body as MobileMoneyOperationDto).id },
    });
    expect(op.status).toBe('SUCCESS');
    expect(await balance({ accountId: grace.account.id })).toBe('39800');
    await ledgerBalanced(admin);
  });

  it('vers mobile money échoué : remboursement automatique (frais compris)', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await credit(admin, grace.account.id, '50000');
    await setFee('MOBILE_MONEY_WITHDRAWAL', '2');
    await withdraw(grace.auth, '+243991234567');
    partner.ops.get('sp_1')!.status = 'FAILED';
    await webhook({ event: 'transaction.failed', data: { id: 'sp_1' } });
    await webhook({ event: 'transaction.failed', data: { id: 'sp_1' } });
    expect(await balance({ accountId: grace.account.id })).toBe('50000');
    expect(await balance({ internalKind: 'FEES' })).toBe('0');
    expect(await balance({ internalKind: 'PAYMENT_PARTNER' })).toBe('0');
    expect(await db.ledgerTransaction.count({ where: { type: 'REVERSAL' } })).toBe(1);
    await ledgerBalanced(admin);
  });

  it('refus immédiat du partenaire : retrait remboursé, motif lisible', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await credit(admin, grace.account.id, '50000');
    partner.next = {
      status: 403,
      body: { success: false, error: { code: 'ip_not_whitelisted', message: 'IP' } },
    };
    const res = await withdraw(grace.auth, '+243991234567');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'FAILED' });
    expect((res.body as MobileMoneyOperationDto).failureReason).toMatch(/liste blanche/);
    expect(await balance({ accountId: grace.account.id })).toBe('50000');
  });

  it('solde du partenaire insuffisant dans le pays : message clair, retrait remboursé', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await credit(admin, grace.account.id, '50000');
    partner.next = {
      status: 422,
      body: {
        success: false,
        error: { message: 'Solde disponible insuffisant.', code: 'insufficient_balance' },
        code: 422,
      },
    };
    const res = await withdraw(grace.auth, '+243991234567');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'FAILED',
      failureReason: 'Envoi momentanément indisponible vers ce pays. Réessayez plus tard.',
    });
    expect(await balance({ accountId: grace.account.id })).toBe('50000');

    // Même cas, réponse constatée en recette (solde Côte d'Ivoire vide) : no_route_available
    partner.next = {
      status: 422,
      body: { success: false, error: { message: 'No route', code: 'no_route_available' } },
    };
    const route = await withdraw(grace.auth, '+243991234567');
    expect(route.body).toMatchObject({
      status: 'FAILED',
      failureReason: 'Envoi momentanément indisponible vers ce pays. Réessayez plus tard.',
    });
    // À l'ajout d'argent, le même code reste « opérateur indisponible »
    partner.next = {
      status: 422,
      body: { success: false, error: { message: 'No route', code: 'no_route_available' } },
    };
    const payin = await deposit(grace.auth, '+243991234567');
    expect(payin.body).toMatchObject({
      status: 'FAILED',
      failureReason: 'Opérateur momentanément indisponible.',
    });
    expect(await balance({ accountId: grace.account.id })).toBe('50000');
    await ledgerBalanced(admin);
  });

  it('partenaire injoignable : demande conservée puis renvoyée avec la même clé', async () => {
    const grace = await holder();
    partner.down = true;
    const res = await deposit(grace.auth, grace.account.phone);
    expect(res.body).toMatchObject({ status: 'PENDING' });
    partner.down = false;
    await sweep(new Date(Date.now() + 120_000));
    expect(partner.ops.get('sp_1')?.key).toBe((res.body as MobileMoneyOperationDto).id);
  });

  it('vérification périodique : dépôt confirmé sans notification, puis délai dépassé', async () => {
    const grace = await holder();
    const first = await deposit(grace.auth, grace.account.phone);
    const second = await deposit(grace.auth, grace.account.phone);
    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await sweep(new Date(Date.now() + 120_000));
    const ok = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (first.body as MobileMoneyOperationDto).id },
    });
    expect(ok.status).toBe('SUCCESS');
    expect(await balance({ accountId: grace.account.id })).toBe('10000');

    await sweep(new Date(Date.now() + 16 * 60_000));
    const late = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (second.body as MobileMoneyOperationDto).id },
    });
    expect(late.status).toBe('FAILED');
    expect(late.failureReason).toMatch(/Délai dépassé/);

    // Paiement confirmé après le délai : l'argent a été reçu, le compte est crédité
    partner.ops.get('sp_2')!.status = 'SUCCESS';
    await webhook({ event: 'transaction.success', data: { id: 'sp_2' } });
    expect(await balance({ accountId: grace.account.id })).toBe('20000');
  });

  it('un retrait sans réponse n’est jamais remboursé d’office après le délai', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await credit(admin, grace.account.id, '50000');
    const res = await withdraw(grace.auth, '+243991234567');
    await sweep(new Date(Date.now() + 60 * 60_000));
    const op = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (res.body as MobileMoneyOperationDto).id },
    });
    expect(op.status).toBe('PENDING');
    expect(await balance({ accountId: grace.account.id })).toBe('40000');
  });

  it('garde-fous : devise, opérateur, type de compte, solde, plafond, même clé', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const phone = grace.account.phone;

    // Portefeuille dans une devise que KinPay ne tient pas
    expect((await deposit(grace.auth, phone, { currency: 'XOF' })).body.error.code).toBe(
      'WALLET_CURRENCY_INVALID',
    );
    // Autre monnaie active (euro) sans cours : ni proposée, ni convertible
    await db.currency.create({
      data: { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2, kind: 'FIAT', isActive: true },
    });
    expect((await deposit(grace.auth, phone, { currency: 'EUR' })).body.error.code).toBe(
      'MOBILE_MONEY_RATE_MISSING',
    );
    const offered = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(offered.body.walletCurrencies).toEqual(['CDF']);
    // Avec un cours : tous les portefeuilles sont proposés
    await db.exchangeRate.create({
      data: { base: 'EUR', quote: 'CDF', buy: '3000', sell: '3100', source: 'MANUAL' },
    });
    const all = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(all.body.walletCurrencies).toEqual(['CDF', 'EUR']);
    // Portefeuille en dollars sans taux USD → CDF : conversion impossible
    expect((await deposit(grace.auth, phone, { currency: 'USD' })).body.error.code).toBe(
      'MOBILE_MONEY_RATE_MISSING',
    );
    expect((await withdraw(grace.auth, phone)).body.error.code).toBe('INSUFFICIENT_FUNDS');

    const idempotencyKey = key();
    const a = await deposit(grace.auth, phone, { idempotencyKey });
    const b = await deposit(grace.auth, phone, { idempotencyKey });
    expect(b.body.id).toBe(a.body.id);
    expect(partner.ops.size).toBe(1);
    expect((await deposit(grace.auth, phone, { idempotencyKey, amount: '20000' })).status).toBe(
      409,
    );

    const agent = await holder({ type: 'AGENT' });
    const res = await request(app)
      .post('/api/admin/transactions/mobile-money/deposits')
      .set(admin)
      .send({
        accountId: agent.account.id,
        currency: 'CDF',
        amount: '5000',
        operator: 'MPESA',
        phone: '+243811234567',
        idempotencyKey: key(),
      });
    expect(res.body.error.code).toBe('MOBILE_MONEY_ACCOUNT_TYPE');
  });

  it('API réelle hors production : désactivée sans plafond, bornée avec', async () => {
    const grace = await holder();
    configure({ SASPAY_API_URL: 'https://api.saspay.me/api/v1' });
    const off = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(off.body).toMatchObject({ enabled: false });
    expect((await deposit(grace.auth, grace.account.phone)).status).toBe(503);

    configure({
      SASPAY_API_URL: 'https://api.saspay.me/api/v1',
      SASPAY_TEST_MAX_AMOUNT: '1000',
      SASPAY_TEST_ALLOWED_PHONES: `${grace.account.phone}, +243990000000`,
    });
    const on = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(on.body).toMatchObject({ enabled: true, testMaxAmount: '1000' });
    const tooMuch = await deposit(grace.auth, grace.account.phone, { amount: '5000' });
    expect(tooMuch.body.error.code).toBe('MOBILE_MONEY_TEST_RESTRICTED');
    const other = await deposit(grace.auth, '+243991111111', { amount: '1000' });
    expect(other.body.error.code).toBe('MOBILE_MONEY_TEST_RESTRICTED');
    expect((await deposit(grace.auth, grace.account.phone, { amount: '1000' })).status).toBe(201);

    // Sans liste de numéros : plafond seulement, tous les numéros
    configure({ SASPAY_API_URL: 'https://api.saspay.me/api/v1', SASPAY_TEST_MAX_AMOUNT: '1000' });
    expect((await deposit(grace.auth, '+243991111111', { amount: '1000' })).status).toBe(201);
    expect((await deposit(grace.auth, '+243991111111', { amount: '5000' })).body.error.code).toBe(
      'MOBILE_MONEY_TEST_RESTRICTED',
    );
  });

  it('console : dépôt via SasPay, liste et détail des opérations', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const res = await request(app)
      .post('/api/admin/transactions/mobile-money/deposits')
      .set(admin)
      .send({
        accountId: grace.account.id,
        currency: 'CDF',
        amount: '5000',
        operator: 'MPESA',
        phone: '+243811234567',
        reason: 'Dépôt au guichet',
        idempotencyKey: key(),
      });
    expect(res.status).toBe(201);
    const op = res.body as AdminMobileMoneyOperationDto;
    expect(op).toMatchObject({ providerId: 'sp_1', note: 'Dépôt au guichet' });
    expect(op.createdBy).toMatch(/Test Admin/);
    expect(partner.ops.get('sp_1')!.body).toMatchObject({ network: 'vodacom_cd' });

    const list = await request(app)
      .get('/api/admin/transactions/mobile-money')
      .query({ status: 'PENDING' })
      .set(admin);
    expect((list.body as MobileMoneyOperationListResponse).total).toBe(1);

    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await db.mobileMoneyOperation.update({
      where: { id: op.id },
      data: { lastCheckedAt: new Date(Date.now() - 60_000) },
    });
    const detail = await request(app)
      .get(`/api/admin/transactions/mobile-money/${op.id}`)
      .set(admin);
    expect(detail.body).toMatchObject({ status: 'SUCCESS', account: { id: grace.account.id } });
    expect(await balance({ accountId: grace.account.id })).toBe('5000');
  });

  it('carte bancaire (D46) : USD, page de paiement, retour vers l’espace, crédit au canal carte', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await db.fee.create({
      data: {
        operation: 'CARD_DEPOSIT',
        currency: 'USD',
        payer: 'CLIENT',
        updatedAt: new Date(Date.now() + 60_000),
        tiers: { create: [{ from: '0', type: 'PERCENT', value: '2' }] },
      },
    });
    const quote = await request(app)
      .get('/api/me/mobile-money/quote')
      .query({ direction: 'DEPOSIT', method: 'CARD', currency: 'USD', amount: '50' })
      .set(grace.auth);
    expect(quote.body).toEqual({
      fee: '1',
      accountAmount: '49',
      currency: 'USD',
      localCurrency: 'USD',
      localFee: '1',
      rate: '1',
    });

    const res = await request(app)
      .post('/api/me/mobile-money/hosted-deposits')
      .set(grace.auth)
      .set('Origin', 'https://ailleurs.example')
      .send({ method: 'CARD', currency: 'USD', amount: '50', idempotencyKey: key() });
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({
      method: 'CARD',
      status: 'PENDING',
      currency: 'USD',
      operator: null,
      phone: null,
      checkoutUrl: 'https://pay.saspay.test/sp_1',
    });
    expect(partner.ops.get('sp_1')!.body).toMatchObject({
      amount: '50',
      currency: 'USD',
      network: 'card',
      fee_charge_mode: 'DEDUCTED',
      // Origine inconnue : retour vers l'adresse officielle de l'espace
      return_url: `http://localhost:4200/client/ajouter?operation=${op.id}`,
      customer: { phone: grace.account.phone },
    });

    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    const usd = await db.wallet.findUniqueOrThrow({
      where: { accountId_currency: { accountId: grace.account.id, currency: 'USD' } },
    });
    expect(usd.balance.toFixed()).toBe('49');
    const t = await db.ledgerTransaction.findFirstOrThrow({ where: { type: 'DEPOSIT' } });
    expect(t).toMatchObject({ channel: 'CARD', operator: null, currency: 'USD' });
    await ledgerBalanced(admin);
  });

  it('carte : USD seulement ; hors production, plafond en dollars et compte de test ; crypto par Fondeka (D50)', async () => {
    const grace = await holder();
    const hosted = (body: Record<string, unknown>) =>
      request(app)
        .post('/api/me/mobile-money/hosted-deposits')
        .set(grace.auth)
        .send({ method: 'CARD', currency: 'USD', amount: '10', idempotencyKey: key(), ...body });
    expect((await hosted({ currency: 'CDF' })).body.error.code).toBe(
      'ONLINE_PAYMENT_CURRENCY_UNSUPPORTED',
    );
    // La crypto ne passe plus par la page SasPay (D50)
    expect((await hosted({ method: 'CRYPTO' })).status).toBe(503);
    expect((await hosted({ method: 'MOBILE_MONEY' })).status).toBe(400);

    // API réelle hors production : sans plafond en dollars, carte et crypto restent fermées
    configure({
      SASPAY_API_URL: 'https://api.saspay.me/api/v1',
      SASPAY_TEST_MAX_AMOUNT: '1000',
      SASPAY_TEST_ALLOWED_PHONES: grace.account.phone,
    });
    const closed = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(closed.body).toMatchObject({ enabled: true, hosted: { methods: [] } });
    expect((await hosted({})).status).toBe(503);

    configure({
      SASPAY_API_URL: 'https://api.saspay.me/api/v1',
      SASPAY_TEST_MAX_AMOUNT: '1000',
      SASPAY_TEST_MAX_AMOUNT_USD: '5',
      SASPAY_TEST_ALLOWED_PHONES: '+243990000000',
    });
    const open = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(open.body.hosted).toEqual({
      methods: ['CARD'],
      currency: 'USD',
      testMaxAmount: '5',
    });
    expect((await hosted({ amount: '6' })).body.error.code).toBe('MOBILE_MONEY_TEST_RESTRICTED');
    // Compte dont le numéro n'est pas dans la liste de test
    expect((await hosted({ amount: '5' })).body.error.code).toBe('MOBILE_MONEY_TEST_RESTRICTED');

    configure({
      SASPAY_API_URL: 'https://api.saspay.me/api/v1',
      SASPAY_TEST_MAX_AMOUNT: '1000',
      SASPAY_TEST_MAX_AMOUNT_USD: '5',
      SASPAY_TEST_ALLOWED_PHONES: grace.account.phone,
    });
    const ok = await hosted({ amount: '5' });
    expect(ok.status).toBe(201);
    expect(partner.ops.get('sp_1')!.body).toMatchObject({ network: 'card' });
  });

  it('carte non activée chez le partenaire : opération échouée, message clair pour le client', async () => {
    const grace = await holder();
    partner.next = {
      status: 403,
      body: { success: false, error: { code: 'card_payments_disabled', message: 'Disabled' } },
    };
    const res = await request(app)
      .post('/api/me/mobile-money/hosted-deposits')
      .set(grace.auth)
      .send({ method: 'CARD', currency: 'USD', amount: '1', idempotencyKey: key() });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'FAILED',
      failureReason:
        'Le paiement par carte bancaire n’est pas encore disponible. Essayez un autre moyen.',
    });
  });

  it('hors RDC (D47) : pays ouvert par son taux, frais du pays, conversion vers le portefeuille choisi', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const available = async () =>
      (
        (await request(app).get('/api/me/mobile-money/availability').set(grace.auth)).body as {
          countries: { code: string }[];
        }
      ).countries.map((c) => c.code);
    expect(await available()).toEqual(['CD']);

    // Taux : 1 USD = 2 800 / 2 900 FC ; 1 XOF = 4,5 / 5 FC (achat / vente)
    expect(
      (
        await request(app)
          .post('/api/admin/settings/exchange-rates')
          .set(admin)
          .send({ base: 'USD', buy: '2800', sell: '2900' })
      ).status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .post('/api/admin/settings/partner-currencies/XOF/rate')
          .set(admin)
          .send({ buy: '4.5', sell: '5' })
      ).status,
    ).toBe(204);
    // Les 7 pays du franc CFA ouest-africain s'ouvrent ensemble
    // (et la RD Congo en dollars, dès le cours du dollar)
    expect(await available()).toEqual(['CD', 'XC', 'BJ', 'BF', 'CI', 'ML', 'NE', 'SN', 'TG']);

    // Frais de dépôt en Côte d'Ivoire : 2 %, en XOF
    const fees = await request(app)
      .put('/api/admin/settings/partner-countries/CI/fees')
      .set(admin)
      .send({ direction: 'DEPOSIT', tiers: [{ from: '0', type: 'PERCENT', value: '2' }] });
    expect(fees.body).toEqual({ changed: 1 });
    const list = await request(app).get('/api/admin/settings/partner-countries').set(admin);
    const ci = (list.body as PartnerCountryDto[]).find((c) => c.code === 'CI')!;
    expect(ci).toMatchObject({
      currency: 'XOF',
      available: true,
      rate: { buy: '4.5', sell: '5' },
      fees: { DEPOSIT: { tiers: [{ from: '0', type: 'PERCENT', value: '2' }] }, WITHDRAWAL: null },
    });
    expect((list.body as PartnerCountryDto[])[0]).toMatchObject({ code: 'CD', home: true });
    expect((list.body as PartnerCountryDto[]).find((c) => c.code === 'GH')).toMatchObject({
      available: false,
      rate: null,
    });

    // 10 000 XOF vers le portefeuille en dollars : taux 4,5 / 2 900, frais 200 XOF
    const quote = await request(app)
      .get('/api/me/mobile-money/quote')
      .query({ direction: 'DEPOSIT', country: 'CI', currency: 'USD', amount: '10000' })
      .set(grace.auth);
    expect(quote.body).toEqual({
      fee: '0.31',
      accountAmount: '15.2',
      currency: 'USD',
      localCurrency: 'XOF',
      localFee: '200',
      rate: '0.001551724138',
    });
    const res = await deposit(grace.auth, '+225 07 01 02 03 04', {
      country: 'CI',
      network: 'orange_ci',
      operator: undefined,
      currency: 'USD',
      // Orange Côte d'Ivoire : code de paiement généré par le client avant de payer
      otp: '4821',
    });
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({
      country: 'CI',
      network: 'orange_ci',
      networkName: 'Orange Money',
      operator: null,
      phone: '+2250701020304',
      currency: 'USD',
      amount: '15.51',
      fee: '0.31',
      accountAmount: '15.2',
      localCurrency: 'XOF',
      localAmount: '10000',
      localFee: '200',
    });
    // Le partenaire reçoit le montant du pays, dans sa devise
    expect(partner.ops.get('sp_1')!.body).toMatchObject({
      amount: '10000',
      currency: 'XOF',
      country: 'CI',
      network: 'orange_ci',
      otp: '4821',
      customer: { phone: '+2250701020304' },
    });
    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    const usd = await db.wallet.findUniqueOrThrow({
      where: { accountId_currency: { accountId: grace.account.id, currency: 'USD' } },
    });
    expect(usd.balance.toFixed()).toBe('15.2');
    const t = await db.ledgerTransaction.findFirstOrThrow({ where: { type: 'DEPOSIT' } });
    expect(t).toMatchObject({ currency: 'USD', channel: 'MOBILE_MONEY', operator: null });
    expect(t.reason?.replace(/\s/g, ' ')).toBe(
      'Mobile money Côte d’Ivoire · Orange Money · 10 000 XOF',
    );

    // Vers Wave Côte d'Ivoire depuis le portefeuille en francs : 1 000 XOF × 5 = 5 000 FC
    await credit(admin, grace.account.id, '50000');
    const out = await withdraw(grace.auth, '+2250501020304', {
      country: 'CI',
      network: 'wave_ci',
      operator: undefined,
      amount: '1000',
    });
    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ accountAmount: '5000', localAmount: '1000', rate: '5' });
    expect(await balance({ accountId: grace.account.id })).toBe('45000');
    expect(partner.ops.get('sp_2')!.body).toMatchObject({
      amount: '1000',
      currency: 'XOF',
      country: 'CI',
      method: 'wave_ci',
    });
    await ledgerBalanced(admin);

    // Réseau d'un autre pays, numéro d'un autre pays, pays sans taux, pays désactivé
    const ci2 = { country: 'CI', operator: undefined };
    expect(
      (await deposit(grace.auth, '+2250701020304', { ...ci2, network: 'orange_sn' })).body.error
        .code,
    ).toBe('MOBILE_MONEY_NETWORK_UNSUPPORTED');
    expect(
      (await deposit(grace.auth, '+243991234567', { ...ci2, network: 'orange_ci' })).status,
    ).toBe(400);
    expect(
      (
        await deposit(grace.auth, '+233201234567', {
          country: 'GH',
          network: 'mtn_gh',
          operator: undefined,
        })
      ).body.error.code,
    ).toBe('MOBILE_MONEY_COUNTRY_UNAVAILABLE');
    await request(app)
      .patch('/api/admin/settings/partner-countries/CI')
      .set(admin)
      .send({ isActive: false })
      .expect(204);
    expect(
      (await deposit(grace.auth, '+2250701020304', { ...ci2, network: 'orange_ci' })).body.error
        .code,
    ).toBe('MOBILE_MONEY_COUNTRY_UNAVAILABLE');
    expect(await available()).not.toContain('CI');
  });

  it('Africell RDC (15/12/2026) : Afrimoney, réseau afrimoney_cd chez le partenaire', async () => {
    const grace = await holder();
    const res = await deposit(grace.auth, '+243901234567', { operator: 'AFRICELL_MONEY' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ operator: 'AFRICELL_MONEY', networkName: 'Afrimoney' });
    expect(partner.ops.get('sp_1')!.body).toMatchObject({
      country: 'CD',
      currency: 'CDF',
      network: 'afrimoney_cd',
    });
  });

  it('RD Congo en dollars (15/12/2026) : pays XC du partenaire, sans conversion, désactivable', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const available = async () =>
      (
        (await request(app).get('/api/me/mobile-money/availability').set(grace.auth)).body as {
          countries: { code: string; currency: string; networks: { code: string }[] }[];
        }
      ).countries;
    await request(app)
      .post('/api/admin/settings/exchange-rates')
      .set(admin)
      .send({ base: 'USD', buy: '2800', sell: '2900' });
    const list = await available();
    // Juste après la RD Congo en francs
    expect(list.map((c) => c.code).slice(0, 2)).toEqual(['CD', 'XC']);
    expect(list[1]).toMatchObject({ currency: 'USD' });
    expect(list[1]!.networks.map((n) => n.code)).toEqual([
      'vodacom_cd_usd',
      'orange_cd_usd',
      'airtel_cd_usd',
    ]);

    const res = await request(app).post('/api/me/mobile-money/deposits').set(grace.auth).send({
      country: 'XC',
      currency: 'USD',
      amount: '10',
      network: 'vodacom_cd_usd',
      phone: '+243812345678',
      idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      country: 'XC',
      currency: 'USD',
      amount: '10',
      fee: '0',
      networkName: 'M-Pesa (Vodacom)',
    });
    // Dollars envoyés tels quels au partenaire, pays XC
    expect(partner.ops.get('sp_1')!.body).toMatchObject({
      amount: '10',
      currency: 'USD',
      country: 'XC',
      network: 'vodacom_cd_usd',
    });
    partner.ops.get('sp_1')!.status = 'SUCCESS';
    await webhook({ event: 'transaction.success', data: { id: 'sp_1' } });
    const usd = await db.wallet.findUniqueOrThrow({
      where: { accountId_currency: { accountId: grace.account.id, currency: 'USD' } },
    });
    expect(usd.balance.toFixed()).toBe('10');
    await ledgerBalanced(admin);

    // Désactivé dans la console : masqué et refusé
    const off = await request(app)
      .patch('/api/admin/settings/partner-countries/XC')
      .set(admin)
      .send({ isActive: false });
    expect(off.status).toBe(204);
    expect((await available()).map((c) => c.code)).not.toContain('XC');
    const closed = await request(app).post('/api/me/mobile-money/deposits').set(grace.auth).send({
      country: 'XC',
      currency: 'USD',
      amount: '10',
      network: 'vodacom_cd_usd',
      phone: '+243812345678',
      idempotencyKey: key(),
    });
    expect(closed.status).toBe(409);
  });

  it('réseaux ouverts chez le partenaire (D47) : réseau fermé refusé, code de paiement exigé', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await request(app)
      .post('/api/admin/settings/partner-currencies/XOF/rate')
      .set(admin)
      .send({ buy: '4.5', sell: '5' })
      .expect(204);
    const rate = (country: string, network: string, payin: object, payout: object) => ({
      country_code: country,
      network_code: network,
      payin: { available: false, otp_required: false, otp_instructions: '', ...payin },
      payout: { available: false, ...payout },
    });
    partner.rates = [
      rate('CD', 'vodacom_cd', { available: true }, { available: true }),
      rate(
        'CI',
        'orange_ci',
        { available: true, otp_required: true, otp_instructions: 'Composez #144*82#, option 2.' },
        {},
      ),
      rate('CI', 'wave_ci', {}, { available: true }),
    ];
    const res = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    const countries = res.body.countries as MobileMoneyAvailabilityDto['countries'];
    // Seuls les pays avec un réseau ouvert : RD Congo et Côte d'Ivoire
    expect(countries.map((c) => c.code)).toEqual(['CD', 'CI']);
    const ci = countries.find((c) => c.code === 'CI')!;
    expect(ci.networks.find((n) => n.code === 'orange_ci')).toEqual({
      code: 'orange_ci',
      name: 'Orange Money',
      deposit: true,
      withdrawal: false,
      otpRequired: true,
      otpInstructions: 'Composez #144*82#, option 2.',
    });
    expect(ci.networks.find((n) => n.code === 'mtn_ci')).toMatchObject({
      deposit: false,
      withdrawal: false,
    });
    expect(countries[0]!.networks.find((n) => n.code === 'airtel_cd')).toMatchObject({
      deposit: false,
    });

    const ciDeposit = { country: 'CI', operator: undefined, currency: 'CDF' };
    const code = async (r: ReturnType<typeof deposit>) =>
      ((await r).body as { error?: { code: string } }).error?.code;
    expect(
      await code(deposit(grace.auth, '+2250701020304', { ...ciDeposit, network: 'mtn_ci' })),
    ).toBe('MOBILE_MONEY_NETWORK_UNAVAILABLE');
    expect(
      await code(deposit(grace.auth, '+2250701020304', { ...ciDeposit, network: 'orange_ci' })),
    ).toBe('MOBILE_MONEY_OTP_REQUIRED');
    expect(await code(deposit(grace.auth, grace.account.phone, { operator: 'AIRTEL_MONEY' }))).toBe(
      'MOBILE_MONEY_NETWORK_UNAVAILABLE',
    );
    // Wave : ouvert au retrait seulement
    expect(
      await code(deposit(grace.auth, '+2250701020304', { ...ciDeposit, network: 'wave_ci' })),
    ).toBe('MOBILE_MONEY_NETWORK_UNAVAILABLE');
    expect(partner.calls.filter((c) => c.method === 'POST')).toHaveLength(0);

    // Code saisi : la demande part, avec le code
    const ok = await deposit(grace.auth, '+2250701020304', {
      ...ciDeposit,
      network: 'orange_ci',
      amount: '1000',
      otp: '4821',
    });
    expect(ok.status).toBe(201);
    expect(partner.ops.get('sp_1')!.body).toMatchObject({ country: 'CI', otp: '4821' });
  });

  it('console : un dépôt manuel ne peut pas prendre le canal carte ou crypto', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const res = await request(app).post('/api/admin/transactions/deposits').set(admin).send({
      accountId: grace.account.id,
      currency: 'USD',
      amount: '10',
      channel: 'CARD',
      externalRef: 'REF-123',
      idempotencyKey: key(),
    });
    expect(res.status).toBe(400);
  });
});
