import type { NfcChipDetailDto, NfcChipDto, NfcChipListResponse } from '../src/domain';
import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

let phoneSeq = 0;
function client(type: 'CLIENT' | 'MERCHANT' = 'CLIENT', firstName = 'Doe', lastName = 'John') {
  phoneSeq += 1;
  return db.account.create({
    data: {
      type,
      firstName,
      lastName,
      businessName: type === 'MERCHANT' ? 'Boutique' : null,
      phone: `+24390${String(1000000 + phoneSeq).slice(-7)}`,
    },
  });
}

async function register(
  auth: Record<string, string>,
  accountId: string,
  uid: string,
  label?: string,
) {
  return request(app).post('/api/admin/nfc/chips').set(auth).send({ accountId, uid, label });
}

describe('Puces NFC : enregistrement et identifiant', () => {
  it('associe plusieurs puces à un client ; identifiant normalisé ; journalisé', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client();
    const first = await register(auth, a.id, '04:a2:3b:1c:5d:6e:80', 'Carte');
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      uid: '04A23B1C5D6E80',
      label: 'Carte',
      status: 'ACTIVE',
      account: { id: a.id, displayName: 'Doe John' },
    });
    expect((await register(auth, a.id, 'A1B2C3D4', 'Bracelet')).status).toBe(201);

    const list = (
      await request(app).get('/api/admin/nfc/chips').query({ accountId: a.id }).set(auth)
    ).body as NfcChipListResponse;
    expect(list.total).toBe(2);
    expect(list.counts).toEqual({ ACTIVE: 2, SUSPENDED: 0, BLOCKED: 0, DEACTIVATED: 0 });
    expect(await auditCount({ action: 'NFC_CHIP_REGISTERED' })).toBe(2);
  });

  it('un identifiant ne peut appartenir qu’à une seule puce, même désactivée', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client();
    const b = await client('CLIENT', 'Grâce', 'Mbuyi');
    const chip = (await register(auth, a.id, '04A23B1C')).body as NfcChipDto;
    const taken = await register(auth, b.id, '04-a2-3b-1c');
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('NFC_UID_TAKEN');

    await request(app)
      .post(`/api/admin/nfc/chips/${chip.id}/status`)
      .set(auth)
      .send({ action: 'DEACTIVATE', reason: 'Puce perdue par le client' })
      .expect(204);
    expect((await register(auth, b.id, '04A23B1C')).status).toBe(409);
  });

  it('refuse un identifiant mal formé et un compte qui n’est pas un client', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client();
    const bad = await register(auth, a.id, '04A23');
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.uid).toContain('hexadécimaux');
    const merchant = await client('MERCHANT');
    const res = await register(auth, merchant.id, '04A23B1C');
    expect(res.body.error.code).toBe('NFC_CLIENTS_ONLY');
  });

  it('modifier l’identifiant exige une double saisie identique et un motif', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await client();
    const chip = (await register(auth, a.id, '04A23B1C')).body as NfcChipDto;
    const url = `/api/admin/nfc/chips/${chip.id}/uid`;

    const mismatch = await request(app)
      .post(url)
      .set(auth)
      .send({ uid: '04A23B1D', confirmUid: '04A23B1E', reason: 'Erreur de saisie' });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.fields.confirmUid).toBeDefined();
    const noReason = await request(app)
      .post(url)
      .set(auth)
      .send({ uid: '04A23B1D', confirmUid: '04A23B1D' });
    expect(noReason.status).toBe(400);

    await request(app)
      .post(url)
      .set(auth)
      .send({ uid: '04:a2:3b:1d', confirmUid: '04A23B1D', reason: 'Erreur de saisie' })
      .expect(204);
    const detail = (await request(app).get(`/api/admin/nfc/chips/${chip.id}`).set(auth))
      .body as NfcChipDetailDto;
    expect(detail.uid).toBe('04A23B1D');
    expect(detail.history[0]).toMatchObject({
      action: 'NFC_CHIP_UID_CHANGED',
      detail: '04:A2:3B:1C → 04:A2:3B:1D · Motif : Erreur de saisie',
    });
  });

  it('remplacer : l’ancienne puce est désactivée et pointe vers la nouvelle', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client();
    const old = (await register(auth, a.id, '04A23B1C', 'Carte')).body as NfcChipDto;
    const res = await request(app)
      .post(`/api/admin/nfc/chips/${old.id}/replace`)
      .set(auth)
      .send({ uid: 'A1B2C3D4', confirmUid: 'A1B2C3D4', reason: 'Carte cassée' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ uid: 'A1B2C3D4', label: 'Carte', status: 'ACTIVE' });

    const before = (await request(app).get(`/api/admin/nfc/chips/${old.id}`).set(auth))
      .body as NfcChipDetailDto;
    expect(before).toMatchObject({
      status: 'DEACTIVATED',
      statusReason: 'Remplacée : Carte cassée',
      replacedBy: { id: res.body.id, uid: 'A1B2C3D4' },
    });
    expect(await auditCount({ action: 'NFC_CHIP_REPLACED' })).toBe(1);
  });
});

