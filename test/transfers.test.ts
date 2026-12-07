import { randomUUID } from 'node:crypto';
import type {
  LedgerCheckDto,
  LedgerTransactionDetailDto,
  SavedRecipientDto,
  SpaceLoginResponse,
  SpaceTransactionDetailDto,
  SpaceTransactionListResponse,
  SpaceWalletsDto,
  TransferPreviewDto,
} from '../src/domain';
import request from 'supertest';
import { hashPassword } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

const PIN = '481516';
let phoneSeq = 0;
const nextPhone = () => {
  phoneSeq += 1;
  return `+24381${String(2000000 + phoneSeq).slice(-7)}`;
};
const key = () => randomUUID();
type Auth = Record<string, string>;

/** Titulaire activé (code PIN choisi) et connecté à son espace. */
async function holder(
  firstName: string,
  opts: { type?: 'CLIENT' | 'AGENT' | 'MERCHANT'; kycLevel?: number; login?: boolean } = {},
) {
  const account = await db.account.create({
    data: {
      type: opts.type ?? 'CLIENT',
      firstName,
      lastName: 'Test',
      phone: nextPhone(),
      kycLevel: opts.kycLevel ?? 1,
      pinHash: await hashPassword(PIN),
      activatedAt: new Date(),
    },
  });
  if (opts.login === false) return { account, auth: {} as Auth };
  const res = await request(app)
    .post('/api/me/auth/login')
    .send({ phone: account.phone, pin: PIN });
  expect(res.status).toBe(200);
  return {
    account,
    auth: { Authorization: `Bearer ${(res.body as SpaceLoginResponse).accessToken}` } as Auth,
  };
}

async function credit(admin: Auth, accountId: string, amount: string, currency = 'CDF') {
  const res = await request(app).post('/api/admin/transactions/adjustments').set(admin).send({
    accountId,
    currency,
    direction: 'CREDIT',
    amount,
    reason: 'Solde de départ',
    idempotencyKey: key(),
  });
  expect(res.status).toBe(201);
}

async function balance(accountId: string, currency = 'CDF'): Promise<string> {
  const w = await db.wallet.findUnique({ where: { accountId_currency: { accountId, currency } } });
  return w ? w.balance.toFixed() : '0';
}

async function feesBalance(): Promise<string> {
  const w = await db.wallet.findFirst({ where: { internalKind: 'FEES', currency: 'CDF' } });
  return w ? w.balance.toFixed() : '0';
}

async function setTransferFee(tiers: { from: string; type: 'PERCENT' | 'FIXED'; value: string }[]) {
  await db.fee.create({
    data: {
      operation: 'P2P_TRANSFER',
      currency: 'CDF',
      payer: 'SENDER',
      updatedAt: new Date(Date.now() + 60_000),
      tiers: { create: tiers },
    },
  });
}

function preview(auth: Auth, body: Record<string, unknown>) {
  return request(app)
    .post('/api/me/transfers/preview')
    .set(auth)
    .send({ currency: 'CDF', ...body });
}

function send(auth: Auth, body: Record<string, unknown>) {
  return request(app)
    .post('/api/me/transfers')
    .set(auth)
    .send({ currency: 'CDF', pin: PIN, idempotencyKey: key(), ...body });
}

