import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

/** Rôle personnalisé avec les permissions données (écran:action). */
async function loginWithPermissions(name: string, keys: string[]) {
  const role = await db.role.create({ data: { name } });
  const perms = await db.permission.findMany();
  await db.rolePermission.createMany({
    data: perms
      .filter((p) => keys.includes(`${p.screen}:${p.action}`))
      .map((p) => ({ roleId: role.id, permissionId: p.id })),
  });
  return loginAs(name);
}

describe('Lecture des paramètres', () => {
  it('renvoie devises, taux, frais, plafonds et modules au Super Admin', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app).get('/api/admin/settings').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.currencies).toEqual([
      expect.objectContaining({ code: 'CDF', isDefault: true, isActive: true }),
      expect.objectContaining({ code: 'USD', isDefault: false, isActive: true }),
    ]);
    expect(res.body.exchangeRate).toEqual({ current: null, history: [] });
    expect(res.body.fees).toHaveLength(16); // 8 opérations × 2 devises
    expect(res.body.fees[0]).toMatchObject({
      operation: 'P2P_TRANSFER',
      currency: 'CDF',
      fixed: null,
      payer: 'SENDER',
    });
    expect(res.body.limits).toHaveLength(6); // 3 niveaux × 2 devises
    expect(res.body.modules).toHaveLength(8);
  });

  it('ne renvoie que les sections autorisées', async () => {
    const { auth } = await loginWithPermissions('Modules seuls', ['MODULES:VIEW']);
    const res = await request(app).get('/api/admin/settings').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.currencies).toBeNull();
    expect(res.body.exchangeRate).toBeNull();
    expect(res.body.fees).toBeNull();
    expect(res.body.limits).toBeNull();
    expect(res.body.modules).toHaveLength(8);
  });

  it('refuse un rôle sans aucun écran de paramètres', async () => {
    const { auth } = await loginAs('Support');
    expect((await request(app).get('/api/admin/settings').set(auth)).status).toBe(403);
  });
});

describe('Taux de change', () => {
  it('ajoute une version à l’historique, accepte la virgule décimale et journalise', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app)
      .post('/api/admin/settings/exchange-rates')
      .set(auth)
      .send({ buy: '2 850,5', sell: '2900' });
    expect(res.status).toBe(204);

    const settings = await request(app).get('/api/admin/settings').set(auth);
    expect(settings.body.exchangeRate.current).toMatchObject({
      base: 'USD',
      quote: 'CDF',
      buy: '2850.5',
      sell: '2900',
      source: 'MANUAL',
      createdBy: expect.stringContaining('ADMIN'),
    });
    expect(await auditCount({ action: 'EXCHANGE_RATE_UPDATED' })).toBe(1);

    // Même valeur : aucune nouvelle version
    await request(app)
      .post('/api/admin/settings/exchange-rates')
      .set(auth)
      .send({ buy: '2850.50', sell: '2900' })
      .expect(204);
    expect(await db.exchangeRate.count()).toBe(1);

    await request(app)
      .post('/api/admin/settings/exchange-rates')
      .set(auth)
      .send({ buy: '2860', sell: '2910' })
      .expect(204);
    const after = await request(app).get('/api/admin/settings').set(auth);
    expect(after.body.exchangeRate.history.map((r: { buy: string }) => r.buy)).toEqual([
      '2860',
      '2850.5',
    ]);
  });

  it('refuse un achat supérieur à la vente, un taux nul et la source API', async () => {
    const { auth } = await loginAs('Super Admin');
    const send = (body: object) =>
      request(app).post('/api/admin/settings/exchange-rates').set(auth).send(body);

    const inverted = await send({ buy: '3000', sell: '2900' });
    expect(inverted.status).toBe(400);
    expect(inverted.body.error.fields.buy).toContain('inférieur ou égal');
    expect((await send({ buy: '0', sell: '2900' })).status).toBe(400);
    const api = await send({ buy: '2850', sell: '2900', source: 'API' });
    expect(api.status).toBe(400);
    expect(api.body.error.fields.source).toContain('pas encore disponible');
  });

  it('exige « Devises et taux : modifier »', async () => {
    const { auth } = await loginWithPermissions('Lecture devises', ['CURRENCIES:VIEW']);
    const res = await request(app)
      .post('/api/admin/settings/exchange-rates')
      .set(auth)
      .send({ buy: '2850', sell: '2900' });
    expect(res.status).toBe(403);
  });
});

