import type { AccountDetailDto, AccountListResponse } from '../src/domain';
import type { AccountType } from '@prisma/client';
import request from 'supertest';
import { encrypt } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

let phoneSeq = 0;
async function account(
  data: Partial<{
    type: AccountType;
    firstName: string;
    lastName: string;
    businessName: string;
    email: string;
    status: 'ACTIVE' | 'BLOCKED';
    kycLevel: number;
    createdAt: Date;
    phone: string;
  }> = {},
) {
  phoneSeq += 1;
  return db.account.create({
    data: {
      type: data.type ?? 'CLIENT',
      firstName: data.firstName ?? 'Grâce',
      lastName: data.lastName ?? 'Mbuyi',
      businessName: data.businessName,
      email: data.email,
      phone: data.phone ?? `+24381${String(1000000 + phoneSeq).slice(-7)}`,
      status: data.status ?? 'ACTIVE',
      kycLevel: data.kycLevel ?? 0,
      createdAt: data.createdAt,
    },
  });
}

async function list(auth: Record<string, string>, query: Record<string, string | number> = {}) {
  const res = await request(app).get('/api/admin/accounts').query(query).set(auth);
  expect(res.status).toBe(200);
  return res.body as AccountListResponse;
}

describe('liste des comptes', () => {
  it('filtre par type, statut, niveau, ancienneté et recherche ; compteurs des onglets', async () => {
    const { auth } = await loginAs('Support');
    await account({
      firstName: 'Jonathan',
      lastName: 'Kasongo',
      email: 'j.kasongo@mail.cd',
      kycLevel: 2,
    });
    await account({
      firstName: 'Didier',
      lastName: 'Mukendi',
      status: 'BLOCKED',
      kycLevel: 1,
      phone: '+243970001122',
    });
    await account({ firstName: 'Ancien', lastName: 'Client', createdAt: new Date('2026-01-01') });
    await account({ type: 'AGENT', firstName: 'Patrick', lastName: 'Ilunga' });
    await account({ type: 'MERCHANT', businessName: 'Pharmacie Lumière', firstName: undefined });

    const all = await list(auth);
    expect(all.total).toBe(3);
    expect(all.counts).toEqual({ CLIENT: 3, AGENT: 1, MERCHANT: 1 });
    expect(all.items[0]).toMatchObject({ displayName: 'Didier Mukendi', status: 'BLOCKED' });

    expect((await list(auth, { status: 'BLOCKED' })).items.map((i) => i.displayName)).toEqual([
      'Didier Mukendi',
    ]);
    expect((await list(auth, { kycLevel: 2 })).items.map((i) => i.displayName)).toEqual([
      'Jonathan Kasongo',
    ]);
    expect((await list(auth, { since: '30' })).total).toBe(2);
    expect((await list(auth, { q: 'jonathan kas' })).items).toHaveLength(1);
    expect((await list(auth, { q: 'mail.cd' })).items).toHaveLength(1);
    // Téléphone saisi au format national
    expect((await list(auth, { q: '097 000 11' })).items.map((i) => i.displayName)).toEqual([
      'Didier Mukendi',
    ]);
    const merchants = await list(auth, { type: 'MERCHANT' });
    expect(merchants.items[0]!.displayName).toBe('Pharmacie Lumière');

    const page2 = await list(auth, { pageSize: 2, page: 2 });
    expect(page2.items).toHaveLength(1);
    expect(page2.total).toBe(3);
  });

  it('signale un dossier KYC en attente', async () => {
    const { auth } = await loginAs('Support');
    const a = await account();
    await db.kycSubmission.create({
      data: {
        accountId: a.id,
        profile: 'CLIENT',
        requestedLevel: 1,
        idType: 'VOTER_CARD',
        idNumberEncrypted: encrypt('123456784821'),
        idLast4: '4821',
        checklist: {},
      },
    });
    expect((await list(auth)).items[0]!.kycPending).toBe(true);
  });

  it('exige « Comptes : voir »', async () => {
    const role = await db.role.create({ data: { name: 'Sans comptes' } });
    expect(role).toBeTruthy();
    const { auth } = await loginAs('Sans comptes');
    const res = await request(app).get('/api/admin/accounts').set(auth);
    expect(res.status).toBe(403);
  });

  it('exporte en CSV avec les filtres et journalise l’export', async () => {
    const { auth } = await loginAs('Opérations');
    await account({ firstName: 'Jonathan', lastName: 'Kasongo', phone: '+243814452010' });
    await account({ type: 'AGENT', firstName: 'Patrick', lastName: 'Ilunga' });
    const res = await request(app)
      .get('/api/admin/accounts/export.csv')
      .query({ type: 'CLIENT' })
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/comptes-client-\d{4}-\d{2}-\d{2}\.csv/);
    expect(res.text).toContain('Jonathan Kasongo');
    expect(res.text).toContain("'+243 81 445 2010");
    expect(res.text).not.toContain('Ilunga');
    expect(await auditCount({ action: 'ACCOUNTS_EXPORTED' })).toBe(1);
  });
});

