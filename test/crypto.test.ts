import { createHmac, randomUUID } from 'node:crypto';
import type {
  CryptoAvailabilityDto,
  CryptoChartDto,
  CryptoPricesDto,
  CryptoOffersSettingsDto,
  CryptoQuoteDto,
  LedgerCheckDto,
  MobileMoneyOperationDto,
  SpaceLoginResponse,
} from '../src/domain';
import request from 'supertest';
import { resetEnvCache } from '../src/config/env';
import { hashPassword } from '../src/lib/crypto';
import { setFondekaFetch } from '../src/lib/fondeka';
import { clearMarketRateCache } from '../src/lib/market-rates';
import { disconnectPrisma } from '../src/lib/prisma';
import { sweep } from '../src/modules/mobile-money/mobile-money.service';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

const WEBHOOK_SECRET = 'fdk_whsec_test_0123456789';
const SAVED = { ...process.env };
const TRON = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const BSC = '0x52908400098527886E0F7030069857D2E4169EE7';

/** Faux Fondeka : paiements par référence, appels enregistrés, refus ou panne à la demande. */
interface FakePayment {
  kind: 'collection' | 'payout';
  status: string;
  body: Record<string, unknown>;
  key: string;
  amount?: number;
  failureCode?: string;
}
const fdk = {
  payments: new Map<string, FakePayment>(),
  calls: [] as { method: string; path: string; headers: Record<string, string> }[],
  fee: 0.5,
  next: null as { status: number; body: unknown } | null,
  down: false,
};

function json(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function view(reference: string) {
  const p = fdk.payments.get(reference)!;
  const amount = p.amount ?? Number(p.body['amount']);
  return {
    fondekaReference: reference,
    status: p.status,
    environment: 'SANDBOX',
    amount,
    fee: fdk.fee,
    grossAmount: amount + fdk.fee,
    currency: (p.body['currency'] as string | undefined) ?? 'USD',
    orderReference: p.body['orderReference'],
    failureCode: p.failureCode ?? null,
    failureMessage: p.failureCode ? 'Refus simulé' : null,
    cryptoDetails:
      p.kind === 'collection'
        ? {
            address: 'TFakeInvoiceAddress000000000000001',
            amountInCrypto: '10.512345',
            cryptoCurrency: p.body['paymentMethodName'],
            network: p.body['networkName'],
            expiresAt: '2030-01-01T00:30:00.000Z',
            invoiceUrl: `https://pay.fondeka.test/${reference}`,
          }
        : null,
  };
}

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const path = url.replace(/^https?:\/\/[^/]+\/business-api\/v1\/businesses\/46491/, '');
  const headers = init.headers as Record<string, string>;
  fdk.calls.push({ method: init.method ?? 'GET', path, headers });
  if (fdk.down) return Promise.reject(new Error('ECONNREFUSED'));
  if (fdk.next) {
    const n = fdk.next;
    fdk.next = null;
    return json(n.status, n.body);
  }
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  if (path.endsWith('/quote')) {
    const amount = Number(body['amount']);
    return json(200, { amount, fee: fdk.fee, grossAmount: amount + fdk.fee });
  }
  if (init.method === 'POST') {
    const key = headers['Idempotency-Key']!;
    const existing = [...fdk.payments.entries()].find(([, p]) => p.key === key);
    if (existing) return json(200, view(existing[0]));
    const reference = `FDK-${fdk.payments.size + 1}`;
    const kind = path === '/collections' ? 'collection' : 'payout';
    fdk.payments.set(reference, {
      kind,
      status: kind === 'collection' ? 'ACCEPTED' : 'PROCESSING',
      body,
      key,
    });
    return json(201, view(reference));
  }
  const reference = decodeURIComponent(/\/transactions\/(.+)$/.exec(path)?.[1] ?? '');
  if (!fdk.payments.has(reference)) {
    return json(404, { errorCode: 'NOT_FOUND', message: 'Inconnu', statusCode: 404 });
  }
  return json(200, view(reference));
}