describe('Grille de frais', () => {
  it('crée une version par ligne modifiée et ignore les lignes identiques', async () => {
    const { auth } = await loginAs('Super Admin');
    const before = await db.fee.count();
    const res = await request(app)
      .put('/api/admin/settings/fees')
      .set(auth)
      .send({
        currency: 'CDF',
        fees: [
          { operation: 'P2P_TRANSFER', fixed: '500', percent: '1,5', min: '100', max: '5000' },
          { operation: 'AIRTIME', fixed: null, percent: null, min: null, max: null },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ changed: 1 });
    expect(await db.fee.count()).toBe(before + 1);

    const settings = await request(app).get('/api/admin/settings').set(auth);
    const p2p = settings.body.fees.find(
      (f: { operation: string; currency: string }) =>
        f.operation === 'P2P_TRANSFER' && f.currency === 'CDF',
    );
    expect(p2p).toMatchObject({ fixed: '500', percent: '1.5', min: '100', max: '5000' });
    expect(settings.body.fees).toHaveLength(16);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'FEES_UPDATED' } });
    expect(log.targetLabel).toBe('Transfert entre clients (CDF)');
    expect(log.detail).toContain('Fixe : — → 500');
    expect(log.detail).toContain('% : — → 1,5 %');
  });

  it('refuse un minimum supérieur au maximum et un pourcentage au-delà de 100', async () => {
    const { auth } = await loginAs('Super Admin');
    const send = (row: object) =>
      request(app)
        .put('/api/admin/settings/fees')
        .set(auth)
        .send({ currency: 'CDF', fees: [{ operation: 'P2P_TRANSFER', ...row }] });

    const minMax = await send({ fixed: null, percent: null, min: '500', max: '100' });
    expect(minMax.status).toBe(400);
    expect(minMax.body.error.fields['fees.0.max']).toContain('supérieur ou égal');
    expect((await send({ fixed: null, percent: '150', min: null, max: null })).status).toBe(400);
    expect((await send({ fixed: '-5', percent: null, min: null, max: null })).status).toBe(400);
  });
});

describe('Plafonds KYC', () => {
  it('enregistre les plafonds d’un niveau et journalise', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app)
      .put('/api/admin/settings/limits')
      .set(auth)
      .send({
        currency: 'USD',
        limits: [{ level: 1, perTransaction: '100', perDay: '500', maxBalance: '2000' }],
      });
    expect(res.body).toEqual({ changed: 1 });
    const limit = await db.kycLevelLimit.findUniqueOrThrow({
      where: { level_currency: { level: 1, currency: 'USD' } },
    });
    expect(limit.perDay?.toString()).toBe('500');
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'LIMITS_UPDATED' } });
    expect(log.targetLabel).toBe('Niveau 1 (USD)');
  });

  it('refuse un plafond par transaction supérieur au plafond par jour', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app)
      .put('/api/admin/settings/limits')
      .set(auth)
      .send({
        currency: 'CDF',
        limits: [{ level: 0, perTransaction: '900', perDay: '500', maxBalance: null }],
      });
    expect(res.status).toBe(400);
    expect(res.body.error.fields['limits.0.perTransaction']).toBeDefined();
  });
});

