import { randomUUID } from 'node:crypto';
import type {
  AccountDetailDto,
  AccountListResponse,
  ActivationCodeDto,
  SpaceLoginResponse,
  SpaceMeDto,
  SpaceTransactionDetailDto,
  SpaceTransactionListResponse,
  SpaceWalletsDto,
} from '../src/domain';
import request from 'supertest';
import { encrypt } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, cookiesOf, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

const PIN = '481516';
const OTHER_PIN = '230842';

let phoneSeq = 0;
const nextPhone = () => {
  phoneSeq += 1;
  return `+24382${String(1000000 + phoneSeq).slice(-7)}`;
};

function account(type: 'CLIENT' | 'AGENT' | 'MERCHANT' = 'CLIENT', kycLevel = 2) {
  return db.account.create({
    data: { type, firstName: 'Grâce', lastName: 'Mbuyi', phone: nextPhone(), kycLevel },
  });
}

async function issueCode(auth: Record<string, string>, accountId: string): Promise<string> {
  const res = await request(app).post(`/api/admin/accounts/${accountId}/activation-code`).set(auth);
  expect(res.status).toBe(201);
  const body = res.body as ActivationCodeDto;
  expect(body.code).toMatch(/^\d{8}$/);
  return body.code;
}

function activate(phone: string, code: string, pin = PIN) {
  return request(app).post('/api/me/auth/activate').send({ phone, code, pin });
}

function spaceLogin(phone: string, pin = PIN) {
  return request(app).post('/api/me/auth/login').send({ phone, pin });
}

/** Compte activé et connecté : en-tête d'accès et cookies de session. */
async function activated(type: 'CLIENT' | 'AGENT' | 'MERCHANT' = 'CLIENT') {
  const { auth: adminAuth } = await loginAs('Super Admin');
  const acc = await account(type);
  const code = await issueCode(adminAuth, acc.id);
  const res = await activate(acc.phone, code);
  expect(res.status).toBe(200);
  const body = res.body as SpaceLoginResponse;
  return {
    account: acc,
    adminAuth,
    auth: { Authorization: `Bearer ${body.accessToken}` },
    cookies: cookiesOf(res),
  };
}

