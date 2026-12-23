import { randomUUID } from 'node:crypto';
import type {
  AdminVirtualCardDto,
  CardQuoteDto,
  CardRevealDto,
  CardSettingsDto,
  SpaceCardsDto,
  SpaceLoginResponse,
  VirtualCardDto,
  VirtualCardOperationDto,
} from '../src/domain';
import request from 'supertest';
import { resetEnvCache } from '../src/config/env';
import { encrypt, hashPassword } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { saveFile } from '../src/lib/storage';
import { setZiiroFetch } from '../src/lib/ziiropay';
import { sweepCards } from '../src/modules/cards/cards.service';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

const SAVED = { ...process.env };
const SECRET = 'zp_test_secret_0123456789';
const NUMBER = '4865533300003351';
const CVV = '147';

/** Faux ZiiroPay : titulaires, cartes, appels enregistrés, panne ou refus à la demande. */
interface FakeCard {
  customerId: string;
  balance: number;
  status: string;
}
const zp = {
  kyc: new Map<string, { status: string; customerId: string }>(),
  cards: new Map<string, FakeCard>(),
  calls: [] as { method: string; path: string; query: URLSearchParams; body: URLSearchParams }[],
  /** État rendu au dépôt de la vérification d'identité. */
  kycOnSubmit: 'approved',
  /** Lien de fin de vérification renvoyé au dépôt (texte, objet, relatif…). */
  completionLink: 'https://verify.ziiro.test/kyc/abc' as unknown,
  next: null as { status: number; body: unknown } | null,
  /** Panne : appel refusé avant traitement. */
  down: false,
  /** Délai dépassé : la création est faite chez ZiiroPay mais la réponse se perd. */
  timeoutAfterCreate: false,
};

function json(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );
}

function detail(cardId: string) {
  const c = zp.cards.get(cardId)!;
  return {
    success: true,
    message: 'Card details retrieved successfully.',
    response: {
      card_detail: {
        id: 61300,
        card_holder_name: 'Grace Mbuyi',
        card_id: cardId,
        card_type: 'virtual',
        card_brand: 'visa',
        card_status: c.status,
        card_number: NUMBER,
        last4: '3351',
        cvv: CVV,
        expiry: '04/2029',
        customer_id: c.customerId,
        balance: c.balance.toFixed(2),
      },
    },
  };
}

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  const path = u.pathname.replace(/^\/api\//, '');
  const body = new URLSearchParams(init.body ? String(init.body) : '');
  zp.calls.push({ method: init.method ?? 'GET', path, query: u.searchParams, body });
  if (zp.down) return Promise.reject(new Error('ECONNREFUSED'));
  if (zp.next) {
    const n = zp.next;
    zp.next = null;
    return json(n.status, n.body);
  }
  const p = (k: string) => body.get(k) ?? u.searchParams.get(k) ?? '';
  if (u.searchParams.get('public_key') !== SECRET) return json(401, { message: 'Unauthorized' });
  switch (path) {
    case 'bitvcard/cardkyc': {
      const customerId = `cus_${zp.kyc.size + 1}`;
      zp.kyc.set(p('email'), { status: zp.kycOnSubmit, customerId });
      return json(200, {
        success: true,
        message: 'KYC submitted',
        data: {
          status: zp.kycOnSubmit,
          customer_id: customerId,
          completion_link: zp.completionLink,
          mode: 'sandbox',
        },
      });
    }
    case 'bitvcard/cardkycstatus': {
      const k = zp.kyc.get(p('email'));
      if (!k) return json(404, { success: false, message: 'Customer not found' });
      return json(200, {
        success: true,
        data: { email: p('email'), status: k.status, customer_id: k.customerId },
      });
    }
    case 'bitvcard/create-nfc-card': {
      const customer = [...zp.kyc.values()].find((k) => k.customerId === p('customer_id'));
      if (customer?.status !== 'approved')
        return json(422, { success: false, message: 'KYC not approved' });
      const cardId = randomUUID();
      zp.cards.set(cardId, {
        customerId: customer.customerId,
        balance: Number(p('amount')),
        status: 'active',
      });
      if (zp.timeoutAfterCreate) return json(504, { message: 'Gateway Timeout' });
      return json(200, {
        success: true,
        message: 'Card created',
        response: { card_id: cardId, reference: 'CARD_CREATE_1' },
      });
    }
    case 'bitvcard/fetch-nfccard-detail':
      if (!zp.cards.has(p('card_id')))
        return json(404, { success: false, message: 'Card not found' });
      return json(200, detail(p('card_id')));
    case 'bitvcard/fund-withdraw-nfccard': {
      const c = zp.cards.get(p('card_id'))!;
      const amount = Number(p('amount'));
      if (p('type') === 'withdraw') {
        if (amount > c.balance)
          return json(400, { success: false, message: 'Insufficient card balance' });
        c.balance -= amount;
      } else c.balance += amount;
      return json(200, { success: true, message: 'Done', data: { reference: 'MOVE_1' } });
    }
    case 'bitvcard/nfc-cards/status':
      zp.cards.get(p('card_id'))!.status = p('status');
      return json(200, { success: true, message: 'Status updated' });
    case 'bitvcard/cards/terminate': {
      const c = zp.cards.get(p('card_id'))!;
      c.status = 'terminated';
      c.balance = 0;
      return json(200, { success: true, message: 'Card terminated' });
    }
    case 'bitvcard/nfc-card-transactions':
      return json(200, {
        success: true,
        data: [
          {
            id: 't1',
            amount: '2.00',
            type: 'debit',
            description: 'NETFLIX.COM',
            created_at: '2026-12-17T10:00:00Z',
          },
          {
            id: 't2',
            amount: '10.00',
            type: 'credit',
            description: 'Card funding',
            created_at: '2026-12-17T09:00:00Z',
          },
        ],
      });
    case 'wallet/balance/USD':
      return json(200, { balance: '1468.29' });
    default:
      return json(404, { message: 'Not found' });
  }
}