describe('Devises', () => {
  it('ajoute une devise active, avec ses frais et plafonds à définir, sans taux', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app)
      .post('/api/admin/settings/currencies')
      .set(auth)
      .send({ code: ' eur ', name: 'Euro', symbol: '€' });
    expect(res.status).toBe(201);

    const settings = await request(app).get('/api/admin/settings').set(auth);
    expect(settings.body.currencies).toContainEqual({
      code: 'EUR',
      name: 'Euro',
      symbol: '€',
      isDefault: false,
      isActive: true,
    });
    const eurFees = settings.body.fees.filter((f: { currency: string }) => f.currency === 'EUR');
    expect(eurFees).toHaveLength(8);
    expect(eurFees[0]).toMatchObject({ operation: 'P2P_TRANSFER', fixed: null, payer: 'SENDER' });
    expect(
      settings.body.limits.filter((l: { currency: string }) => l.currency === 'EUR'),
    ).toHaveLength(3);
    expect(await db.exchangeRate.count()).toBe(0);
    expect(await auditCount({ action: 'CURRENCY_CREATED' })).toBe(1);

    // Les frais de la nouvelle devise s'enregistrent avec son symbole
    await request(app)
      .put('/api/admin/settings/fees')
      .set(auth)
      .send({
        currency: 'EUR',
        fees: [{ operation: 'AIRTIME', fixed: '1', percent: null, min: null, max: null }],
      })
      .expect(200);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'FEES_UPDATED' } });
    expect(log.detail).toBe('Fixe : — → 1 €');
  });

  it('refuse un code déjà utilisé ou mal formé', async () => {
    const { auth } = await loginAs('Super Admin');
    const send = (body: object) =>
      request(app).post('/api/admin/settings/currencies').set(auth).send(body);
    const taken = await send({ code: 'USD', name: 'Dollar', symbol: '$' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('CURRENCY_CODE_TAKEN');
    const bad = await send({ code: 'EURO', name: 'Euro', symbol: '€' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.code).toContain('3 lettres');
    expect((await send({ code: 'GBP', name: '', symbol: '£' })).status).toBe(400);
  });

  it('modifie le nom et le symbole, jamais le code', async () => {
    const { auth } = await loginAs('Super Admin');
    await request(app)
      .patch('/api/admin/settings/currencies/USD')
      .set(auth)
      .send({ name: 'Dollar US', symbol: 'US$', code: 'XXX' })
      .expect(204);
    const usd = await db.currency.findUniqueOrThrow({ where: { code: 'USD' } });
    expect(usd).toMatchObject({ name: 'Dollar US', symbol: 'US$' });
    expect(await db.currency.findUnique({ where: { code: 'XXX' } })).toBeNull();
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'CURRENCY_UPDATED' } });
    expect(log.detail).toBe('Nom : Dollar américain → Dollar US · Symbole : $ → US$');
  });

  it('désactive USD, bloque alors ses frais, et garde CDF toujours active', async () => {
    const { auth } = await loginAs('Super Admin');
    await request(app)
      .patch('/api/admin/settings/currencies/USD')
      .set(auth)
      .send({ isActive: false })
      .expect(204);
    expect(await auditCount({ action: 'CURRENCY_TOGGLED' })).toBe(1);

    const fees = await request(app)
      .put('/api/admin/settings/fees')
      .set(auth)
      .send({
        currency: 'USD',
        fees: [{ operation: 'AIRTIME', fixed: '1', percent: null, min: null, max: null }],
      });
    expect(fees.status).toBe(409);
    expect(fees.body.error.code).toBe('CURRENCY_INACTIVE');

    const cdf = await request(app)
      .patch('/api/admin/settings/currencies/CDF')
      .set(auth)
      .send({ isActive: false });
    expect(cdf.status).toBe(409);
    expect(cdf.body.error.code).toBe('DEFAULT_CURRENCY_REQUIRED');

    const unknown = await request(app)
      .patch('/api/admin/settings/currencies/EUR')
      .set(auth)
      .send({ isActive: true });
    expect(unknown.status).toBe(404);
  });

  it('exige « Devises et taux : modifier » pour ajouter une devise', async () => {
    const { auth } = await loginWithPermissions('Lecture devises', ['CURRENCIES:VIEW']);
    const res = await request(app)
      .post('/api/admin/settings/currencies')
      .set(auth)
      .send({ code: 'EUR', name: 'Euro', symbol: '€' });
    expect(res.status).toBe(403);
  });
});

describe('Modules', () => {
  it('active un module et journalise ; refuse une clé inconnue', async () => {
    const { auth } = await loginAs('Super Admin');
    await request(app)
      .put('/api/admin/settings/modules/transfers')
      .set(auth)
      .send({ enabled: true })
      .expect(204);
    expect((await db.module.findUniqueOrThrow({ where: { key: 'transfers' } })).enabled).toBe(true);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'MODULE_TOGGLED' } });
    expect(log.detail).toBe('Module activé');

    const unknown = await request(app)
      .put('/api/admin/settings/modules/inconnu')
      .set(auth)
      .send({ enabled: true });
    expect(unknown.status).toBe(404);
  });
});