describe('Espaces web : inscription et activation (D43)', () => {
  it('un client s’inscrit seul : compte en attente d’activation, portefeuilles créés, journalisé', async () => {
    const res = await request(app)
      .post('/api/me/auth/signup')
      .send({ firstName: 'Jonathan', lastName: 'Kasongo', phone: '+243 81 555 0101', email: '' });
    expect(res.status).toBe(204);

    const acc = await db.account.findUniqueOrThrow({ where: { phone: '+243815550101' } });
    expect(acc).toMatchObject({
      type: 'CLIENT',
      status: 'ACTIVE',
      pinHash: null,
      createdById: null,
    });
    expect(await db.wallet.count({ where: { accountId: acc.id } })).toBeGreaterThan(0);
    expect(await auditCount({ action: 'ACCOUNT_SIGNED_UP' })).toBe(1);

    // Pas encore de code PIN : la connexion est refusée avec le message générique
    const login = await spaceLogin(acc.phone);
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('SPACE_INVALID_CREDENTIALS');

    // Numéro déjà utilisé
    const again = await request(app)
      .post('/api/me/auth/signup')
      .send({ firstName: 'Autre', lastName: 'Personne', phone: '+243815550101' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PHONE_ALREADY_USED');

    // La console voit le compte « à activer »
    const { auth } = await loginAs('Support');
    const list = await request(app).get('/api/admin/accounts').query({ type: 'CLIENT' }).set(auth);
    expect((list.body as AccountListResponse).items[0]).toMatchObject({ activated: false });
  });

  it('code d’activation : 8 chiffres, usage unique, remplace le précédent ; PIN choisi et session ouverte', async () => {
    const { auth } = await loginAs('Opérations');
    const acc = await account();
    const first = await issueCode(auth, acc.id);
    const code = await issueCode(auth, acc.id);
    expect(await db.accountActivationCode.count({ where: { accountId: acc.id } })).toBe(1);

    const detail = await request(app).get(`/api/admin/accounts/${acc.id}`).set(auth);
    expect((detail.body as AccountDetailDto).activationCodeExpiresAt).not.toBeNull();
    expect((detail.body as AccountDetailDto).activated).toBe(false);

    // L'ancien code ne vaut plus rien
    if (first !== code) {
      expect((await activate(acc.phone, first)).body.error.code).toBe('ACTIVATION_CODE_INVALID');
    }

    const weak = await activate(acc.phone, code, '123456');
    expect(weak.status).toBe(400);

    const res = await activate(acc.phone, `${code.slice(0, 4)}-${code.slice(4)}`);
    expect(res.status).toBe(200);
    const body = res.body as SpaceLoginResponse;
    expect(body.me).toMatchObject({ id: acc.id, type: 'CLIENT', displayName: 'Grâce Mbuyi' });
    expect(body.accessToken).toBeTruthy();
    const cookies = cookiesOf(res);
    expect(cookies['kp_space']).toBeTruthy();
    expect(cookies['kp_space_csrf']).toBeTruthy();
    expect(await auditCount({ action: 'ACCOUNT_ACTIVATED' })).toBe(1);

    // Usage unique
    expect((await activate(acc.phone, code)).status).toBe(401);

    const after = await request(app).get(`/api/admin/accounts/${acc.id}`).set(auth);
    expect(after.body as AccountDetailDto).toMatchObject({
      activated: true,
      activationCodeExpiresAt: null,
      pinResetRequired: false,
    });
    expect((after.body as AccountDetailDto).activatedAt).not.toBeNull();
  });

  it('code expiré refusé ; compte bloqué : pas de code, pas d’activation', async () => {
    const { auth } = await loginAs('Super Admin');
    const acc = await account();
    const code = await issueCode(auth, acc.id);
    await db.accountActivationCode.updateMany({
      where: { accountId: acc.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await activate(acc.phone, code)).body.error.code).toBe('ACTIVATION_CODE_INVALID');

    const code2 = await issueCode(auth, acc.id);
    await db.account.update({ where: { id: acc.id }, data: { status: 'BLOCKED' } });
    const blocked = await activate(acc.phone, code2);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('SPACE_ACCOUNT_BLOCKED');

    const refused = await request(app)
      .post(`/api/admin/accounts/${acc.id}/activation-code`)
      .set(auth);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ACTIVATION_CODE_ACCOUNT_BLOCKED');
  });

  it('la génération du code exige « Comptes : modifier »', async () => {
    const acc = await account();
    const { auth } = await loginAs('Finance');
    const res = await request(app).post(`/api/admin/accounts/${acc.id}/activation-code`).set(auth);
    expect(res.status).toBe(403);
  });
});

describe('Espaces web : connexion et sessions (D43)', () => {
  it('connexion par téléphone et code PIN ; 5 essais incorrects bloquent 30 minutes', async () => {
    const { account: acc, adminAuth } = await activated();

    const ok = await spaceLogin(acc.phone);
    expect(ok.status).toBe(200);
    expect((ok.body as SpaceLoginResponse).me.lastLoginAt).not.toBeNull();

    const unknown = await spaceLogin('+243899999999');
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('SPACE_INVALID_CREDENTIALS');

    for (let i = 0; i < 5; i++) {
      expect((await spaceLogin(acc.phone, OTHER_PIN)).status).toBe(401);
    }
    expect(await auditCount({ action: 'ACCOUNT_LOGIN_LOCKED' })).toBe(1);
    // Même le bon code PIN est refusé pendant le blocage
    expect((await spaceLogin(acc.phone)).status).toBe(401);
    const detail = await request(app).get(`/api/admin/accounts/${acc.id}`).set(adminAuth);
    expect((detail.body as AccountDetailDto).pinLockedUntil).not.toBeNull();

    // Un code d'activation remis en personne lève le blocage
    const code = await issueCode(adminAuth, acc.id);
    expect((await activate(acc.phone, code, OTHER_PIN)).status).toBe(200);
    expect((await spaceLogin(acc.phone, OTHER_PIN)).status).toBe(200);
  });

  it('compte bloqué : connexion refusée après un code PIN correct, sessions fermées', async () => {
    const { account: acc, adminAuth, auth } = await activated();
    const block = await request(app)
      .post(`/api/admin/accounts/${acc.id}/block`)
      .set(adminAuth)
      .send({ reason: 'Suspicion de fraude' });
    expect(block.status).toBe(204);

    const res = await spaceLogin(acc.phone);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SPACE_ACCOUNT_BLOCKED');
    expect((await request(app).get('/api/me').set(auth)).status).toBe(401);
    expect(await db.accountSession.count({ where: { accountId: acc.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it('rafraîchissement avec rotation (CSRF exigé), réutilisation détectée, déconnexion', async () => {
    const { account: acc, cookies } = await activated();
    const cookie = `kp_space=${cookies['kp_space']}; kp_space_csrf=${cookies['kp_space_csrf']}`;

    const noCsrf = await request(app).post('/api/me/auth/refresh').set('Cookie', cookie);
    expect(noCsrf.status).toBe(403);

    const ok = await request(app)
      .post('/api/me/auth/refresh')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', cookies['kp_space_csrf']!);
    expect(ok.status).toBe(200);
    expect((ok.body as SpaceLoginResponse).me.id).toBe(acc.id);
    const next = cookiesOf(ok);

    // L'ancien jeton réutilisé : toute la famille est fermée
    const reused = await request(app)
      .post('/api/me/auth/refresh')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', cookies['kp_space_csrf']!);
    expect(reused.status).toBe(401);
    expect(await auditCount({ action: 'ACCOUNT_SESSION_REUSED' })).toBe(1);
    const nextCookie = `kp_space=${next['kp_space']}; kp_space_csrf=${next['kp_space_csrf']}`;
    const dead = await request(app)
      .post('/api/me/auth/refresh')
      .set('Cookie', nextCookie)
      .set('X-CSRF-Token', next['kp_space_csrf']!);
    expect(dead.status).toBe(401);

    // Déconnexion
    const again = await spaceLogin(acc.phone);
    const c = cookiesOf(again);
    const out = await request(app)
      .post('/api/me/auth/logout')
      .set('Cookie', `kp_space=${c['kp_space']}; kp_space_csrf=${c['kp_space_csrf']}`)
      .set('X-CSRF-Token', c['kp_space_csrf']!);
    expect(out.status).toBe(204);
    expect(await db.accountSession.count({ where: { accountId: acc.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it('photo du titulaire : téléversée, sinon son selfie KYC validé ; marchand : logo seulement', async () => {
    const { account: acc, auth } = await activated();
    const me = async (headers: Record<string, string>) =>
      ((await request(app).get('/api/me').set(headers)).body as SpaceMeDto).photoUrl;
    expect(await me(auth)).toBeNull();

    // Selfie du dernier dossier validé
    const { admin } = await loginAs('Conformité');
    await db.kycSubmission.create({
      data: {
        accountId: acc.id,
        profile: 'CLIENT',
        requestedLevel: 2,
        status: 'APPROVED',
        idType: 'VOTER_CARD',
        idNumberEncrypted: encrypt('123456784821'),
        idLast4: '4821',
        checklist: {},
        reviewedById: admin.id,
        reviewedAt: new Date(),
        documents: {
          create: [
            {
              kind: 'SELFIE',
              storageKey: `kyc/${acc.id}/selfie.jpg`,
              mimeType: 'image/jpeg',
              size: 10,
            },
          ],
        },
      },
    });
    expect(await me(auth)).toMatch(new RegExp(`^/api/files/kyc/${acc.id}/selfie\\.jpg\\?expires=`));

    // Photo téléversée par l'équipe : prioritaire ; aussi dans la réponse de connexion
    await db.account.update({
      where: { id: acc.id },
      data: { photoKey: `accounts/${acc.id}.jpg` },
    });
    expect(await me(auth)).toMatch(new RegExp(`^/api/files/accounts/${acc.id}\\.jpg\\?`));
    const login = (await spaceLogin(acc.phone)).body as SpaceLoginResponse;
    expect(login.me.photoUrl).toMatch(/^\/api\/files\/accounts\//);

    // Marchand sans logo : pas de selfie du gérant
    const merchant = await activated('MERCHANT');
    expect(await me(merchant.auth)).toBeNull();
  });

  it('jetons séparés : un jeton de titulaire n’ouvre pas la console, et inversement', async () => {
    const { auth } = await activated();
    expect((await request(app).get('/api/admin/accounts').set(auth)).status).toBe(401);
    const { auth: adminAuth } = await loginAs('Super Admin');
    expect((await request(app).get('/api/me').set(adminAuth)).status).toBe(401);
  });

  it('changement du code PIN : PIN actuel vérifié, autres sessions fermées, journalisé', async () => {
    const { account: acc, auth } = await activated();
    const other = await spaceLogin(acc.phone);
    const otherCookies = cookiesOf(other);

    const wrong = await request(app)
      .put('/api/me/pin')
      .set(auth)
      .send({ currentPin: OTHER_PIN, newPin: '975310' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('INVALID_CURRENT_PIN');

    const same = await request(app)
      .put('/api/me/pin')
      .set(auth)
      .send({ currentPin: PIN, newPin: PIN });
    expect(same.status).toBe(400);

    const ok = await request(app)
      .put('/api/me/pin')
      .set(auth)
      .send({ currentPin: PIN, newPin: OTHER_PIN });
    expect(ok.status).toBe(204);
    expect(await auditCount({ action: 'ACCOUNT_PIN_CHANGED' })).toBe(1);

    // La session courante reste ouverte ; l'autre est fermée
    expect((await request(app).get('/api/me').set(auth)).status).toBe(200);
    const refreshed = await request(app)
      .post('/api/me/auth/refresh')
      .set(
        'Cookie',
        `kp_space=${otherCookies['kp_space']}; kp_space_csrf=${otherCookies['kp_space_csrf']}`,
      )
      .set('X-CSRF-Token', otherCookies['kp_space_csrf']!);
    expect(refreshed.status).toBe(401);

    expect((await spaceLogin(acc.phone)).status).toBe(401);
    expect((await spaceLogin(acc.phone, OTHER_PIN)).status).toBe(200);
  });

  it('PIN réinitialisé par la console : l’espace se ferme jusqu’au prochain code d’activation', async () => {
    const { account: acc, adminAuth, auth } = await activated();
    const reset = await request(app)
      .post(`/api/admin/accounts/${acc.id}/reset-pin`)
      .set(adminAuth)
      .send({});
    expect(reset.status).toBe(204);
    expect((await request(app).get('/api/me').set(auth)).status).toBe(401);
    expect((await spaceLogin(acc.phone)).status).toBe(401);
  });
});

describe('Espaces web : soldes et historique du titulaire (D43)', () => {
  const key = () => randomUUID();

  it('client et agent voient chacun leur sens, l’autre partie et rien d’autre', async () => {
    const client = await activated('CLIENT');
    const { account: agent, auth: agentAuth } = await activated('AGENT');
    const stranger = await account('CLIENT');
    const admin = client.adminAuth;

    const funded = await request(app)
      .post('/api/admin/transactions/agent-funding')
      .set(admin)
      .send({
        agentId: agent.id,
        amount: '100000',
        currency: 'CDF',
        externalRef: 'B-1',
        idempotencyKey: key(),
      });
    expect(funded.status).toBe(201);
    const dep = await request(app).post('/api/admin/transactions/deposits').set(admin).send({
      accountId: client.account.id,
      channel: 'AGENT',
      agentId: agent.id,
      amount: '20000',
      currency: 'CDF',
      idempotencyKey: key(),
    });
    expect(dep.status).toBe(201);
    // Transaction d'un autre client : invisible
    await request(app).post('/api/admin/transactions/deposits').set(admin).send({
      accountId: stranger.id,
      channel: 'AGENT',
      agentId: agent.id,
      amount: '5000',
      currency: 'CDF',
      idempotencyKey: key(),
    });

    const wallets = await request(app).get('/api/me/wallets').set(client.auth);
    expect(wallets.status).toBe(200);
    const w = wallets.body as SpaceWalletsDto;
    const cdf = w.wallets.find((x) => x.currency === 'CDF')!;
    expect(w.recent).toHaveLength(1);
    const deposit = w.recent[0]!;
    expect(deposit).toMatchObject({
      type: 'DEPOSIT',
      direction: 'CREDIT',
      counterpart: 'Grâce Mbuyi',
      amount: '20000',
      reversed: false,
    });
    expect(Number(deposit.net)).toBe(20000 - Number(deposit.fee));
    expect(cdf.balance).toBe(deposit.net);
    expect(deposit).not.toHaveProperty('reason');
    expect(deposit).not.toHaveProperty('createdBy');

    const list = await request(app)
      .get('/api/me/transactions')
      .query({ type: 'DEPOSIT' })
      .set(agentAuth);
    expect(list.status).toBe(200);
    const agentView = list.body as SpaceTransactionListResponse;
    expect(agentView.total).toBe(2);
    expect(agentView.items.every((t) => t.direction === 'DEBIT')).toBe(true);

    const detail = await request(app).get(`/api/me/transactions/${deposit.id}`).set(client.auth);
    expect(detail.status).toBe(200);
    expect((detail.body as SpaceTransactionDetailDto).balanceAfter).toBe(cdf.balance);

    // L'opération d'un autre compte n'existe pas pour ce titulaire
    const strangerTx = agentView.items.find((t) => t.id !== deposit.id)!;
    expect(
      (await request(app).get(`/api/me/transactions/${strangerTx.id}`).set(client.auth)).status,
    ).toBe(404);

    const me = await request(app).get('/api/me').set(client.auth);
    expect(me.body).toMatchObject({
      id: client.account.id,
      phone: client.account.phone,
      kycLevel: 2,
    });
  });
});