function configure(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    FONDEKA_API_URL: 'https://api.fondeka.test',
    FONDEKA_BUSINESS_ID: '46491',
    FONDEKA_API_KEY: 'fdk_biz_sandbox_kinpay_0123456789',
    FONDEKA_WEBHOOK_SECRET: WEBHOOK_SECRET,
    FONDEKA_TEST_MAX_AMOUNT_USD: '',
    FONDEKA_ALLOW_LIVE_UNCAPPED: '',
    SASPAY_SECRET_KEY: '',
    ...extra,
  });
  resetEnvCache();
}

beforeEach(async () => {
  await resetDb();
  fdk.payments.clear();
  fdk.calls.length = 0;
  fdk.fee = 0.5;
  fdk.next = null;
  fdk.down = false;
  setFondekaFetch(fakeFetch);
  configure();
  // Paires des scénarios : USDT sur Tron et Ethereum, à la réception comme à l'envoi
  await openPairs(['USDT:TRC20', 'USDT:ERC20'], ['USDT:TRC20', 'USDT:ERC20']);
});

async function openPairs(deposit: string[] | null, withdrawal: string[] | null) {
  for (const [key, list] of [
    ['crypto.offers', deposit],
    ['crypto.offers.withdrawal', withdrawal],
  ] as const) {
    if (list === null) await db.siteSetting.deleteMany({ where: { key } });
    else
      await db.siteSetting.upsert({
        where: { key },
        create: { key, value: list.join(',') },
        update: { value: list.join(',') },
      });
  }
}
afterAll(async () => {
  setFondekaFetch(null);
  process.env = SAVED;
  resetEnvCache();
  await disconnectPrisma();
});

const PIN = '481516';
let phoneSeq = 0;
const key = () => randomUUID();
type Auth = Record<string, string>;