describe('Puces NFC : statut', () => {
  it('suspendre, réactiver, bloquer, débloquer puis désactiver définitivement', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await client();
    const chip = (await register(auth, a.id, '04A23B1C')).body as NfcChipDto;
    const act = (action: string, reason = 'Demande du client') =>
      request(app)
        .post(`/api/admin/nfc/chips/${chip.id}/status`)
        .set(auth)
        .send({ action, reason });
    const status = async () =>
      ((await request(app).get(`/api/admin/nfc/chips/${chip.id}`).set(auth)).body as NfcChipDto)
        .status;

    expect((await act('REACTIVATE')).body.error.code).toBe('NFC_CHIP_TRANSITION');
    await act('SUSPEND').then((r) => expect(r.status).toBe(204));
    expect(await status()).toBe('SUSPENDED');
    await act('REACTIVATE').then((r) => expect(r.status).toBe(204));
    await act('BLOCK', 'Suspicion de fraude').then((r) => expect(r.status).toBe(204));
    expect(await status()).toBe('BLOCKED');
    expect((await act('SUSPEND')).status).toBe(409);
    await act('UNBLOCK', 'Enquête terminée').then((r) => expect(r.status).toBe(204));
    await act('DEACTIVATE', 'Perte déclarée').then((r) => expect(r.status).toBe(204));

    // Désactivée : plus aucune modification possible
    const after = await act('REACTIVATE');
    expect(after.body.error.code).toBe('NFC_CHIP_DEACTIVATED');
    const relabel = await request(app)
      .patch(`/api/admin/nfc/chips/${chip.id}`)
      .set(auth)
      .send({ label: 'Nouvelle' });
    expect(relabel.status).toBe(409);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'NFC_CHIP_BLOCKED' } });
    expect(log).toMatchObject({
      type: 'NFC',
      detail: 'Active → Bloquée · Motif : Suspicion de fraude',
    });

    // L'historique de la fiche client reprend les événements de ses puces
    const account = await request(app).get(`/api/admin/accounts/${a.id}`).set(auth);
    expect(account.body.history.map((h: { action: string }) => h.action)).toContain(
      'NFC_CHIP_BLOCKED',
    );
  });

  it('le motif est obligatoire', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client();
    const chip = (await register(auth, a.id, '04A23B1C')).body as NfcChipDto;
    const res = await request(app)
      .post(`/api/admin/nfc/chips/${chip.id}/status`)
      .set(auth)
      .send({ action: 'BLOCK', reason: '' });
    expect(res.status).toBe(400);
  });

  it('permissions : Support voit, ne modifie pas ; sans l’écran, rien', async () => {
    const ops = await loginAs('Opérations');
    const a = await client();
    const chip = (await register(ops.auth, a.id, '04A23B1C')).body as NfcChipDto;
    const support = await loginAs('Support');
    expect((await request(app).get('/api/admin/nfc/chips').set(support.auth)).status).toBe(200);
    const blocked = await request(app)
      .post(`/api/admin/nfc/chips/${chip.id}/status`)
      .set(support.auth)
      .send({ action: 'BLOCK', reason: 'Perte déclarée' });
    expect(blocked.status).toBe(403);
    await db.role.create({ data: { name: 'Sans NFC' } });
    const none = await loginAs('Sans NFC');
    expect((await request(app).get('/api/admin/nfc/chips').set(none.auth)).status).toBe(403);
  });
});