describe('création d’un compte', () => {
  it('normalise le téléphone, impose un nouveau PIN et journalise', async () => {
    const { auth, admin } = await loginAs('Opérations');
    const res = await request(app).post('/api/admin/accounts').set(auth).send({
      type: 'AGENT',
      firstName: 'Patrick',
      lastName: 'Ilunga',
      phone: '081 234 5678',
      email: '',
      birthDate: '1990-05-14',
      commune: 'Gombe',
      city: 'Kinshasa',
    });
    expect(res.status).toBe(201);
    const saved = await db.account.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(saved).toMatchObject({
      type: 'AGENT',
      phone: '+243812345678',
      email: null,
      kycLevel: 0,
      status: 'ACTIVE',
      pinResetRequired: true,
      createdById: admin.id,
    });
    expect(await auditCount({ action: 'ACCOUNT_CREATED' })).toBe(1);

    const again = await request(app)
      .post('/api/admin/accounts')
      .set(auth)
      .send({ type: 'CLIENT', firstName: 'A', lastName: 'B', phone: '+243 81 234 5678' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PHONE_ALREADY_USED');
  });

  it('refuse un numéro invalide et une raison sociale manquante', async () => {
    const { auth } = await loginAs('Opérations');
    const res = await request(app)
      .post('/api/admin/accounts')
      .set(auth)
      .send({ type: 'MERCHANT', phone: '+33612345678' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['businessName', 'phone']);
  });

  it('exige « Comptes : modifier »', async () => {
    const { auth } = await loginAs('Support');
    const res = await request(app)
      .post('/api/admin/accounts')
      .set(auth)
      .send({ type: 'CLIENT', firstName: 'A', lastName: 'B', phone: '0812345678' });
    expect(res.status).toBe(403);
  });
});

describe('fiche d’un compte', () => {
  it('bloque (motif obligatoire), débloque, réinitialise le PIN et ajoute une note', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await account({ kycLevel: 1 });
    const url = `/api/admin/accounts/${a.id}`;

    expect((await request(app).post(`${url}/block`).set(auth).send({})).status).toBe(400);
    expect(
      (await request(app).post(`${url}/block`).set(auth).send({ reason: 'Fraude suspectée' }))
        .status,
    ).toBe(204);
    const again = await request(app)
      .post(`${url}/block`)
      .set(auth)
      .send({ reason: 'Encore une fois' });
    expect(again.body.error.code).toBe('ACCOUNT_ALREADY_BLOCKED');

    let detail = (await request(app).get(url).set(auth)).body as AccountDetailDto;
    expect(detail).toMatchObject({ status: 'BLOCKED', blockReason: 'Fraude suspectée' });

    expect((await request(app).post(`${url}/unblock`).set(auth).send({})).status).toBe(204);
    expect((await request(app).post(`${url}/unblock`).set(auth).send({})).body.error.code).toBe(
      'ACCOUNT_NOT_BLOCKED',
    );

    await db.account.update({ where: { id: a.id }, data: { pinHash: 'x' } });
    expect(
      (
        await request(app)
          .post(`${url}/reset-pin`)
          .set(auth)
          .send({ reason: 'À la demande du client' })
      ).status,
    ).toBe(204);
    expect(await db.account.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
      pinHash: null,
      pinResetRequired: true,
    });

    const note = await request(app)
      .post(`${url}/notes`)
      .set(auth)
      .send({ body: '  Appelé ce jour.  ' });
    expect(note.status).toBe(201);
    expect(note.body.body).toBe('Appelé ce jour.');
    expect((await request(app).post(`${url}/notes`).set(auth).send({ body: ' ' })).status).toBe(
      400,
    );

    detail = (await request(app).get(url).set(auth)).body as AccountDetailDto;
    expect(detail.status).toBe('ACTIVE');
    expect(detail.blockReason).toBeNull();
    expect(detail.notes.map((n) => n.body)).toEqual(['Appelé ce jour.']);
    expect(detail.history.map((h) => h.action)).toEqual([
      'ACCOUNT_NOTE_ADDED',
      'ACCOUNT_PIN_RESET',
      'ACCOUNT_UNBLOCKED',
      'ACCOUNT_BLOCKED',
    ]);
    expect(detail.history[1]!.detail).toBe('À la demande du client');
    expect((await request(app).get(`${url}/notes`).set(auth)).body).toHaveLength(1);
  });

  it('lecture seule : « Comptes : voir » ne permet ni de bloquer ni d’écrire une note', async () => {
    const { auth } = await loginAs('Finance');
    const a = await account();
    expect((await request(app).get(`/api/admin/accounts/${a.id}`).set(auth)).status).toBe(200);
    for (const path of ['block', 'unblock', 'reset-pin', 'notes']) {
      const res = await request(app)
        .post(`/api/admin/accounts/${a.id}/${path}`)
        .set(auth)
        .send({ reason: 'Motif valable', body: 'x' });
      expect(res.status).toBe(403);
    }
  });

  it('plafonds du niveau et KYC validé ; documents réservés à « Validation KYC : voir »', async () => {
    const a = await account({ kycLevel: 2 });
    const reviewer = await loginAs('Conformité');
    await db.kycLevelLimit.update({
      where: { level_currency: { level: 2, currency: 'CDF' } },
      data: { perDay: '5000000' },
    });
    await db.kycSubmission.create({
      data: {
        accountId: a.id,
        profile: 'CLIENT',
        requestedLevel: 2,
        status: 'APPROVED',
        idType: 'VOTER_CARD',
        idNumberEncrypted: encrypt('123456784821'),
        idLast4: '4821',
        checklist: {},
        reviewedById: reviewer.admin.id,
        reviewedAt: new Date(),
        documents: {
          create: [
            {
              kind: 'ID_FRONT',
              storageKey: `kyc/${a.id}/recto.jpg`,
              mimeType: 'image/jpeg',
              size: 10,
            },
          ],
        },
      },
    });

    const withKyc = (await request(app).get(`/api/admin/accounts/${a.id}`).set(reviewer.auth))
      .body as AccountDetailDto;
    expect(withKyc.kyc).toMatchObject({
      level: 2,
      idTypeLabel: "Carte d'électeur",
      idNumberMasked: '•••• 4821',
    });
    expect(withKyc.kyc!.documents![0]!.url).toMatch(/^\/api\/files\/kyc\/.+signature=/);
    const cdf = withKyc.limits.find((l) => l.currency === 'CDF')!;
    expect(Number(cdf.perDay)).toBe(5000000);

    const finance = await loginAs('Finance');
    const noKyc = (await request(app).get(`/api/admin/accounts/${a.id}`).set(finance.auth))
      .body as AccountDetailDto;
    expect(noKyc.kyc!.documents).toBeNull();
  });

  it('liste tous les dossiers KYC du compte, du plus récent au plus ancien (D37)', async () => {
    const a = await account({ kycLevel: 1 });
    const reviewer = await loginAs('Conformité');
    const base = {
      accountId: a.id,
      profile: 'CLIENT' as const,
      idType: 'VOTER_CARD' as const,
      idNumberEncrypted: encrypt('123456784821'),
      idLast4: '4821',
      checklist: {},
    };
    await db.kycSubmission.create({
      data: {
        ...base,
        requestedLevel: 1,
        status: 'REJECTED',
        reason: 'ILLEGIBLE_PHOTO',
        reviewedById: reviewer.admin.id,
        reviewedAt: new Date('2026-11-20T10:00:00Z'),
        createdAt: new Date('2026-11-19T10:00:00Z'),
      },
    });
    await db.kycSubmission.create({
      data: {
        ...base,
        requestedLevel: 1,
        status: 'APPROVED',
        reviewedById: reviewer.admin.id,
        reviewedAt: new Date('2026-11-22T10:00:00Z'),
        createdAt: new Date('2026-11-21T10:00:00Z'),
      },
    });
    const open = await db.kycSubmission.create({
      data: { ...base, requestedLevel: 2, createdAt: new Date('2026-12-01T10:00:00Z') },
    });

    const { auth } = await loginAs('Support');
    const detail = (await request(app).get(`/api/admin/accounts/${a.id}`).set(auth))
      .body as AccountDetailDto;
    expect(detail.kycSubmissions.map((s) => [s.status, s.requestedLevel])).toEqual([
      ['PENDING', 2],
      ['APPROVED', 1],
      ['REJECTED', 1],
    ]);
    expect(detail.kycSubmissions[0]).toMatchObject({
      id: open.id,
      requestLabel: 'niveau 2 demandé',
      submittedAt: '2026-12-01T10:00:00.000Z',
      reviewedAt: null,
      reviewedBy: null,
      reasonLabel: null,
    });
    expect(detail.kycSubmissions[2]).toMatchObject({
      reasonLabel: 'Photo illisible',
      reviewedAt: '2026-11-20T10:00:00.000Z',
    });
    expect(detail.kycSubmissions[2]!.reviewedBy).toBeTruthy();
  });

  it('404 pour un compte inconnu', async () => {
    const { auth } = await loginAs('Support');
    const res = await request(app)
      .get('/api/admin/accounts/00000000-0000-0000-0000-000000000000')
      .set(auth);
    expect(res.status).toBe(404);
  });
});

describe('photo du compte (D33)', () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 2),
  ]);

  async function withApprovedSelfie(reviewerId: string) {
    const a = await account({ kycLevel: 1 });
    await db.kycSubmission.create({
      data: {
        accountId: a.id,
        profile: 'CLIENT',
        requestedLevel: 1,
        status: 'APPROVED',
        idType: 'PASSPORT',
        idNumberEncrypted: encrypt('AB1234567'),
        idLast4: '4567',
        checklist: {},
        reviewedById: reviewerId,
        reviewedAt: new Date(),
        documents: {
          create: [
            {
              kind: 'SELFIE',
              storageKey: `kyc/${a.id}/selfie.jpg`,
              mimeType: 'image/jpeg',
              size: 10,
            },
          ],
        },
      },
    });
    return a;
  }

  it('selfie KYC par défaut, remplacé par une photo téléversée, puis retiré ; journalisé', async () => {
    const { admin, auth } = await loginAs('Conformité');
    const a = await withApprovedSelfie(admin.id);
    const url = `/api/admin/accounts/${a.id}`;
    const photo = async () =>
      ((await request(app).get(url).set(auth)).body as AccountDetailDto).photo;

    expect(await photo()).toEqual({
      url: expect.stringMatching(/^\/api\/files\/kyc\/.+\/selfie\.jpg\?.*signature=/),
      source: 'KYC',
    });

    const up = await request(app)
      .put(`${url}/photo`)
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(204);
    const uploaded = await photo();
    expect(uploaded).toEqual({
      url: expect.stringMatching(/^\/api\/files\/comptes\/photos\/.+\.png\?.*signature=/),
      source: 'UPLOAD',
    });
    const file = await request(app).get(uploaded!.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');

    await request(app).delete(`${url}/photo`).set(auth).expect(204);
    expect((await photo())?.source).toBe('KYC');
    const details = (
      await db.auditLog.findMany({
        where: { action: 'ACCOUNT_PHOTO_UPDATED', targetId: a.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((l) => l.detail);
    expect(details).toEqual(['Photo ajoutée', 'Photo retirée']);
  });

  it('liste : photo téléversée, sinon selfie validé, sinon rien ; selfie masqué sans « KYC : voir »', async () => {
    const { admin, auth } = await loginAs('Conformité');
    const withSelfie = await withApprovedSelfie(admin.id);
    const uploaded = await account({ firstName: 'Avec', lastName: 'Photo' });
    await request(app)
      .put(`/api/admin/accounts/${uploaded.id}/photo`)
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(204);
    const none = await account({ firstName: 'Sans', lastName: 'Photo' });

    const photoOf = (items: AccountListResponse['items'], id: string) =>
      items.find((i) => i.id === id)!.photoUrl;
    const items = (await list(auth)).items;
    expect(photoOf(items, withSelfie.id)).toMatch(/\/selfie\.jpg\?.*signature=/);
    expect(photoOf(items, uploaded.id)).toMatch(/\/comptes\/photos\/.+\.png\?.*signature=/);
    expect(photoOf(items, none.id)).toBeNull();

    const finance = await loginAs('Finance');
    const financeItems = (await list(finance.auth)).items;
    expect(photoOf(financeItems, withSelfie.id)).toBeNull();
    expect(photoOf(financeItems, uploaded.id)).not.toBeNull();
  });

  it('marchand : logo téléversé seulement, jamais le selfie du gérant ; journal « Logo » (D40)', async () => {
    const { admin, auth } = await loginAs('Conformité');
    const shop = await account({ type: 'MERCHANT', businessName: 'Pharmacie Lumière' });
    await db.kycSubmission.create({
      data: {
        accountId: shop.id,
        profile: 'MERCHANT',
        requestedLevel: 2,
        status: 'APPROVED',
        idType: 'PASSPORT',
        idNumberEncrypted: encrypt('AB1234567'),
        idLast4: '4567',
        checklist: {},
        reviewedById: admin.id,
        reviewedAt: new Date(),
        documents: {
          create: [
            {
              kind: 'SELFIE',
              storageKey: `kyc/${shop.id}/selfie.jpg`,
              mimeType: 'image/jpeg',
              size: 10,
            },
          ],
        },
      },
    });
    const url = `/api/admin/accounts/${shop.id}`;
    const detail = async () => (await request(app).get(url).set(auth)).body as AccountDetailDto;
    const row = async () =>
      (await list(auth, { type: 'MERCHANT' })).items.find((i) => i.id === shop.id)!;
    expect((await detail()).photo).toBeNull();
    expect((await row()).photoUrl).toBeNull();

    await request(app)
      .put(`${url}/photo`)
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(204);
    expect((await detail()).photo?.source).toBe('UPLOAD');
    expect((await row()).photoUrl).toMatch(/\/comptes\/photos\/.+\.png\?.*signature=/);
    await request(app)
      .put(`${url}/photo`)
      .set(auth)
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(204);
    await request(app).delete(`${url}/photo`).set(auth).expect(204);
    expect((await detail()).photo).toBeNull();
    const details = (
      await db.auditLog.findMany({
        where: { action: 'ACCOUNT_PHOTO_UPDATED', targetId: shop.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((l) => l.detail);
    expect(details).toEqual(['Logo ajouté', 'Logo remplacé', 'Logo retiré']);
  });

  it('sans « Validation KYC : voir », pas de selfie : initiales', async () => {
    const reviewer = await loginAs('Conformité');
    const a = await withApprovedSelfie(reviewer.admin.id);
    const { auth } = await loginAs('Finance');
    const detail = (await request(app).get(`/api/admin/accounts/${a.id}`).set(auth))
      .body as AccountDetailDto;
    expect(detail.photo).toBeNull();
  });

  it('refuse un faux fichier, un SVG et un envoi sans « Comptes : modifier »', async () => {
    const { auth } = await loginAs('Opérations');
    const a = await account();
    const send = (type: string, body: Buffer, headers = auth) =>
      request(app)
        .put(`/api/admin/accounts/${a.id}/photo`)
        .set(headers)
        .set('Content-Type', type)
        .send(body);
    const fake = await send('image/jpeg', Buffer.from('pas une image'));
    expect(fake.status).toBe(400);
    expect(fake.body.error.code).toBe('ACCOUNT_PHOTO_INVALID');
    expect((await send('image/svg+xml', Buffer.from('<svg></svg>'))).status).toBe(400);
    const support = await loginAs('Support');
    expect((await send('image/png', PNG, support.auth)).status).toBe(403);
  });
});
