import type {
  KycQueueResponse,
  KycSubmissionDto,
  SpaceKycDto,
  SpaceLoginResponse,
} from '../src/domain';
import type { AccountType } from '@prisma/client';
import request from 'supertest';
import { hashPassword } from '../src/lib/crypto';
import { disconnectPrisma } from '../src/lib/prisma';
import { app, auditCount, db, loginAs, resetDb } from './helpers';

beforeEach(resetDb);
afterAll(disconnectPrisma);

/** Petite image PNG valide, gonflée pour dépasser la limite JSON ordinaire (100 Ko). */
function png(size = 120_000): string {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(size, 7),
  ]).toString('base64');
}
const doc = (kind: string) => ({ kind, mimeType: 'image/png', data: png() });
const CLIENT_DOCS = ['ID_FRONT', 'ID_BACK', 'SELFIE'].map(doc);
const FULL_CHECKLIST = {
  photosReadable: true,
  nameMatches: true,
  idValid: true,
  selfieMatches: true,
};

let phoneSeq = 0;
function account(type: AccountType = 'CLIENT', kycLevel = 0) {
  phoneSeq += 1;
  return db.account.create({
    data: {
      type,
      firstName: 'Grâce',
      lastName: 'Mbuyi',
      businessName: type === 'MERCHANT' ? 'Boutique Mbuyi' : null,
      phone: `+24382${String(1000000 + phoneSeq).slice(-7)}`,
      kycLevel,
    },
  });
}

function deposit(auth: Record<string, string>, accountId: string, body: object) {
  return request(app).post(`/api/admin/accounts/${accountId}/kyc`).set(auth).send(body);
}