describe('Recherche et transactions NFC', () => {
  it('recherche par identifiant partiel, nom ou téléphone ; filtre par statut', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await client('CLIENT', 'Jonathan', 'Kasongo');
    const b = await client('CLIENT', 'Grâce', 'Mbuyi');
    await register(auth, a.id, '04A23B1C');
    const other = (await register(auth, b.id, 'A1B2C3D4')).body as NfcChipDto;
    await request(app)
      .post(`/api/admin/nfc/chips/${other.id}/status`)
      .set(auth)
      .send({ action: 'SUSPEND', reason: 'Demande du client' });

    const search = async (query: Record<string, string>) =>
      (
        (await request(app).get('/api/admin/nfc/chips').query(query).set(auth))
          .body as NfcChipListResponse
      ).items.map((c) => c.uid);
    expect(await search({ q: '3b:1c' })).toEqual(['04A23B1C']);
    expect(await search({ q: 'mbuyi' })).toEqual(['A1B2C3D4']);
    expect(await search({ status: 'SUSPENDED' })).toEqual(['A1B2C3D4']);
  });

  it('historique des transactions et des frais : vide tant que le moteur de paiement n’existe pas', async () => {
    const { auth } = await loginAs('Finance');
    const a = await client();
    const merchant = await client('MERCHANT');
    const ops = await loginAs('Opérations');
    const chip = (await register(ops.auth, a.id, '04A23B1C')).body as NfcChipDto;

    const empty = await request(app).get('/api/admin/nfc/transactions').set(auth);
    expect(empty.body).toEqual({ items: [], page: 1, pageSize: 20, total: 0, feeTotals: [] });

    // Table prête : une ligne écrite par le futur moteur de paiement s'affiche
    await db.nfcTransaction.createMany({
      data: [
        {
          chipId: chip.id,
          accountId: a.id,
          merchantId: merchant.id,
          amount: '25000',
          currency: 'CDF',
          fee: '250',
          feePayer: 'MERCHANT',
          status: 'SUCCEEDED',
        },
        {
          chipId: chip.id,
          accountId: a.id,
          amount: '9000',
          currency: 'CDF',
          fee: '0',
          feePayer: 'MERCHANT',
          status: 'FAILED',
          failureReason: 'Solde insuffisant',
        },
      ],
    });
    const all = await request(app).get('/api/admin/nfc/transactions').set(auth);
    expect(all.body.total).toBe(2);
    expect(all.body.feeTotals).toEqual([{ currency: 'CDF', total: '250' }]);
    const fees = await request(app)
      .get('/api/admin/nfc/transactions')
      .query({ withFees: 'true' })
      .set(auth);
    expect(fees.body.items).toHaveLength(1);
    expect(fees.body.items[0]).toMatchObject({
      amount: '25000',
      fee: '250',
      feePayer: 'MERCHANT',
      status: 'SUCCEEDED',
      account: { displayName: 'Doe John' },
      chip: { uid: '04A23B1C' },
    });
  });
});

describe('Frais du paiement NFC (Taux & Frais)', () => {
  it('opération « Paiement NFC » dans chaque devise ; payeur client ou marchand, journalisé', async () => {
    const { auth } = await loginAs('Super Admin');
    const settings = await request(app).get('/api/admin/settings').set(auth);
    const nfcFees = settings.body.fees.filter(
      (f: { operation: string }) => f.operation === 'NFC_PAYMENT',
    );
    expect(nfcFees).toHaveLength(2);
    expect(nfcFees[0]).toMatchObject({ payer: 'MERCHANT', tiers: [] });

    const save = (payer: string, operation = 'NFC_PAYMENT') =>
      request(app)
        .put('/api/admin/settings/fees')
        .set(auth)
        .send({
          currency: 'CDF',
          fees: [{ operation, payer, tiers: [{ from: '0', type: 'PERCENT', value: '1' }] }],
        });
    expect((await save('CLIENT')).status).toBe(200);
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: 'FEES_UPDATED', targetId: 'NFC_PAYMENT:CDF' },
    });
    expect(log.detail).toBe('à définir → 0 : 1 % · Payé par : Marchand → Client');

    // Payeur fixé pour les autres opérations ; « Expéditeur » refusé pour le NFC
    expect((await save('CLIENT', 'P2P_TRANSFER')).body.error.code).toBe('FEE_PAYER_LOCKED');
    expect((await save('SENDER')).body.error.code).toBe('FEE_PAYER_LOCKED');
  });
});