async function holder() {
  phoneSeq += 1;
  const account = await db.account.create({
    data: {
      type: 'CLIENT',
      firstName: 'Grâce',
      lastName: 'Crypto',
      phone: `+24398${String(4000000 + phoneSeq).slice(-7)}`,
      kycLevel: 1,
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

async function creditUsd(admin: Auth, accountId: string, amount: string) {
  const res = await request(app).post('/api/admin/transactions/adjustments').set(admin).send({
    accountId,
    currency: 'USD',
    direction: 'CREDIT',
    amount,
    reason: 'Solde de départ',
    idempotencyKey: key(),
  });
  expect(res.status).toBe(201);
}

async function usd(where: { accountId: string } | { internalKind: 'FEES' | 'PAYMENT_PARTNER' }) {
  const w = await db.wallet.findFirst({ where: { ...where, currency: 'USD' } });
  return w ? w.balance.toFixed() : '0';
}

async function setFee(operation: 'CRYPTO_DEPOSIT' | 'CRYPTO_WITHDRAWAL', value: string) {
  await db.fee.create({
    data: {
      operation,
      currency: 'USD',
      payer: 'CLIENT',
      updatedAt: new Date(Date.now() + 60_000),
      tiers: { create: [{ from: '0', type: 'PERCENT', value }] },
    },
  });
}

function webhook(type: string, data: unknown, opts: { secret?: string; timestamp?: number } = {}) {
  const id = `evt_${randomUUID()}`;
  const raw = JSON.stringify({
    id,
    type,
    createdAt: new Date().toISOString(),
    environment: 'SANDBOX',
    data,
  });
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET)
    .update(`${ts}.${raw}`)
    .digest('hex');
  return request(app)
    .post('/api/webhooks/fondeka')
    .set('Content-Type', 'application/json')
    .set('X-Fondeka-Event-Id', id)
    .set('X-Fondeka-Timestamp', ts)
    .set('X-Fondeka-Signature', `v1=${signature}`)
    .send(raw);
}

function deposit(auth: Auth, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/me/crypto/deposits')
    .set(auth)
    .send({ asset: 'USDT', network: 'TRC20', amount: '10', idempotencyKey: key(), ...body });
}

function send(auth: Auth, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/me/crypto/withdrawals')
    .set(auth)
    .send({
      asset: 'USDT',
      network: 'TRC20',
      address: TRON,
      amount: '10',
      pin: PIN,
      idempotencyKey: key(),
      ...body,
    });
}

async function ledgerBalanced(admin: Auth) {
  const res = await request(app).get('/api/admin/transactions/ledger-check').set(admin);
  expect((res.body as LedgerCheckDto).ok).toBe(true);
}

describe('Crypto money par Fondeka (D50)', () => {
  it('disponibilité : par défaut USDT TRC20 et ERC20 à la réception, envoi fermé ; fermée sans clé', async () => {
    const grace = await holder();
    await openPairs(null, null);
    const res = await request(app).get('/api/me/crypto/availability').set(grace.auth);
    const dto = res.body as CryptoAvailabilityDto;
    expect(dto).toMatchObject({ enabled: true, currency: 'USD', sandbox: true });
    expect(dto.offers.map((o) => [o.code, o.deposit, o.withdrawal])).toEqual([
      ['USDT:TRC20', true, false],
      ['USDT:ERC20', true, false],
    ]);
    // Sans cours du dollar : pas de minimum en francs (contrôle par le partenaire)
    expect(dto.depositCurrencies).toEqual([
      { currency: 'USD', min: '10' },
      { currency: 'CDF', min: null },
    ]);
    // Envoi fermé : message propre à l'envoi
    const closedSend = await send(grace.auth);
    expect(closedSend.body.error.code).toBe('CRYPTO_WITHDRAWAL_UNAVAILABLE');
    expect(closedSend.body.error.message).toBe(
      'L’envoi de cette crypto n’est pas encore ouvert. Réessayez plus tard.',
    );

    // Paires retirées du catalogue (BEP20, BTC : 15/12/2026) encore enregistrées : ignorées
    await openPairs(['USDT:BEP20', 'USDC:ERC20', 'BTC:BTC'], []);
    const trimmed = (await request(app).get('/api/me/crypto/availability').set(grace.auth))
      .body as CryptoAvailabilityDto;
    expect(trimmed.offers.map((o) => o.code)).toEqual(['USDC:ERC20']);
    const quoteBep = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'DEPOSIT', asset: 'USDT', network: 'BEP20', amount: '10' })
      .set(grace.auth);
    expect(quoteBep.body.error.code).toBe('CRYPTO_OFFER_UNAVAILABLE');

    // Envoi ouvert sur une paire fermée à la réception : proposée, mais pas pour « Recevoir »
    await openPairs(['USDT:TRC20'], ['USDT:ERC20']);
    const both = (await request(app).get('/api/me/crypto/availability').set(grace.auth))
      .body as CryptoAvailabilityDto;
    expect(both.offers.map((o) => [o.code, o.deposit, o.withdrawal])).toEqual([
      ['USDT:TRC20', true, false],
      ['USDT:ERC20', false, true],
    ]);
    expect((await deposit(grace.auth, { network: 'ERC20' })).body.error.code).toBe(
      'CRYPTO_OFFER_UNAVAILABLE',
    );

    // « Ajouter de l'argent » propose la crypto (page à part)
    const mm = await request(app).get('/api/me/mobile-money/availability').set(grace.auth);
    expect(mm.body.hosted.methods).toEqual(['CRYPTO']);

    configure({ FONDEKA_API_KEY: '' });
    const off = await request(app).get('/api/me/crypto/availability').set(grace.auth);
    expect(off.body).toMatchObject({ enabled: false, offers: [] });
    expect((await deposit(grace.auth)).status).toBe(503);
  });

  it('clé LIVE hors production : désactivée sans plafond, plafonnée sinon', async () => {
    const grace = await holder();
    configure({ FONDEKA_API_KEY: 'fdk_biz_live_kinpay_0123456789' });
    expect(
      (await request(app).get('/api/me/crypto/availability').set(grace.auth)).body,
    ).toMatchObject({ enabled: false });
    configure({
      FONDEKA_API_KEY: 'fdk_biz_live_kinpay_0123456789',
      FONDEKA_TEST_MAX_AMOUNT_USD: '15',
    });
    const on = await request(app).get('/api/me/crypto/availability').set(grace.auth);
    expect(on.body).toMatchObject({ enabled: true, testMaxAmount: '15', sandbox: false });
    const res = await deposit(grace.auth, { amount: '16' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('MOBILE_MONEY_TEST_RESTRICTED');
    // Minimum Fondeka d'une facture crypto : 10 $
    // Sans plafond, sur choix explicite du porteur : ouverte, sans limite de recette
    configure({
      FONDEKA_API_KEY: 'fdk_biz_live_kinpay_0123456789',
      FONDEKA_ALLOW_LIVE_UNCAPPED: 'true',
    });
    const uncapped = await request(app).get('/api/me/crypto/availability').set(grace.auth);
    expect(uncapped.body).toMatchObject({ enabled: true, testMaxAmount: null, sandbox: false });
    const low = await deposit(grace.auth, { amount: '9.99' });
    expect(low.status).toBe(400);
    expect(low.body.error.code).toBe('CRYPTO_AMOUNT_TOO_LOW');
    const lowQuote = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'DEPOSIT', asset: 'USDT', network: 'TRC20', amount: '5' })
      .set(grace.auth);
    expect(lowQuote.body.error.code).toBe('CRYPTO_AMOUNT_TOO_LOW');
  });

  it('devis : frais Fondeka en plus, frais KinPay retenus sur le crédit', async () => {
    const grace = await holder();
    await setFee('CRYPTO_DEPOSIT', '2');
    const dep = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'DEPOSIT', asset: 'USDT', network: 'TRC20', amount: '10' })
      .set(grace.auth);
    expect(dep.body as CryptoQuoteDto).toEqual({
      currency: 'USD',
      amount: '10',
      providerFee: '0.5',
      fee: '0.2',
      accountAmount: '9.8',
      payAmount: '10.5',
    });
    const out = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'WITHDRAWAL', asset: 'USDT', network: 'ERC20', amount: '10' })
      .set(grace.auth);
    expect(out.body).toMatchObject({
      providerFee: '0.5',
      fee: '0',
      accountAmount: '10.5',
      payAmount: '10',
    });
    const closed = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'DEPOSIT', asset: 'BTC', network: 'BTC', amount: '10' })
      .set(grace.auth);
    expect(closed.body.error.code).toBe('CRYPTO_OFFER_UNAVAILABLE');

    // Moyen refusé par Fondeka (envois pas encore ouverts chez lui, test du 14/12/2026)
    const refused = {
      status: 400,
      body: {
        errorCode: 'PAYMENT_METHOD_UNAVAILABLE',
        message: 'Payment method unavailable',
        statusCode: 400,
      },
    };
    fdk.next = refused;
    const payout = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'WITHDRAWAL', asset: 'USDT', network: 'TRC20', amount: '1' })
      .set(grace.auth);
    expect(payout.status).toBe(400);
    expect(payout.body.error.code).toBe('CRYPTO_WITHDRAWAL_UNAVAILABLE');
    fdk.next = refused;
    const invoice = await request(app)
      .get('/api/me/crypto/quote')
      .query({ direction: 'DEPOSIT', asset: 'USDT', network: 'TRC20', amount: '10' })
      .set(grace.auth);
    expect(invoice.body.error.code).toBe('CRYPTO_OFFER_UNAVAILABLE');
  });

  it('ajout : facture créée, crédit du dollar à la confirmation, une seule fois', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await setFee('CRYPTO_DEPOSIT', '2');
    const res = await deposit(grace.auth);
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({
      status: 'PENDING',
      method: 'CRYPTO',
      currency: 'USD',
      amount: '10',
      fee: '0.2',
    });
    expect(op.crypto).toEqual({
      asset: 'USDT',
      assetName: expect.any(String),
      network: 'TRC20',
      networkName: expect.any(String),
      address: 'TFakeInvoiceAddress000000000000001',
      amount: '10.512345',
      expiresAt: '2030-01-01T00:30:00.000Z',
      invoiceUrl: 'https://pay.fondeka.test/FDK-1',
    });
    const sent = fdk.payments.get('FDK-1')!;
    expect(sent.kind).toBe('collection');
    expect(sent.key).toBe(`${op.id}:collection`);
    expect(sent.body).toMatchObject({
      amount: 10,
      currency: 'USD',
      paymentMethodName: 'USDT',
      networkName: 'TRC20',
      orderReference: op.id,
      feeApplicationMode: 'EXCLUSIVE',
    });
    expect(fdk.calls.find((c) => c.path === '/collections')!.headers['X-API-Key']).toBe(
      'fdk_biz_sandbox_kinpay_0123456789',
    );
    expect(await usd({ accountId: grace.account.id })).toBe('0');
    expect(await auditCount({ action: 'CRYPTO_DEPOSIT_REQUESTED' })).toBe(1);

    fdk.payments.get('FDK-1')!.status = 'COMPLETED';
    expect((await webhook('business_api.collection.completed', view('FDK-1'))).status).toBe(200);
    expect((await webhook('business_api.collection.completed', view('FDK-1'))).status).toBe(200);
    expect(await usd({ accountId: grace.account.id })).toBe('9.8');
    expect(await usd({ internalKind: 'FEES' })).toBe('0.2');
    expect(await usd({ internalKind: 'PAYMENT_PARTNER' })).toBe('-10');
    const after = await request(app)
      .get(`/api/me/mobile-money/operations/${op.id}`)
      .set(grace.auth);
    expect(after.body).toMatchObject({ status: 'SUCCESS' });
    expect((after.body as MobileMoneyOperationDto).crypto?.invoiceUrl).toBeNull();
    await ledgerBalanced(admin);
  });

  it('ajout en francs : facture en CDF, minimum converti, portefeuille CDF crédité', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await db.exchangeRate.create({
      data: { base: 'USD', quote: 'CDF', buy: '2800', sell: '2900', source: 'MANUAL' },
    });
    const avail = (await request(app).get('/api/me/crypto/availability').set(grace.auth))
      .body as CryptoAvailabilityDto;
    expect(avail.depositCurrencies).toEqual([
      { currency: 'USD', min: '10' },
      { currency: 'CDF', min: '29000' },
    ]);
    const low = await deposit(grace.auth, { currency: 'CDF', amount: '28000' });
    expect(low.body.error.code).toBe('CRYPTO_AMOUNT_TOO_LOW');
    const quote = await request(app)
      .get('/api/me/crypto/quote')
      .query({
        direction: 'DEPOSIT',
        asset: 'USDT',
        network: 'TRC20',
        amount: '30000',
        currency: 'cdf',
      })
      .set(grace.auth);
    expect(quote.body).toMatchObject({ currency: 'CDF', amount: '30000', fee: '0' });

    const res = await deposit(grace.auth, { currency: 'CDF', amount: '30000' });
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({ currency: 'CDF', amount: '30000' });
    expect(fdk.payments.get('FDK-1')!.body).toMatchObject({ amount: 30000, currency: 'CDF' });

    fdk.payments.get('FDK-1')!.status = 'COMPLETED';
    expect((await webhook('business_api.collection.completed', view('FDK-1'))).status).toBe(200);
    const cdf = await db.wallet.findFirst({
      where: { accountId: grace.account.id, currency: 'CDF' },
    });
    expect(cdf!.balance.toFixed()).toBe('30000');
    expect(await usd({ accountId: grace.account.id })).toBe('0');
    await ledgerBalanced(admin);

    // L'envoi reste en dollars ; une devise hors liste est refusée
    expect((await deposit(grace.auth, { currency: 'EUR' })).status).toBe(400);
  });

  it('ajout : paiement partiel crédité du montant reçu, frais recalculés', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await setFee('CRYPTO_DEPOSIT', '2');
    await deposit(grace.auth);
    Object.assign(fdk.payments.get('FDK-1')!, { status: 'COMPLETED', amount: 5 });
    await webhook('business_api.collection.completed', view('FDK-1'));
    expect(await usd({ accountId: grace.account.id })).toBe('4.9');
    expect(await usd({ internalKind: 'FEES' })).toBe('0.1');
    await ledgerBalanced(admin);
  });

  it('ajout : facture expirée → échec sans écriture ; vérification périodique', async () => {
    const grace = await holder();
    const res = await deposit(grace.auth);
    Object.assign(fdk.payments.get('FDK-1')!, {
      status: 'FAILED',
      failureCode: 'CRYPTO_INVOICE_EXPIRED',
    });
    await db.mobileMoneyOperation.updateMany({
      data: { lastCheckedAt: new Date(Date.now() - 120_000) },
    });
    await sweep();
    const op = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (res.body as MobileMoneyOperationDto).id },
    });
    expect(op.status).toBe('FAILED');
    expect(op.failureReason).toMatch(/expirée/);
    expect(await usd({ accountId: grace.account.id })).toBe('0');
  });

  it('notification non signée, périmée ou d’un autre secret : sans effet', async () => {
    const grace = await holder();
    await deposit(grace.auth);
    fdk.payments.get('FDK-1')!.status = 'COMPLETED';
    const calls = fdk.calls.length;
    expect(
      (await webhook('business_api.collection.completed', view('FDK-1'), { secret: 'autre' }))
        .status,
    ).toBe(200);
    expect(
      (
        await webhook('business_api.collection.completed', view('FDK-1'), {
          timestamp: Math.floor(Date.now() / 1000) - 3600,
        })
      ).status,
    ).toBe(200);
    expect(fdk.calls.length).toBe(calls);
    expect(await usd({ accountId: grace.account.id })).toBe('0');
  });

  it('envoi : réservation immédiate (montant + frais), PIN exigé, adresse vérifiée', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await creditUsd(admin, grace.account.id, '50');
    await setFee('CRYPTO_WITHDRAWAL', '1');

    const badAddress = await send(grace.auth, { network: 'ERC20', address: TRON });
    expect(badAddress.status).toBe(400);
    expect((await send(grace.auth, { pin: '000000' })).body.error.code).toBe(
      'TRANSFER_PIN_INVALID',
    );
    expect(fdk.payments.size).toBe(0);

    const res = await send(grace.auth, { network: 'ERC20', address: BSC });
    expect(res.status).toBe(201);
    const op = res.body as MobileMoneyOperationDto;
    expect(op).toMatchObject({
      status: 'PENDING',
      amount: '10',
      fee: '0.6',
      accountAmount: '10.6',
    });
    expect(op.crypto).toMatchObject({ asset: 'USDT', network: 'ERC20', address: BSC });
    expect(fdk.payments.get('FDK-1')!.body).toMatchObject({
      amount: 10,
      accountRef: BSC,
      networkName: 'ERC20',
      maxGrossAmount: 10.5,
      orderReference: op.id,
    });
    expect(await usd({ accountId: grace.account.id })).toBe('39.4');
    expect(await usd({ internalKind: 'PAYMENT_PARTNER' })).toBe('10.5');
    expect(await usd({ internalKind: 'FEES' })).toBe('0.1');

    fdk.payments.get('FDK-1')!.status = 'COMPLETED';
    await webhook('business_api.payout.completed', view('FDK-1'));
    expect((await db.mobileMoneyOperation.findUniqueOrThrow({ where: { id: op.id } })).status).toBe(
      'SUCCESS',
    );
    expect(await usd({ accountId: grace.account.id })).toBe('39.4');
    expect(await auditCount({ action: 'CRYPTO_WITHDRAWAL_REQUESTED' })).toBe(1);
    await ledgerBalanced(admin);
  });

  it('envoi : échec chez Fondeka → client remboursé ; refus immédiat → remboursé aussi', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await creditUsd(admin, grace.account.id, '50');

    const res = await send(grace.auth);
    Object.assign(fdk.payments.get('FDK-1')!, {
      status: 'FAILED',
      failureCode: 'CRYPTO_TRANSFER_REJECTED',
    });
    await webhook('business_api.payout.failed', view('FDK-1'));
    const op = await db.mobileMoneyOperation.findUniqueOrThrow({
      where: { id: (res.body as MobileMoneyOperationDto).id },
    });
    expect(op.status).toBe('FAILED');
    expect(await usd({ accountId: grace.account.id })).toBe('50');

    // Refus à l'envoi (après le devis) : échec, argent rendu
    let quoted = false;
    setFondekaFetch((url, init) => {
      if (url.endsWith('/payouts/quote')) quoted = true;
      else if (quoted && url.endsWith('/payouts')) {
        return json(422, { errorCode: 'INSUFFICIENT_FUNDS', message: 'Solde', statusCode: 422 });
      }
      return fakeFetch(url, init);
    });
    const refused = await send(grace.auth);
    expect(refused.status).toBe(201);
    expect(refused.body).toMatchObject({ status: 'FAILED' });
    expect(await usd({ accountId: grace.account.id })).toBe('50');
    await ledgerBalanced(admin);
  });

  it('envoi : Fondeka injoignable → en attente, renvoyé sans doublon par la vérification', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    await creditUsd(admin, grace.account.id, '50');
    let quoted = false;
    setFondekaFetch((url, init) => {
      if (url.endsWith('/payouts/quote')) quoted = true;
      else if (quoted && url.endsWith('/payouts')) return Promise.reject(new Error('ECONNRESET'));
      return fakeFetch(url, init);
    });
    const res = await send(grace.auth);
    expect(res.body).toMatchObject({ status: 'PENDING' });
    expect(fdk.payments.size).toBe(0);
    setFondekaFetch(fakeFetch);
    await db.mobileMoneyOperation.updateMany({
      data: { lastCheckedAt: new Date(Date.now() - 120_000) },
    });
    await sweep();
    expect(fdk.payments.size).toBe(1);
    expect(fdk.payments.get('FDK-1')!.key).toBe(
      `${(res.body as MobileMoneyOperationDto).id}:payout`,
    );
  });

  it('console : paires proposées, catalogue, journal', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const before = await request(app).get('/api/admin/settings/crypto-offers').set(admin);
    expect((before.body as CryptoOffersSettingsDto).offers).toEqual(['USDT:TRC20', 'USDT:ERC20']);
    expect((before.body as CryptoOffersSettingsDto).catalogue.length).toBeGreaterThan(2);

    const res = await request(app)
      .put('/api/admin/settings/crypto-offers')
      .set(admin)
      .send({ offers: ['USDT:ERC20'] });
    expect(res.status).toBe(200);
    // Sans withdrawalOffers : l'envoi garde ses paires
    expect(res.body as CryptoOffersSettingsDto).toMatchObject({
      offers: ['USDT:ERC20'],
      withdrawalOffers: ['USDT:TRC20', 'USDT:ERC20'],
    });
    expect(await auditCount({ action: 'CRYPTO_OFFERS_UPDATED' })).toBe(1);
    expect((await deposit(grace.auth)).body.error.code).toBe('CRYPTO_OFFER_UNAVAILABLE');

    // Envoi fermé partout : plus d'envoi, la réception continue
    const closed = await request(app)
      .put('/api/admin/settings/crypto-offers')
      .set(admin)
      .send({ offers: ['USDT:ERC20'], withdrawalOffers: [] });
    const dto = closed.body as CryptoOffersSettingsDto;
    expect(dto.withdrawalOffers).toEqual([]);
    expect(dto.catalogue.find((o) => o.code === 'USDT:ERC20')).toMatchObject({
      deposit: true,
      withdrawal: false,
    });
    expect((await send(grace.auth, { network: 'ERC20', address: BSC })).body.error.code).toBe(
      'CRYPTO_WITHDRAWAL_UNAVAILABLE',
    );
    const log = await db.auditLog.findFirst({
      where: { action: 'CRYPTO_OFFERS_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log?.detail).toBe('Recevoir : USDT:ERC20 · Envoyer : aucune');

    await request(app)
      .put('/api/admin/settings/crypto-offers')
      .set(admin)
      .send({ offers: [], withdrawalOffers: [] });
    expect(
      (await request(app).get('/api/me/crypto/availability').set(grace.auth)).body,
    ).toMatchObject({
      enabled: false,
    });
    const bad = await request(app)
      .put('/api/admin/settings/crypto-offers')
      .set(admin)
      .send({ offers: ['DOGE:DOGE'] });
    expect(bad.status).toBe(400);
  });

  it('console : logo d’une crypto, commun à ses réseaux, servi publiquement, retiré', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder();
    const PNG = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 1),
    ]);
    const up = await request(app)
      .put('/api/admin/settings/crypto-offers/logos/usdt')
      .set(admin)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(200);
    const settings = up.body as CryptoOffersSettingsDto;
    const usdt = settings.catalogue.filter((o) => o.asset === 'USDT');
    expect(usdt).toHaveLength(2);
    const url = usdt[0]!.logoUrl!;
    expect(url).toMatch(/^\/api\/public\/crypto\/USDT\/logo\?v=[0-9a-f]{12}$/);
    expect(usdt.every((o) => o.logoUrl === url)).toBe(true);
    expect(settings.catalogue.find((o) => o.asset === 'USDC')!.logoUrl).toBeNull();
    expect(await auditCount({ action: 'CRYPTO_LOGO_UPDATED' })).toBe(1);

    // Espace client et lecture publique, sans jeton
    const avail = await request(app).get('/api/me/crypto/availability').set(grace.auth);
    expect((avail.body as CryptoAvailabilityDto).offers.map((o) => o.logoUrl)).toEqual([url, url]);
    const logo = await request(app).get(url);
    expect(logo.status).toBe(200);
    expect(logo.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(logo.body as Buffer, PNG)).toBe(0);

    // Refus : format, crypto inconnue, sans droit d'édition
    const bad = await request(app)
      .put('/api/admin/settings/crypto-offers/logos/USDT')
      .set(admin)
      .set('Content-Type', 'image/png')
      .send(Buffer.from('pas une image'));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('CURRENCY_LOGO_INVALID');
    const unknown = await request(app)
      .put('/api/admin/settings/crypto-offers/logos/DOGE')
      .set(admin)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(unknown.status).toBe(404);
    expect((await request(app).get('/api/public/crypto/BTC/logo')).status).toBe(404);

    // Retrait : retour à la pastille, fichier plus servi
    const removed = await request(app)
      .delete('/api/admin/settings/crypto-offers/logos/USDT')
      .set(admin);
    expect(removed.status).toBe(200);
    expect(
      (removed.body as CryptoOffersSettingsDto).catalogue.every((o) => o.logoUrl === null),
    ).toBe(true);
    expect((await request(app).get(url)).status).toBe(404);
    expect(await auditCount({ action: 'CRYPTO_LOGO_UPDATED' })).toBe(2);
  });

  it('prix et courbe (CoinGecko) : cryptos proposées seulement, en cache', async () => {
    clearMarketRateCache();
    const grace = await holder();
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const body = url.includes('/search?query=USDT')
        ? { coins: [{ id: 'tether', name: 'Tether', symbol: 'usdt', market_cap_rank: 3 }] }
        : url.includes('/simple/price')
          ? { tether: { usd: 1.0004, usd_24h_change: -0.0123, last_updated_at: 1765706400 } }
          : url.includes('/market_chart')
            ? {
                prices: Array.from({ length: 300 }, (_, i) => [
                  1765600000000 + i * 300000,
                  1 + i / 1e5,
                ]),
              }
            : {};
      return new Response(JSON.stringify(body), { status: 200 });
    });
    try {
      const res = await request(app).get('/api/me/crypto/prices').set(grace.auth);
      expect(res.status).toBe(200);
      expect(res.body as CryptoPricesDto).toEqual({
        currency: 'USD',
        provider: 'CoinGecko',
        providerUrl: 'https://www.coingecko.com',
        prices: [
          { asset: 'USDT', price: '1.0004', change24h: '-0.01', updatedAt: expect.any(String) },
        ],
      });

      const chart = await request(app)
        .get('/api/me/crypto/chart?asset=usdt&range=1W')
        .set(grace.auth);
      expect(chart.status).toBe(200);
      const dto = chart.body as CryptoChartDto;
      expect(dto).toMatchObject({ asset: 'USDT', range: '1W', currency: 'USD' });
      expect(dto.points).toHaveLength(120);
      expect(dto.points.at(-1)).toEqual({ t: 1765600000000 + 299 * 300000, price: 1.00299 });
      expect(String(fetchMock.mock.calls.at(-1)![0])).toBe(
        'https://api.coingecko.com/api/v3/coins/tether/market_chart?vs_currency=usd&days=7',
      );

      // En cache : pas de nouvel appel
      const calls = fetchMock.mock.calls.length;
      await request(app).get('/api/me/crypto/prices').set(grace.auth);
      await request(app).get('/api/me/crypto/chart?asset=USDT&range=1W').set(grace.auth);
      expect(fetchMock.mock.calls.length).toBe(calls);

      // Crypto non proposée, période inconnue
      const btc = await request(app).get('/api/me/crypto/chart?asset=BTC').set(grace.auth);
      expect(btc.status).toBe(400);
      expect(btc.body.error.code).toBe('CRYPTO_OFFER_UNAVAILABLE');
      const bad = await request(app)
        .get('/api/me/crypto/chart?asset=USDT&range=5Y')
        .set(grace.auth);
      expect(bad.status).toBe(400);
      expect((await request(app).get('/api/me/crypto/prices')).status).toBe(401);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