describe('Dépôt d’un dossier KYC (D36)', () => {
  it('dépose un dossier client : en attente, file d’attente, pastille du menu, journal', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await account();
    const res = await deposit(auth, a.id, {
      requestedLevel: 1,
      idType: 'VOTER_CARD',
      idNumber: '1234-5678 4821',
      documents: CLIENT_DOCS,
    });
    expect(res.status).toBe(201);
    const s = res.body as KycSubmissionDto;
    expect(s).toMatchObject({
      status: 'PENDING',
      profile: 'CLIENT',
      requestedLevel: 1,
      requestLabel: 'niveau 1 demandé',
      idTypeLabel: "Carte d'électeur",
      idNumberMasked: '•••• 4821',
    });
    expect(s.documents.map((d) => d.kind).sort()).toEqual(['ID_BACK', 'ID_FRONT', 'SELFIE']);
    expect((await request(app).get(s.documents[0]!.url)).status).toBe(200);
    // Numéro chiffré en base, jamais en clair
    const stored = await db.kycSubmission.findUniqueOrThrow({ where: { id: s.id } });
    expect(stored.idNumberEncrypted).not.toContain('4821');

    const queue = (await request(app).get('/api/admin/kyc').set(auth)).body as KycQueueResponse;
    expect(queue.items.map((i) => i.id)).toEqual([s.id]);
    expect(queue.counts).toEqual({ CLIENT: 1, AGENT: 0, MERCHANT: 0 });
    expect((await request(app).get('/api/admin/me').set(auth)).body.counters.kycPending).toBe(1);
    expect(await auditCount({ action: 'KYC_SUBMITTED' })).toBe(1);
  });

  it('documents manquants, RCCM pour un marchand, niveau impossible, dossier déjà en attente', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await account();
    const missing = await deposit(auth, a.id, {
      requestedLevel: 1,
      idType: 'PASSPORT',
      idNumber: 'OP1234567',
      documents: [doc('ID_FRONT'), doc('ID_BACK')],
    });
    expect(missing.body.error).toMatchObject({
      code: 'KYC_DOCUMENTS_MISSING',
      message: 'Il manque : selfie.',
    });

    const merchant = await account('MERCHANT');
    const noRccm = await deposit(auth, merchant.id, {
      requestedLevel: 2,
      idType: 'PASSPORT',
      idNumber: 'OP1234567',
      documents: CLIENT_DOCS,
    });
    expect(noRccm.body.error.message).toBe('Il manque : rccm.');

    const agent = await account('AGENT');
    const level1 = await deposit(auth, agent.id, {
      requestedLevel: 1,
      idType: 'PASSPORT',
      idNumber: 'OP1234567',
      documents: CLIENT_DOCS,
    });
    expect(level1.body.error.code).toBe('KYC_LEVEL_INVALID');

    const level2 = await account('CLIENT', 2);
    expect(
      (
        await deposit(auth, level2.id, {
          requestedLevel: 1,
          idType: 'PASSPORT',
          idNumber: 'OP1234567',
          documents: CLIENT_DOCS,
        })
      ).body.error.code,
    ).toBe('KYC_LEVEL_INVALID');

    const ok = {
      requestedLevel: 2,
      idType: 'PASSPORT',
      idNumber: 'OP1234567',
      documents: CLIENT_DOCS,
    };
    expect((await deposit(auth, a.id, ok)).status).toBe(201);
    const again = await deposit(auth, a.id, ok);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('KYC_ALREADY_PENDING');
  });

  it('refuse un faux fichier image', async () => {
    const { auth } = await loginAs('Conformité');
    const a = await account();
    const res = await deposit(auth, a.id, {
      requestedLevel: 1,
      idType: 'PASSPORT',
      idNumber: 'OP1234567',
      documents: [
        doc('ID_FRONT'),
        doc('ID_BACK'),
        {
          kind: 'SELFIE',
          mimeType: 'image/jpeg',
          data: Buffer.from('pas une image').toString('base64'),
        },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('KYC_DOCUMENT_INVALID');
    expect(await db.kycSubmission.count()).toBe(0);
  });
});

describe('Examen d’un dossier', () => {
  async function pending(level = 1) {
    const { auth } = await loginAs('Conformité');
    const a = await account();
    const res = await deposit(auth, a.id, {
      requestedLevel: level,
      idType: 'VOTER_CARD',
      idNumber: '12345678',
      documents: CLIENT_DOCS,
    });
    return { auth, accountId: a.id, id: (res.body as KycSubmissionDto).id };
  }

  it('valider exige tous les points de contrôle ; le compte passe au niveau demandé', async () => {
    const { auth, accountId, id } = await pending(2);
    const incomplete = await request(app)
      .post(`/api/admin/kyc/${id}/approve`)
      .set(auth)
      .send({ checklist: { ...FULL_CHECKLIST, selfieMatches: false } });
    expect(incomplete.status).toBe(400);
    expect(incomplete.body.error.code).toBe('KYC_CHECKLIST_INCOMPLETE');

    await request(app)
      .post(`/api/admin/kyc/${id}/approve`)
      .set(auth)
      .send({ checklist: FULL_CHECKLIST })
      .expect(204);
    expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).kycLevel).toBe(2);
    const s = (await request(app).get(`/api/admin/kyc/${id}`).set(auth)).body as KycSubmissionDto;
    expect(s).toMatchObject({ status: 'APPROVED', checklist: FULL_CHECKLIST });
    expect(s.reviewedBy).not.toBeNull();
    expect(s.history[0]).toMatchObject({
      action: 'KYC_APPROVED',
      detail: 'Niveau 2 validé (niveau 0 → 2)',
    });

    const twice = await request(app)
      .post(`/api/admin/kyc/${id}/approve`)
      .set(auth)
      .send({ checklist: FULL_CHECKLIST });
    expect(twice.body.error.code).toBe('KYC_NOT_PENDING');
  });

  it('complément demandé (motif obligatoire), puis dépôt du complément qui remplace un document', async () => {
    const { auth, accountId, id } = await pending();
    const noReason = await request(app)
      .post(`/api/admin/kyc/${id}/request-info`)
      .set(auth)
      .send({});
    expect(noReason.status).toBe(400);
    await request(app)
      .post(`/api/admin/kyc/${id}/request-info`)
      .set(auth)
      .send({ reason: 'SELFIE_MISMATCH' })
      .expect(204);
    const before = (await request(app).get(`/api/admin/kyc/${id}`).set(auth))
      .body as KycSubmissionDto;
    expect(before).toMatchObject({ status: 'INFO_REQUESTED', reasonLabel: 'Selfie non conforme' });
    const oldSelfie = before.documents.find((d) => d.kind === 'SELFIE')!.id;
    const oldFront = before.documents.find((d) => d.kind === 'ID_FRONT')!.id;

    // Le complément ne fournit que le selfie : les autres documents restent
    const res = await deposit(auth, accountId, {
      requestedLevel: 1,
      idType: 'VOTER_CARD',
      idNumber: '12345678',
      documents: [doc('SELFIE')],
    });
    expect(res.status).toBe(201);
    const after = res.body as KycSubmissionDto;
    expect(after.id).toBe(id);
    expect(after).toMatchObject({ status: 'PENDING', reason: null });
    expect(after.documents).toHaveLength(3);
    expect(after.documents.find((d) => d.kind === 'SELFIE')!.id).not.toBe(oldSelfie);
    expect(after.documents.find((d) => d.kind === 'ID_FRONT')!.id).toBe(oldFront);
    expect(await auditCount({ action: 'KYC_RESUBMITTED' })).toBe(1);
  });

  it('refuser : motif obligatoire ; seuls les rôles « valider » décident', async () => {
    const { id } = await pending();
    const ops = await loginAs('Opérations');
    const forbidden = await request(app)
      .post(`/api/admin/kyc/${id}/reject`)
      .set(ops.auth)
      .send({ reason: 'EXPIRED_ID' });
    expect(forbidden.status).toBe(403);
    expect((await request(app).get(`/api/admin/kyc/${id}`).set(ops.auth)).status).toBe(200);

    const conf = await loginAs('Conformité');
    await request(app)
      .post(`/api/admin/kyc/${id}/reject`)
      .set(conf.auth)
      .send({ reason: 'EXPIRED_ID' })
      .expect(204);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'KYC_REJECTED' } });
    expect(log.detail).toBe('Motif : Pièce expirée');
    const queue = (
      await request(app).get('/api/admin/kyc').query({ status: 'REJECTED' }).set(conf.auth)
    ).body as KycQueueResponse;
    expect(queue.total).toBe(1);
  });

  it('Finance ne voit pas la validation KYC', async () => {
    const { auth } = await loginAs('Finance');
    expect((await request(app).get('/api/admin/kyc').set(auth)).status).toBe(403);
  });
});