describe('Espace client : envoi d’argent entre clients (C1)', () => {
  it('aperçu puis envoi : frais payés par l’expéditeur, reçu, historique des deux côtés', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce');
    const jonas = await holder('Jonas');
    await credit(admin, grace.account.id, '50000');
    await setTransferFee([{ from: '0', type: 'PERCENT', value: '1' }]);

    const p = await preview(grace.auth, {
      phone: `0${jonas.account.phone.slice(4)}`,
      amount: '10 000',
    });
    expect(p.status).toBe(200);
    expect(p.body as TransferPreviewDto).toEqual({
      recipient: { name: 'Jonas Test', phone: jonas.account.phone },
      currency: 'CDF',
      amount: '10000',
      fee: '100',
      total: '10100',
      saved: false,
    });

    const res = await send(grace.auth, {
      phone: jonas.account.phone,
      amount: '10000',
      note: 'Loyer de décembre',
      saveRecipient: true,
    });
    expect(res.status).toBe(201);
    const receipt = res.body as SpaceTransactionDetailDto;
    expect(receipt).toMatchObject({
      type: 'TRANSFER',
      amount: '10000',
      fee: '100',
      net: '10100',
      direction: 'DEBIT',
      counterpart: 'Jonas Test',
      note: 'Loyer de décembre',
      balanceAfter: '39900',
    });
    expect(await balance(grace.account.id)).toBe('39900');
    expect(await balance(jonas.account.id)).toBe('10000');
    expect(await feesBalance()).toBe('100');
    expect(await auditCount({ action: 'TRANSACTION_TRANSFERRED' })).toBe(1);

    // Le destinataire voit l'argent reçu, sans les frais de l'expéditeur
    const hist = await request(app).get('/api/me/transactions').set(jonas.auth);
    expect((hist.body as SpaceTransactionListResponse).items[0]).toMatchObject({
      type: 'TRANSFER',
      net: '10000',
      direction: 'CREDIT',
      counterpart: 'Grâce Test',
      note: 'Loyer de décembre',
    });

    // Totaux du mois sur l'accueil
    const home = (await request(app).get('/api/me/wallets').set(grace.auth))
      .body as SpaceWalletsDto;
    expect(home.month).toEqual([{ currency: 'CDF', received: '50000', sent: '10100' }]);

    // Destinataire enregistré, utilisé à l'instant
    const book = (await request(app).get('/api/me/recipients').set(grace.auth))
      .body as SavedRecipientDto[];
    expect(book).toHaveLength(1);
    expect(book[0]).toMatchObject({ name: 'Jonas Test', phone: jonas.account.phone });
    expect(book[0]!.lastUsedAt).not.toBeNull();
    expect(
      (await preview(grace.auth, { phone: jonas.account.phone, amount: '10' })).body.saved,
    ).toBe(true);

    // Console : expéditeur, bénéficiaire, écritures équilibrées
    const detail = (
      await request(app).get(`/api/admin/transactions/${receipt.id}`).set(admin).expect(200)
    ).body as LedgerTransactionDetailDto;
    expect(detail.account?.id).toBe(grace.account.id);
    expect(detail.recipient).toEqual({ id: jonas.account.id, displayName: 'Jonas Test' });
    const check = (await request(app).get('/api/admin/transactions/ledger-check').set(admin))
      .body as LedgerCheckDto;
    expect(check.ok).toBe(true);
  });

  it('refus : soi-même, inconnu, agent, compte bloqué, solde insuffisant, devise crypto', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce');
    const agent = await holder('Agent', { type: 'AGENT', login: false });
    const blocked = await holder('Bloqué', { login: false });
    await db.account.update({ where: { id: blocked.account.id }, data: { status: 'BLOCKED' } });
    const jonas = await holder('Jonas', { login: false });
    await credit(admin, grace.account.id, '1000');

    const code = async (body: Record<string, unknown>) =>
      ((await preview(grace.auth, { amount: '100', ...body })).body as { error: { code: string } })
        .error.code;
    expect(await code({ phone: grace.account.phone })).toBe('TRANSFER_SELF');
    expect(await code({ phone: '+243899999999' })).toBe('TRANSFER_RECIPIENT_NOT_FOUND');
    expect(await code({ phone: agent.account.phone })).toBe('TRANSFER_RECIPIENT_NOT_FOUND');
    expect(await code({ phone: blocked.account.phone })).toBe('TRANSFER_RECIPIENT_NOT_FOUND');
    expect(await code({ phone: jonas.account.phone, amount: '1001' })).toBe('INSUFFICIENT_FUNDS');
    expect(await code({ phone: jonas.account.phone, currency: 'BTC' })).toBe(
      'WALLET_CURRENCY_INVALID',
    );

    const res = await send(grace.auth, { phone: jonas.account.phone, amount: '1001' });
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balance(grace.account.id)).toBe('1000');
  });

  it('réservé aux clients : un agent connecté à son espace ne peut pas envoyer', async () => {
    const agent = await holder('Agent', { type: 'AGENT' });
    const jonas = await holder('Jonas', { login: false });
    const res = await send(agent.auth, { phone: jonas.account.phone, amount: '100' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SPACE_CLIENT_ONLY');
    expect((await request(app).get('/api/me/recipients').set(agent.auth)).status).toBe(403);
  });

  it('code PIN : un essai incorrect est refusé ; au 5e, envois et connexion bloqués 30 minutes', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce');
    const jonas = await holder('Jonas', { login: false });
    await credit(admin, grace.account.id, '1000');

    for (let i = 1; i <= 4; i++) {
      const res = await send(grace.auth, {
        phone: jonas.account.phone,
        amount: '100',
        pin: '000000',
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('TRANSFER_PIN_INVALID');
    }
    const fifth = await send(grace.auth, {
      phone: jonas.account.phone,
      amount: '100',
      pin: '000000',
    });
    expect(fifth.body.error.code).toBe('TRANSFER_PIN_LOCKED');
    expect(await auditCount({ action: 'ACCOUNT_LOGIN_LOCKED' })).toBe(1);
    // Même le bon code PIN est refusé pendant le blocage
    const locked = await send(grace.auth, { phone: jonas.account.phone, amount: '100' });
    expect(locked.body.error.code).toBe('TRANSFER_PIN_LOCKED');
    expect(await balance(grace.account.id)).toBe('1000');
  });

  it('double envoi avec la même clé : une seule transaction', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce');
    const jonas = await holder('Jonas', { login: false });
    await credit(admin, grace.account.id, '1000');
    const body = { phone: jonas.account.phone, amount: '300', idempotencyKey: key() };
    const [a, b] = await Promise.all([send(grace.auth, body), send(grace.auth, body)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.id).toBe(b.body.id);
    expect(await balance(grace.account.id)).toBe('700');
    expect(await db.ledgerTransaction.count({ where: { type: 'TRANSFER' } })).toBe(1);
  });

  it('plafonds KYC : par envoi et par jour pour l’expéditeur, solde maximum du destinataire', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce', { kycLevel: 2 });
    const jonas = await holder('Jonas', { kycLevel: 0, login: false });
    await credit(admin, grace.account.id, '100000');
    await db.kycLevelLimit.update({
      where: { level_currency: { level: 2, currency: 'CDF' } },
      data: { perTransaction: '5000', perDay: '8000' },
    });
    await db.kycLevelLimit.update({
      where: { level_currency: { level: 0, currency: 'CDF' } },
      data: { maxBalance: '6000' },
    });
    const to = jonas.account.phone;
    expect((await preview(grace.auth, { phone: to, amount: '5001' })).body.error.code).toBe(
      'KYC_LIMIT_TRANSACTION',
    );
    expect((await send(grace.auth, { phone: to, amount: '5000' })).status).toBe(201);
    expect((await send(grace.auth, { phone: to, amount: '1500' })).body.error.code).toBe(
      'TRANSFER_RECIPIENT_LIMIT',
    );
    expect((await send(grace.auth, { phone: to, amount: '1000' })).status).toBe(201);
    // 6 000 envoyés aujourd'hui : 2 001 de plus dépasseraient 8 000
    const other = await holder('Paul', { kycLevel: 2, login: false });
    expect(
      (await send(grace.auth, { phone: other.account.phone, amount: '2001' })).body.error.code,
    ).toBe('KYC_LIMIT_DAY');
    expect(await balance(jonas.account.id)).toBe('6000');
  });

  it('contre-passation par la console : l’envoi est annulé des deux côtés', async () => {
    const { auth: admin } = await loginAs('Super Admin');
    const grace = await holder('Grâce');
    const jonas = await holder('Jonas');
    await credit(admin, grace.account.id, '1000');
    const sent = await send(grace.auth, { phone: jonas.account.phone, amount: '400' });
    const res = await request(app)
      .post(`/api/admin/transactions/${sent.body.id}/reverse`)
      .set(admin)
      .send({ reason: 'Erreur de destinataire', idempotencyKey: key() });
    expect(res.status).toBe(201);
    expect(await balance(grace.account.id)).toBe('1000');
    expect(await balance(jonas.account.id)).toBe('0');
    const hist = (await request(app).get('/api/me/transactions').set(jonas.auth))
      .body as SpaceTransactionListResponse;
    expect(hist.items.map((t) => [t.type, t.direction, t.counterpart])).toEqual([
      ['REVERSAL', 'DEBIT', 'Grâce Test'],
      ['TRANSFER', 'CREDIT', 'Grâce Test'],
    ]);
  });
});

