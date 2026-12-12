import request from 'supertest';
import { clearMarketRateCache } from '../src/lib/market-rates';
import { disconnectPrisma } from '../src/lib/prisma';
import { runRateUpdate } from '../src/modules/settings/rate-automation.service';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterEach(() => {
  jest.restoreAllMocks();
  clearMarketRateCache();
});
afterAll(disconnectPrisma);

const PARTNER = ['GHS', 'GNF', 'KES', 'MWK', 'NGN', 'RWF', 'TZS', 'UGX', 'XAF', 'XOF', 'ZMW'];

/** Fournisseur : « 1 CDF = r devise » ; ici 1 USD = 2850 FC, 1 XOF = 4,8 FC, les autres à 1 FC. */
function mockProvider(ok = true, rates: Record<string, number> = marketRates()) {
  return jest.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok,
    status: ok ? 200 : 503,
    json: async () => (ok ? { result: 'success', time_last_update_unix: 1796169752, rates } : {}),
  } as Response);
}

function marketRates(): Record<string, number> {
  return {
    CDF: 1,
    USD: 1 / 2850,
    ...Object.fromEntries(PARTNER.map((c) => [c, 1])),
    XOF: 1 / 4.8,
  };
}

async function latest(base: string) {
  return db.exchangeRate.findFirst({
    where: { base, quote: 'CDF' },
    orderBy: { createdAt: 'desc' },
  });
}

describe('Cours automatiques (D48)', () => {
  it('par défaut : activés, marge 2 %, dollar puis devises des pays ; jamais lancés', async () => {
    const { auth } = await loginAs('Super Admin');
    const res = await request(app).get('/api/admin/settings/rate-automation').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enabled: true,
      margin: '2',
      currencies: ['USD', ...PARTNER],
      lastRunAt: null,
      lastError: null,
      stale: true,
    });
  });

  it('mise à jour : marché ± 2 %, une ligne par devise, rien de plus si le cours ne bouge pas', async () => {
    const { auth } = await loginAs('Super Admin');
    const fetchMock = mockProvider();
    const res = await request(app).post('/api/admin/settings/rate-automation/run').set(auth);
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://open.er-api.com/v6/latest/CDF');
    expect(fetchMock).toHaveBeenCalledTimes(1); // un seul appel pour toutes les devises
    expect(res.body).toMatchObject({ lastError: null, stale: false });

    const usd = await latest('USD');
    expect(usd).toMatchObject({ source: 'API' });
    expect(usd!.buy.toFixed()).toBe('2793');
    expect(usd!.sell.toFixed()).toBe('2907');
    const xof = await latest('XOF');
    expect(xof!.buy.toFixed()).toBe('4.704');
    expect(xof!.sell.toFixed()).toBe('4.896');
    expect(await db.exchangeRate.count()).toBe(12);
    expect(await auditCount({ action: 'EXCHANGE_RATES_AUTO_UPDATED' })).toBe(1);

    // Même cours le lendemain : ni nouvelle ligne ni journal
    clearMarketRateCache();
    expect(await runRateUpdate()).toEqual({ changed: [] });
    expect(await db.exchangeRate.count()).toBe(12);
    expect(await auditCount({ action: 'EXCHANGE_RATES_AUTO_UPDATED' })).toBe(1);
  });

  it('un cours saisi à la main est remplacé à la mise à jour suivante', async () => {
    await db.exchangeRate.create({
      data: { base: 'USD', quote: 'CDF', buy: '2700', sell: '2800', source: 'MANUAL' },
    });
    mockProvider();
    expect((await runRateUpdate()).changed).toContain('USD');
    expect((await latest('USD'))!.buy.toFixed()).toBe('2793');
  });

  it('nouvelle marge : enregistrée, journalisée, appliquée aussitôt', async () => {
    const { auth } = await loginAs('Super Admin');
    mockProvider();
    const res = await request(app)
      .put('/api/admin/settings/rate-automation')
      .set(auth)
      .send({ enabled: true, margin: '0,5' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, margin: '0.5', stale: false });
    expect(await auditCount({ action: 'RATE_AUTOMATION_UPDATED' })).toBe(1);
    const usd = await latest('USD');
    expect(usd!.buy.toFixed()).toBe('2835.75');
    expect(usd!.sell.toFixed()).toBe('2864.25');
  });

  it('désactivés : aucune mise à jour au moment d’enregistrer ; marge hors bornes refusée', async () => {
    const { auth } = await loginAs('Super Admin');
    const fetchMock = mockProvider();
    await request(app)
      .put('/api/admin/settings/rate-automation')
      .set(auth)
      .send({ enabled: false, margin: '2' })
      .expect(200);
    expect(fetchMock).not.toHaveBeenCalled();
    const res = await request(app)
      .put('/api/admin/settings/rate-automation')
      .set(auth)
      .send({ enabled: true, margin: '25' });
    expect(res.status).toBe(400);
  });

  it('fournisseur injoignable : erreur claire, notée pour la console, anciens cours gardés', async () => {
    const { auth } = await loginAs('Super Admin');
    mockProvider(false);
    const res = await request(app).post('/api/admin/settings/rate-automation/run').set(auth);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('MARKET_RATE_UNAVAILABLE');
    const after = await request(app).get('/api/admin/settings/rate-automation').set(auth);
    expect(after.body).toMatchObject({
      lastError: 'Fournisseur de taux injoignable.',
      stale: true,
    });
    expect(await db.exchangeRate.count()).toBe(0);
  });

  it('devise absente chez le fournisseur : signalée, les autres sont mises à jour', async () => {
    const rates = marketRates();
    delete rates['MWK'];
    mockProvider(true, rates);
    const { changed } = await runRateUpdate();
    expect(changed).not.toContain('MWK');
    expect(changed).toContain('USD');
    const { auth } = await loginAs('Super Admin');
    const res = await request(app).get('/api/admin/settings/rate-automation').set(auth);
    expect(res.body.lastError).toBe('Cours absent chez le fournisseur : MWK.');
  });
});