function configure(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    ZIIROPAY_API_URL: 'https://ziiro.test/api',
    ZIIROPAY_SECRET_KEY: SECRET,
    ZIIROPAY_MODE: 'sandbox',
    ZIIROPAY_TEST_MAX_AMOUNT_USD: '',
    ...extra,
  });
  resetEnvCache();
}

async function setting(key: string, value: string) {
  await db.siteSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

beforeEach(async () => {
  await resetDb();
  zp.kyc.clear();
  zp.cards.clear();
  zp.calls.length = 0;
  zp.kycOnSubmit = 'approved';
  zp.completionLink = 'https://verify.ziiro.test/kyc/abc';
  zp.next = null;
  zp.down = false;
  zp.timeoutAfterCreate = false;
  setZiiroFetch(fakeFetch);
  configure();
  await setting('cards.enabled', 'true');
});

afterAll(async () => {
  setZiiroFetch(null);
  process.env = SAVED;
  resetEnvCache();
  await disconnectPrisma();
});

const PIN = '481516';
let seq = 0;
const key = () => randomUUID();
type Auth = Record<string, string>;

const HOLDER = {
  email: 'grace.mbuyi@example.com',
  placeOfBirth: 'Kinshasa',
  occupation: 'Commerçante',
  employmentStatus: 'self_employed',
  accountPurpose: 'online_shopping',
  // Revenu annuel et volume mensuel : plus demandés au client, tranche la plus basse par défaut
  line1: '12 avenue du Commerce, Gombe',
  city: 'Kinshasa',
  state: 'Kinshasa',
  postalCode: '',
};

/** Client vérifié (niveau 2, pièce validée) connecté à son espace. */
async function client(kycLevel = 2, birthDate: Date | null = new Date('1994-05-12')) {
  seq += 1;
  const account = await db.account.create({
    data: {
      type: 'CLIENT',
      firstName: 'Grâce',
      lastName: 'Mbuyi',
      phone: `+24381${String(5000000 + seq).slice(-7)}`,
      birthDate,
      address: '12 avenue du Commerce',
      city: 'Kinshasa',
      kycLevel,
      pinHash: await hashPassword(PIN),
      activatedAt: new Date(),
    },
  });
  const storageKey = `kyc/test-${seq}/front.jpg`;
  await saveFile(storageKey, Buffer.from('fausse-photo-recto'));
  await db.kycSubmission.create({
    data: {
      accountId: account.id,
      profile: 'CLIENT',
      requestedLevel: 2,
      status: 'APPROVED',
      reviewedAt: new Date(),
      idType: 'VOTER_CARD',
      idNumberEncrypted: encrypt('123456784821'),
      idLast4: '4821',
      checklist: {},
      documents: { create: [{ kind: 'ID_FRONT', storageKey, mimeType: 'image/jpeg', size: 18 }] },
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

async function admin() {
  return (await loginAs('Super Admin')).auth;
}

async function credit(auth: Auth, accountId: string, currency: string, amount: string) {
  const res = await request(app).post('/api/admin/transactions/adjustments').set(auth).send({
    accountId,
    currency,
    direction: 'CREDIT',
    amount,
    reason: 'Solde de départ',
    idempotencyKey: key(),
  });
  expect(res.status).toBe(201);
}

async function balance(
  where: { accountId: string } | { internalKind: 'FEES' | 'CARD_ISSUER' },
  currency = 'USD',
) {
  const w = await db.wallet.findFirst({ where: { ...where, currency } });
  return w ? w.balance.toFixed() : '0';
}

async function setFee(
  operation: 'VIRTUAL_CARD_ISSUE' | 'VIRTUAL_CARD_FUNDING',
  value: string,
  currency = 'USD',
) {
  await db.fee.create({
    data: {
      operation,
      currency,
      payer: 'CLIENT',
      updatedAt: new Date(Date.now() + 60_000),
      tiers: { create: [{ from: '0', type: 'FIXED', value }] },
    },
  });
}

function activate(auth: Auth, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/me/cards')
    .set(auth)
    .send({ holder: HOLDER, pin: PIN, idempotencyKey: key(), ...body });
}

function fundCard(auth: Auth, cardId: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post(`/api/me/cards/${cardId}/fund`)
    .set(auth)
    .send({ amount: '10', pin: PIN, idempotencyKey: key(), ...body });
}

async function cards(auth: Auth) {
  const res = await request(app).get('/api/me/cards').set(auth);
  expect(res.status).toBe(200);
  return res.body as SpaceCardsDto;
}

/** Client vérifié, 50 $ sur son compte, carte activée (sans frais) puis chargée de 10 $. */
async function withCard() {
  const c = await client();
  const a = await admin();
  await credit(a, c.account.id, 'USD', '50');
  const res = await activate(c.auth);
  expect(res.status).toBe(201);
  const card = res.body as VirtualCardDto;
  expect(card.status).toBe('ACTIVE');
  const funded = await fundCard(c.auth, card.id);
  expect(funded.status).toBe(201);
  expect((funded.body as VirtualCardOperationDto).status).toBe('SUCCESS');
  return { ...c, admin: a, card };
}

describe('Cartes virtuelles (D51)', () => {
  it('fermées tant que le service n’est pas ouvert ou sans clé ZiiroPay', async () => {
    const c = await client();
    await setting('cards.enabled', 'false');
    expect((await cards(c.auth)).enabled).toBe(false);
    expect((await activate(c.auth)).status).toBe(503);
    await setting('cards.enabled', 'true');
    configure({ ZIIROPAY_SECRET_KEY: '' });
    expect((await cards(c.auth)).canRequest).toBe(false);
    expect((await activate(c.auth)).status).toBe(503);
    // Mode réel hors production sans plafond : fermé aussi
    configure({ ZIIROPAY_MODE: 'live' });
    expect((await activate(c.auth)).status).toBe(503);
  });

  it('exigent le KYC de niveau 2', async () => {
    const c = await client(1);
    const view = await cards(c.auth);
    expect(view).toMatchObject({
      enabled: true,
      canRequest: false,
      kycLevel: 1,
      requiredKycLevel: 2,
    });
    const res = await activate(c.auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VIRTUAL_CARD_KYC_REQUIRED');
  });

  it('activation : identité vérifiée, carte créée vide, seuls les frais d’activation prélevés', async () => {
    const c = await client();
    const a = await admin();
    await credit(a, c.account.id, 'USD', '50');
    await setFee('VIRTUAL_CARD_ISSUE', '3');
    const quote = (
      await request(app).get('/api/me/cards/quote').set(c.auth).query({ kind: 'ISSUE' })
    ).body as CardQuoteDto;
    expect(quote).toMatchObject({
      cardAmount: '0',
      currency: 'USD',
      amount: '0',
      fee: '3',
      accountAmount: '3',
    });
    // Recharge : montant obligatoire
    const noAmount = await request(app)
      .get('/api/me/cards/quote')
      .set(c.auth)
      .query({ kind: 'FUND' });
    expect(noAmount.status).toBe(400);

    const res = await activate(c.auth, { amount: '10' });
    expect(res.status).toBe(201);
    const card = res.body as VirtualCardDto;
    expect(card).toMatchObject({
      status: 'ACTIVE',
      last4: '3351',
      expiry: '04/2029',
      balance: '0.00',
    });
    expect(card.pendingOperation).toBeNull();
    expect(await balance({ accountId: c.account.id })).toBe('47');
    expect(await balance({ internalKind: 'CARD_ISSUER' })).toBe('0');
    expect(await balance({ internalKind: 'FEES' })).toBe('3');
    const t = await db.ledgerTransaction.findFirstOrThrow({ where: { channel: 'VIRTUAL_CARD' } });
    // Frais seuls : retrait du montant des frais (une transaction a toujours un montant positif)
    expect({ amount: t.amount.toFixed(), fee: t.fee.toFixed() }).toEqual({ amount: '3', fee: '0' });
    expect(t.reason).toBe('Activation de la carte virtuelle');

    // Dossier envoyé à ZiiroPay : pièce KinPay, téléphone sans « + », pays RDC, photo dans le corps
    const kyc = zp.calls.find((x) => x.path === 'bitvcard/cardkyc')!;
    expect(kyc.query.get('id_type')).toBe('voters_card');
    expect(kyc.query.get('id_number')).toBe('123456784821');
    expect(kyc.query.get('phone_number')).toBe(c.account.phone.slice(1));
    expect(kyc.query.get('country')).toBe('COD');
    expect(kyc.query.get('date_of_birth')).toBe('1994-05-12');
    expect(kyc.query.get('postal_code')).toBe('00000');
    // Nombres attendus par l'émetteur : borne haute de la tranche la plus basse
    expect(kyc.query.get('annual_salary')).toBe('5000');
    expect(kyc.query.get('expected_monthly_volume')).toBe('500');
    expect(kyc.query.get('mode')).toBe('sandbox');
    expect(kyc.query.has('id_front_image')).toBe(false);
    expect(kyc.body.get('id_front_image')).toBe(
      Buffer.from('fausse-photo-recto').toString('base64'),
    );
    const create = zp.calls.find((x) => x.path === 'bitvcard/create-nfc-card')!;
    expect(create.query.get('name')).toBe('Grace Mbuyi');
    expect(create.query.get('amount')).toBe('0.00');

    // Le client charge ensuite sa carte
    expect((await fundCard(c.auth, card.id)).status).toBe(201);
    expect(await balance({ accountId: c.account.id })).toBe('37');
    expect(await balance({ internalKind: 'CARD_ISSUER' })).toBe('10');
    expect([...zp.cards.values()][0]!.balance).toBe(10);

    // Jamais de numéro complet ni de CVV en base ni dans les réponses
    const rows = JSON.stringify(await db.virtualCard.findMany());
    expect(rows).not.toContain(NUMBER);
    expect(JSON.stringify(await cards(c.auth))).not.toContain(NUMBER);
    expect(await auditCount({ action: 'VIRTUAL_CARD_REQUESTED' })).toBe(1);
    // Activation puis recharge
    expect(await auditCount({ action: 'VIRTUAL_CARD_OPERATION_SUCCEEDED' })).toBe(2);
  });

  it('compte inscrit en ligne : date de naissance demandée à l’activation, puis gardée', async () => {
    const c = await client(2, null);
    expect((await cards(c.auth)).birthDateRequired).toBe(true);
    const missing = await activate(c.auth);
    expect(missing.status).toBe(409);
    expect(missing.body.error.code).toBe('VIRTUAL_CARD_BIRTH_DATE_MISSING');
    const res = await activate(c.auth, { birthDate: '1994-05-12' });
    expect(res.status).toBe(201);
    expect((res.body as VirtualCardDto).status).toBe('ACTIVE');
    const kyc = zp.calls.find((x) => x.path === 'bitvcard/cardkyc')!;
    expect(kyc.query.get('date_of_birth')).toBe('1994-05-12');
    expect((await cards(c.auth)).birthDateRequired).toBe(false);
    const stored = await db.account.findUniqueOrThrow({ where: { id: c.account.id } });
    expect(stored.birthDate?.toISOString().slice(0, 10)).toBe('1994-05-12');
  });

  it('une carte à la fois, sauf si la console autorise plusieurs cartes', async () => {
    const { auth } = await withCard();
    const again = await activate(auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('VIRTUAL_CARD_LIMIT');
    expect((await cards(auth)).canRequest).toBe(false);
    await setting('cards.multiple', 'true');
    expect((await cards(auth)).canRequest).toBe(true);
    expect((await activate(auth)).status).toBe(201);
    // Titulaire déjà vérifié : pas de nouveau dossier chez ZiiroPay
    expect(zp.calls.filter((x) => x.path === 'bitvcard/cardkyc')).toHaveLength(1);
  });

  it('le même envoi deux fois ne crée qu’une carte ; recharge sous le minimum refusée', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    const idempotencyKey = key();
    const first = await activate(c.auth, { idempotencyKey });
    const second = await activate(c.auth, { idempotencyKey });
    expect(second.status).toBe(201);
    const card = first.body as VirtualCardDto;
    expect((second.body as VirtualCardDto).id).toBe(card.id);
    expect(await db.virtualCard.count()).toBe(1);
    // Grille « Activation » vide : rien n'est prélevé, aucune écriture
    expect(await balance({ accountId: c.account.id })).toBe('50');
    expect(await db.ledgerTransaction.count({ where: { channel: 'VIRTUAL_CARD' } })).toBe(0);

    await setting('cards.min_fund', '20');
    const low = await fundCard(c.auth, card.id);
    expect(low.status).toBe(400);
    expect(low.body.error.code).toBe('VIRTUAL_CARD_AMOUNT_TOO_LOW');
    expect((await fundCard(c.auth, card.id, { amount: '25' })).status).toBe(201);
    expect(await balance({ accountId: c.account.id })).toBe('25');
  });

  it('vérification d’identité en attente : la carte est créée au passage suivant', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    zp.kycOnSubmit = 'pending';
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    const pending = res.body as VirtualCardDto;
    expect(pending.status).toBe('PENDING');
    expect(pending.pendingOperation).toMatchObject({ kind: 'ISSUE', status: 'PENDING' });
    // Lien de fin de vérification renvoyé par l'émetteur : montré au titulaire
    expect((await cards(c.auth)).holder).toMatchObject({
      status: 'PENDING',
      email: HOLDER.email,
      completionLink: 'https://verify.ziiro.test/kyc/abc',
    });
    expect(await balance({ accountId: c.account.id })).toBe('50');

    zp.kyc.get(HOLDER.email)!.status = 'approved';
    await db.virtualCardOperation.updateMany({ data: { lastCheckedAt: null } });
    await sweepCards();
    const view = await cards(c.auth);
    expect(view.cards[0]).toMatchObject({ status: 'ACTIVE', last4: '3351' });
    expect(view.holder).toMatchObject({ status: 'APPROVED', completionLink: null });
  });

  it('lien de fin de vérification relatif ou en objet : complété avec l’adresse de l’émetteur', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    zp.kycOnSubmit = 'pending';
    zp.completionLink = { url: '/kyc/complete/xyz' };
    expect((await activate(c.auth)).status).toBe(201);
    expect((await cards(c.auth)).holder).toMatchObject({
      status: 'PENDING',
      completionLink: 'https://ziiro.test/kyc/complete/xyz',
    });
  });

  it('lien de fin de vérification dangereux : ignoré', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    zp.kycOnSubmit = 'pending';
    zp.completionLink = 'javascript:alert(1)';
    expect((await activate(c.auth)).status).toBe(201);
    expect((await cards(c.auth)).holder).toMatchObject({ status: 'PENDING', completionLink: null });
  });

  it('identité refusée par l’émetteur : carte non créée, client remboursé', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    await setFee('VIRTUAL_CARD_ISSUE', '3');
    zp.kycOnSubmit = 'rejected';
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    expect((res.body as VirtualCardDto).status).toBe('FAILED');
    expect(await balance({ accountId: c.account.id })).toBe('50');
    expect(await balance({ internalKind: 'CARD_ISSUER' })).toBe('0');
    expect(await db.ledgerTransaction.count({ where: { type: 'REVERSAL' } })).toBe(1);
    expect(zp.calls.some((x) => x.path === 'bitvcard/create-nfc-card')).toBe(false);
    const view = await cards(c.auth);
    expect(view.holder?.status).toBe('REJECTED');
    // Nouvelle demande possible, informations corrigées : nouveau dossier
    expect(view.canRequest).toBe(true);
  });

  it('dossier refusé pour un champ invalide : le détail de l’émetteur est gardé', async () => {
    const c = await client();
    zp.next = {
      status: 422,
      body: {
        success: false,
        message: 'Validation failed.',
        errors: { annual_salary: ['The selected annual salary is invalid.'] },
      },
    };
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    const card = res.body as VirtualCardDto;
    expect(card.status).toBe('FAILED');
    expect(card.statusReason).toBe(
      'Identité refusée par l’émetteur : Validation failed (annual_salary : The selected annual salary is invalid.).',
    );
  });

  it('pays refusé par l’émetteur (403 de conformité) : carte non créée tout de suite, sans nouvel essai', async () => {
    const c = await client();
    zp.next = {
      status: 403,
      body: {
        success: false,
        message: 'Compliance check failed: country "COD" is not supported for compliance reasons',
      },
    };
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    const card = res.body as VirtualCardDto;
    expect(card.status).toBe('FAILED');
    expect(card.statusReason).toBe(
      'Identité refusée par l’émetteur : pays de résidence non pris en charge par l’émetteur.',
    );
    await cards(c.auth);
    await sweepCards();
    expect(zp.calls.filter((x) => x.path === 'bitvcard/cardkyc')).toHaveLength(1);
  });

  it('émetteur injoignable au dépôt : nouvel essai espacé, puis carte créée', async () => {
    const c = await client();
    zp.down = true;
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    expect((res.body as VirtualCardDto).status).toBe('PENDING');
    const tries = () => zp.calls.filter((x) => x.path === 'bitvcard/cardkyc').length;
    expect(tries()).toBe(1);
    // Ni l'affichage de la page ni le passage périodique n'insistent pendant le délai
    await cards(c.auth);
    await sweepCards();
    expect(tries()).toBe(1);

    zp.down = false;
    await db.virtualCardOperation.updateMany({ data: { lastCheckedAt: null } });
    await sweepCards();
    expect(tries()).toBe(2);
    expect((await cards(c.auth)).cards[0]).toMatchObject({ status: 'ACTIVE' });
  });

  it('retirer une carte non créée de la liste : masquée pour le client, gardée en console', async () => {
    const c = await client();
    zp.kycOnSubmit = 'rejected';
    const failed = (await activate(c.auth)).body as VirtualCardDto;
    expect(failed.status).toBe('FAILED');
    const hide = () => request(app).post(`/api/me/cards/${failed.id}/hide`).set(c.auth);
    expect((await hide()).status).toBe(204);
    expect((await hide()).status).toBe(204); // déjà retirée : sans effet
    expect((await cards(c.auth)).cards).toHaveLength(0);
    expect(await db.virtualCard.count({ where: { id: failed.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'VIRTUAL_CARD_HIDDEN' } })).toBe(1);
    // Carte d'un autre client : introuvable ; carte active : refusée
    const other = await client();
    expect(
      (await request(app).post(`/api/me/cards/${failed.id}/hide`).set(other.auth)).status,
    ).toBe(404);
    zp.kycOnSubmit = 'approved';
    const { auth, card } = await withCard();
    const active = await request(app).post(`/api/me/cards/${card.id}/hide`).set(auth);
    expect(active.status).toBe(409);
    expect(active.body.error.code).toBe('VIRTUAL_CARD_NOT_FAILED');
  });

  it('paie en francs au cours de vente KinPay du dollar', async () => {
    const c = await client();
    await db.exchangeRate.create({
      data: { base: 'USD', quote: 'CDF', buy: '2800', sell: '2900', source: 'MANUAL' },
    });
    await credit(await admin(), c.account.id, 'CDF', '100000');
    await setFee('VIRTUAL_CARD_ISSUE', '1000', 'CDF');
    const quote = (
      await request(app)
        .get('/api/me/cards/quote')
        .set(c.auth)
        .query({ kind: 'ISSUE', currency: 'CDF' })
    ).body as CardQuoteDto;
    expect(quote).toMatchObject({
      currency: 'CDF',
      amount: '0',
      fee: '1000',
      accountAmount: '1000',
    });
    const res = await activate(c.auth, { currency: 'CDF' });
    expect(res.status).toBe(201);
    const card = res.body as VirtualCardDto;
    expect(await balance({ accountId: c.account.id }, 'CDF')).toBe('99000');
    expect(await balance({ internalKind: 'CARD_ISSUER' }, 'CDF')).toBe('0');

    const fundQuote = (
      await request(app)
        .get('/api/me/cards/quote')
        .set(c.auth)
        .query({ kind: 'FUND', amount: '10', currency: 'CDF' })
    ).body as CardQuoteDto;
    expect(fundQuote).toMatchObject({ amount: '29000', fee: '0', rate: '2900' });
    expect((await fundCard(c.auth, card.id, { currency: 'CDF' })).status).toBe(201);
    expect(await balance({ accountId: c.account.id }, 'CDF')).toBe('70000');
    expect(await balance({ internalKind: 'CARD_ISSUER' }, 'CDF')).toBe('29000');
    // Carte chargée de 10 $ quel que soit le portefeuille
    expect([...zp.cards.values()][0]!.balance).toBe(10);
  });

  it('recharge : réservée puis chargée ; refusée par l’émetteur → remboursée', async () => {
    const { auth, account, card } = await withCard();
    await setFee('VIRTUAL_CARD_FUNDING', '1');
    const fund = (body: Record<string, unknown> = {}) =>
      request(app)
        .post(`/api/me/cards/${card.id}/fund`)
        .set(auth)
        .send({ amount: '5', pin: PIN, idempotencyKey: key(), ...body });
    const ok = await fund();
    expect(ok.status).toBe(201);
    expect(ok.body as VirtualCardOperationDto).toMatchObject({
      kind: 'FUND',
      status: 'SUCCESS',
      accountAmount: '6',
    });
    expect(await balance({ accountId: account.id })).toBe('34');
    expect([...zp.cards.values()][0]!.balance).toBe(15);

    zp.next = { status: 400, body: { success: false, message: 'Card limit exceeded' } };
    const refused = await fund();
    expect(refused.status).toBe(201);
    expect(refused.body as VirtualCardOperationDto).toMatchObject({ status: 'FAILED' });
    expect((refused.body as VirtualCardOperationDto).failureReason).toContain(
      'Card limit exceeded',
    );
    expect(await balance({ accountId: account.id })).toBe('34');

    const badPin = await fund({ pin: '000000' });
    expect(badPin.status).toBeGreaterThanOrEqual(400);
  });

  it('retrait vers le portefeuille choisi, jamais au-delà du solde de la carte', async () => {
    const { auth, account, card } = await withCard();
    const unload = (amount: string, currency = 'USD') =>
      request(app)
        .post(`/api/me/cards/${card.id}/unload`)
        .set(auth)
        .send({ amount, currency, pin: PIN, idempotencyKey: key() });
    const ok = await unload('4');
    expect(ok.status).toBe(201);
    expect(ok.body as VirtualCardOperationDto).toMatchObject({
      kind: 'UNLOAD',
      status: 'SUCCESS',
      accountAmount: '4',
    });
    expect(await balance({ accountId: account.id })).toBe('44');
    expect(await balance({ internalKind: 'CARD_ISSUER' })).toBe('6');
    const tx = await db.ledgerTransaction.findFirst({
      where: { type: 'DEPOSIT', channel: 'VIRTUAL_CARD' },
    });
    expect(tx?.amount.toFixed()).toBe('4');

    const tooMuch = await unload('7');
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe('VIRTUAL_CARD_BALANCE_TOO_LOW');

    // En francs : au cours d'achat KinPay du dollar
    await db.exchangeRate.create({
      data: { base: 'USD', quote: 'CDF', buy: '2800', sell: '2900', source: 'MANUAL' },
    });
    expect((await unload('2', 'CDF')).status).toBe(201);
    expect(await balance({ accountId: account.id }, 'CDF')).toBe('5600');
  });

  it('création sans réponse : pas de renvoi automatique, régularisée dans la console', async () => {
    const c = await client();
    const a = await admin();
    await credit(a, c.account.id, 'USD', '50');
    zp.timeoutAfterCreate = true;
    const res = await activate(c.auth);
    expect(res.status).toBe(201);
    const card = res.body as VirtualCardDto;
    expect(card.status).toBe('PENDING');
    await db.virtualCardOperation.updateMany({ data: { lastCheckedAt: null } });
    await sweepCards();
    expect(zp.calls.filter((x) => x.path === 'bitvcard/create-nfc-card')).toHaveLength(1);

    const settings = (await request(app).get('/api/admin/settings/virtual-cards').set(a))
      .body as CardSettingsDto;
    expect(settings.pendingOperations).toBe(1);
    const detail = (
      await request(app).get(`/api/admin/transactions/virtual-cards/${card.id}`).set(a)
    ).body as AdminVirtualCardDto;
    const op = detail.operations[0]!;
    const resolve = (body: Record<string, unknown>) =>
      request(app)
        .post(`/api/admin/transactions/virtual-card-operations/${op.id}/resolve`)
        .set(a)
        .send(body);
    // Carte d'un autre titulaire : refusée
    zp.cards.set('other-card-0001', { customerId: 'cus_99', balance: 0, status: 'active' });
    const wrong = await resolve({
      outcome: 'SUCCESS',
      reason: 'Carte vue chez ZiiroPay',
      providerCardId: 'other-card-0001',
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.code).toBe('VIRTUAL_CARD_OWNER_MISMATCH');
    const providerCardId = [...zp.cards.keys()][0]!;
    const ok = await resolve({
      outcome: 'SUCCESS',
      reason: 'Carte vue chez ZiiroPay',
      providerCardId,
    });
    expect(ok.status).toBe(200);
    expect(ok.body as AdminVirtualCardDto).toMatchObject({
      status: 'ACTIVE',
      providerId: providerCardId,
    });
    expect(await auditCount({ action: 'VIRTUAL_CARD_OPERATION_RESOLVED' })).toBe(1);
  });

  it('création sans réponse puis notification « carte créée » : carte rattachée après vérification', async () => {
    const c = await client();
    await credit(await admin(), c.account.id, 'USD', '50');
    zp.timeoutAfterCreate = true;
    const card = (await activate(c.auth)).body as VirtualCardDto;
    const cardId = [...zp.cards.keys()][0]!;
    const hook = await request(app)
      .post('/api/webhooks/ziiropay')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({
          event: 'virtualcard.created.complete',
          cardId,
          amount: '10',
          status: 'active',
        }),
      );
    expect(hook.status).toBe(200);
    const after = await db.virtualCard.findUniqueOrThrow({ where: { id: card.id } });
    expect(after).toMatchObject({ status: 'ACTIVE', providerId: cardId });
    // Notification d'une carte inconnue chez l'émetteur : sans effet
    const fake = await request(app)
      .post('/api/webhooks/ziiropay')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ event: 'virtualcard.created.complete', cardId: 'inconnue-0001' }));
    expect(fake.status).toBe(200);
  });

  it('panne pendant une recharge : en attente, remboursée par la console', async () => {
    const { auth, account, card, admin: a } = await withCard();
    zp.down = true;
    const res = await request(app)
      .post(`/api/me/cards/${card.id}/fund`)
      .set(auth)
      .send({ amount: '5', pin: PIN, idempotencyKey: key() });
    expect(res.status).toBe(201);
    const op = res.body as VirtualCardOperationDto;
    expect(op.status).toBe('PENDING');
    expect(await balance({ accountId: account.id })).toBe('35');
    zp.down = false;
    const resolved = await request(app)
      .post(`/api/admin/transactions/virtual-card-operations/${op.id}/resolve`)
      .set(a)
      .send({ outcome: 'FAILED', reason: 'Absente chez ZiiroPay' });
    expect(resolved.status).toBe(200);
    expect(await balance({ accountId: account.id })).toBe('40');
  });

  it('geler, dégeler avec le PIN, afficher le numéro avec le PIN', async () => {
    const { auth, card } = await withCard();
    const frozen = await request(app).post(`/api/me/cards/${card.id}/freeze`).set(auth);
    expect(frozen.status).toBe(200);
    expect((frozen.body as VirtualCardDto).status).toBe('FROZEN');
    expect([...zp.cards.values()][0]!.status).toBe('frozen');
    // Recharge impossible sur une carte gelée
    const fund = await request(app)
      .post(`/api/me/cards/${card.id}/fund`)
      .set(auth)
      .send({ amount: '5', pin: PIN, idempotencyKey: key() });
    expect(fund.status).toBe(409);
    expect(
      (
        await request(app)
          .post(`/api/me/cards/${card.id}/unfreeze`)
          .set(auth)
          .send({ pin: '000000' })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    const active = await request(app)
      .post(`/api/me/cards/${card.id}/unfreeze`)
      .set(auth)
      .send({ pin: PIN });
    expect((active.body as VirtualCardDto).status).toBe('ACTIVE');

    const reveal = await request(app)
      .post(`/api/me/cards/${card.id}/reveal`)
      .set(auth)
      .send({ pin: PIN });
    expect(reveal.status).toBe(200);
    expect(reveal.headers['cache-control']).toBe('no-store');
    expect(reveal.body as CardRevealDto).toMatchObject({
      number: NUMBER,
      cvv: CVV,
      expiry: '04/2029',
    });
    expect(await auditCount({ action: 'VIRTUAL_CARD_REVEALED' })).toBe(1);
    const audits = JSON.stringify(await db.auditLog.findMany());
    expect(audits).not.toContain(NUMBER);

    const moves = await request(app).get(`/api/me/cards/${card.id}/transactions`).set(auth);
    expect(moves.body).toHaveLength(2);
    expect(moves.body[0]).toMatchObject({
      description: 'NETFLIX.COM',
      type: 'DEBIT',
      amount: '2.00',
    });
  });

  it('une carte d’un autre client reste invisible', async () => {
    const { card } = await withCard();
    const other = await client();
    const res = await request(app)
      .post(`/api/me/cards/${card.id}/reveal`)
      .set(other.auth)
      .send({ pin: PIN });
    expect(res.status).toBe(404);
  });

  it('console : résiliation avec motif, solde reversé au portefeuille en dollars', async () => {
    const { account, card, admin: a } = await withCard();
    const noReason = await request(app)
      .post(`/api/admin/transactions/virtual-cards/${card.id}/terminate`)
      .set(a)
      .send({});
    expect(noReason.status).toBe(400);
    const res = await request(app)
      .post(`/api/admin/transactions/virtual-cards/${card.id}/terminate`)
      .set(a)
      .send({ reason: 'Demande du client' });
    expect(res.status).toBe(200);
    expect(res.body as AdminVirtualCardDto).toMatchObject({
      status: 'TERMINATED',
      balance: '0.00',
    });
    expect(await balance({ accountId: account.id })).toBe('50');
    expect(await balance({ internalKind: 'CARD_ISSUER' })).toBe('0');
    expect([...zp.cards.values()][0]!.status).toBe('terminated');
    expect(await auditCount({ action: 'VIRTUAL_CARD_TERMINATED' })).toBe(1);
    const list = await request(app)
      .get('/api/admin/transactions/virtual-cards')
      .set(a)
      .query({ status: 'TERMINATED' });
    expect(list.body.total).toBe(1);
    expect(list.body.counts).toEqual({
      PENDING: 0,
      ACTIVE: 0,
      FROZEN: 0,
      TERMINATED: 1,
      FAILED: 0,
    });
    expect(list.body.toResolve).toBe(0);
  });

  it('console : réglages modifiés et journalisés, solde principal ZiiroPay affiché', async () => {
    const a = await admin();
    const initial = (await request(app).get('/api/admin/settings/virtual-cards').set(a))
      .body as CardSettingsDto;
    expect(initial).toMatchObject({
      enabled: true,
      multipleCards: false,
      configured: true,
      sandbox: true,
      mainBalance: '1468.29',
      issuerCosts: {
        issue: { fixed: '2.5', percent: '2' },
        funding: { fixed: '1.5', percent: '2' },
      },
    });
    const res = await request(app)
      .put('/api/admin/settings/virtual-cards')
      .set(a)
      .send({ enabled: true, multipleCards: true, minFundAmount: '2' });
    expect(res.status).toBe(200);
    expect(res.body as CardSettingsDto).toMatchObject({ multipleCards: true, minFundAmount: '2' });
    expect(res.body).not.toHaveProperty('minIssueAmount');
    expect(await auditCount({ action: 'VIRTUAL_CARD_SETTINGS_UPDATED' })).toBe(1);
    const support = (await loginAs('Support')).auth;
    expect(
      (await request(app).put('/api/admin/settings/virtual-cards').set(support).send({})).status,
    ).toBe(403);
  });
});