describe('Dépôt par le titulaire depuis son espace (D52)', () => {
  const PIN = '482915';
  const DOSSIER = {
    requestedLevel: 2,
    idType: 'VOTER_CARD',
    idNumber: '1234 5678 4821',
    documents: CLIENT_DOCS,
  };

  /** Client inscrit en ligne (sans date de naissance), connecté à son espace. */
  async function holder(kycLevel = 0, birthDate: Date | null = null) {
    const a = await account('CLIENT', kycLevel);
    await db.account.update({
      where: { id: a.id },
      data: { pinHash: await hashPassword(PIN), activatedAt: new Date(), birthDate },
    });
    const res = await request(app).post('/api/me/auth/login').send({ phone: a.phone, pin: PIN });
    expect(res.status).toBe(200);
    const auth = { Authorization: `Bearer ${(res.body as SpaceLoginResponse).accessToken}` };
    return { account: a, auth };
  }

  it('dépose son dossier : date de naissance exigée puis enregistrée, dossier en attente dans la console', async () => {
    const { account: a, auth } = await holder();
    const view = (await request(app).get('/api/me/kyc').set(auth)).body as SpaceKycDto;
    expect(view).toEqual({
      kycLevel: 0,
      levels: [1, 2],
      requiredDocuments: ['ID_FRONT', 'ID_BACK', 'SELFIE'],
      birthDateRequired: true,
      canSubmit: true,
      submission: null,
    });

    const noBirth = await request(app).post('/api/me/kyc').set(auth).send(DOSSIER);
    expect(noBirth.status).toBe(400);
    expect(noBirth.body.error.code).toBe('KYC_BIRTH_DATE_REQUIRED');

    const res = await request(app)
      .post('/api/me/kyc')
      .set(auth)
      .send({ ...DOSSIER, birthDate: '1994-05-12' });
    expect(res.status).toBe(201);
    const after = res.body as SpaceKycDto;
    expect(after).toMatchObject({ birthDateRequired: false, canSubmit: false });
    expect(after.submission).toMatchObject({
      status: 'PENDING',
      requestedLevel: 2,
      idTypeLabel: "Carte d'électeur",
      idNumberMasked: '•••• 4821',
      reason: null,
    });
    expect(after.submission!.documents.map((d) => d.kind)).toEqual([
      'ID_FRONT',
      'ID_BACK',
      'SELFIE',
    ]);
    // Jamais de photo ni de numéro complet dans l'espace
    expect(JSON.stringify(after)).not.toContain('http');
    expect(JSON.stringify(after)).not.toContain('12345678');
    const stored = await db.account.findUniqueOrThrow({ where: { id: a.id } });
    expect(stored.birthDate?.toISOString().slice(0, 10)).toBe('1994-05-12');

    // Dossier en attente : pas de second dépôt
    const again = await request(app)
      .post('/api/me/kyc')
      .set(auth)
      .send({ ...DOSSIER, birthDate: '1994-05-12' });
    expect(again.body.error.code).toBe('KYC_ALREADY_PENDING');

    // Dans la console : file d'attente, journal « déposé par le titulaire » sans auteur
    const { auth: admin } = await loginAs('Conformité');
    const queue = (await request(app).get('/api/admin/kyc').set(admin)).body as KycQueueResponse;
    expect(queue.items.map((i) => i.id)).toEqual([after.submission!.id]);
    const detail = (await request(app).get(`/api/admin/kyc/${after.submission!.id}`).set(admin))
      .body as KycSubmissionDto;
    expect(detail.history[0]).toMatchObject({ action: 'KYC_SELF_SUBMITTED', author: null });
    expect(detail.history[0]!.detail).toContain('Date de naissance déclarée : 1994-05-12');
    expect(await auditCount({ action: 'KYC_SELF_SUBMITTED' })).toBe(1);
  });

  it('complément demandé : motif visible, seules les photos à remplacer sont envoyées', async () => {
    const { auth } = await holder(1, new Date('1990-01-01'));
    const first = await request(app).post('/api/me/kyc').set(auth).send(DOSSIER);
    expect(first.status).toBe(201);
    const id = (first.body as SpaceKycDto).submission!.id;
    const { auth: admin } = await loginAs('Conformité');
    await request(app)
      .post(`/api/admin/kyc/${id}/request-info`)
      .set(admin)
      .send({ reason: 'SELFIE_MISMATCH' })
      .expect(204);
    const view = (await request(app).get('/api/me/kyc').set(auth)).body as SpaceKycDto;
    expect(view).toMatchObject({ levels: [2], birthDateRequired: false, canSubmit: true });
    expect(view.submission).toMatchObject({
      status: 'INFO_REQUESTED',
      reason: 'SELFIE_MISMATCH',
      reasonLabel: 'Selfie non conforme',
    });

    const res = await request(app)
      .post('/api/me/kyc')
      .set(auth)
      .send({ ...DOSSIER, documents: [doc('SELFIE')] });
    expect(res.status).toBe(201);
    expect((res.body as SpaceKycDto).submission).toMatchObject({ id, status: 'PENDING' });
    expect(await auditCount({ action: 'KYC_SELF_RESUBMITTED' })).toBe(1);
  });

  it('niveau maximal atteint : plus de dépôt possible', async () => {
    const { auth } = await holder(2, new Date('1990-01-01'));
    const view = (await request(app).get('/api/me/kyc').set(auth)).body as SpaceKycDto;
    expect(view).toMatchObject({ kycLevel: 2, levels: [], canSubmit: false });
    const res = await request(app).post('/api/me/kyc').set(auth).send(DOSSIER);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('KYC_LEVEL_INVALID');
    expect((await request(app).get('/api/me/kyc')).status).toBe(401);
  });
});