describe('Espace client : carnet de destinataires (C1)', () => {
  it('ajout, surnom, doublon refusé, suppression ; le carnet d’un autre client est inaccessible', async () => {
    const grace = await holder('Grâce');
    const paul = await holder('Paul');
    const jonas = await holder('Jonas', { login: false });

    const add = await request(app)
      .post('/api/me/recipients')
      .set(grace.auth)
      .send({ phone: jonas.account.phone, nickname: 'Mon frère' });
    expect(add.status).toBe(201);
    const saved = add.body as SavedRecipientDto;
    expect(saved).toMatchObject({ name: 'Jonas Test', nickname: 'Mon frère', lastUsedAt: null });

    const again = await request(app)
      .post('/api/me/recipients')
      .set(grace.auth)
      .send({ phone: jonas.account.phone });
    expect(again.body.error.code).toBe('RECIPIENT_ALREADY_SAVED');
    const self = await request(app)
      .post('/api/me/recipients')
      .set(grace.auth)
      .send({ phone: grace.account.phone });
    expect(self.body.error.code).toBe('TRANSFER_SELF');

    // Paul ne peut ni modifier ni supprimer l'entrée de Grâce
    expect(
      (
        await request(app)
          .put(`/api/me/recipients/${saved.id}`)
          .set(paul.auth)
          .send({ nickname: 'x' })
      ).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/me/recipients/${saved.id}`).set(paul.auth)).status,
    ).toBe(404);

    const renamed = await request(app)
      .put(`/api/me/recipients/${saved.id}`)
      .set(grace.auth)
      .send({ nickname: '' });
    expect((renamed.body as SavedRecipientDto).nickname).toBeNull();
    expect(
      (await request(app).delete(`/api/me/recipients/${saved.id}`).set(grace.auth)).status,
    ).toBe(204);
    expect((await request(app).get('/api/me/recipients').set(grace.auth)).body).toEqual([]);
  });
});
