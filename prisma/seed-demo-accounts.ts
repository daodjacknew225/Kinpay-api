/**
 * Comptes FICTIFS pour les démonstrations (sprint 2) : clients, agents et marchands,
 * quelques dossiers KYC validés ou en attente, blocages et notes internes.
 * Idempotent : un numéro déjà présent n'est pas recréé.
 */
import type { AccountType, IdType, PrismaClient } from '@prisma/client';
import { deflateSync } from 'node:zlib';
import { accountDisplayName, formatPhone } from '../src/domain';
import { encrypt } from '../src/lib/crypto';
import { saveFile } from '../src/lib/storage';

interface DemoAccount {
  type: AccountType;
  firstName?: string;
  lastName?: string;
  businessName?: string;
  phone: string;
  email?: string;
  birthDate?: string;
  address?: string;
  commune: string;
  /** Inscrit il y a N jours. */
  daysAgo: number;
  kycLevel?: number;
  /** Dossier KYC en attente de décision (niveau demandé). */
  pendingLevel?: number;
  blockReason?: string;
  note?: string;
  /** Créé par l'équipe (agents, marchands) ; sinon depuis l'application mobile. */
  byStaff?: boolean;
  lastLoginDaysAgo?: number;
}

const ACCOUNTS: DemoAccount[] = [
  // Clients
  {
    type: 'CLIENT',
    firstName: 'Jonathan',
    lastName: 'Kasongo',
    phone: '+243814452010',
    email: 'j.kasongo@mail.cd',
    birthDate: '1991-03-14',
    address: 'Av. de la Libération 12',
    commune: 'Gombe',
    daysAgo: 82,
    kycLevel: 2,
    lastLoginDaysAgo: 0,
    note: 'Client fidèle, a signalé un SMS frauduleux en octobre.',
  },
  {
    type: 'CLIENT',
    firstName: 'Grâce',
    lastName: 'Mbuyi',
    phone: '+243812345678',
    commune: 'Bandalungwa',
    daysAgo: 8,
    pendingLevel: 1,
    lastLoginDaysAgo: 1,
  },
  {
    type: 'CLIENT',
    firstName: 'Sarah',
    lastName: 'Tshibanda',
    phone: '+243829087766',
    email: 's.tshibanda@mail.cd',
    commune: 'Lingwala',
    daysAgo: 5,
    pendingLevel: 2,
    lastLoginDaysAgo: 2,
  },
  {
    type: 'CLIENT',
    firstName: 'Didier',
    lastName: 'Mukendi',
    phone: '+243970001122',
    commune: 'Masina',
    daysAgo: 153,
    kycLevel: 1,
    blockReason: 'Opérations inhabituelles signalées par le support (3 réclamations).',
  },
  {
    type: 'CLIENT',
    firstName: 'Esther',
    lastName: 'Nzuzi',
    phone: '+243893216540',
    email: 'e.nzuzi@mail.cd',
    commune: 'Kintambo',
    daysAgo: 12,
    kycLevel: 0,
    lastLoginDaysAgo: 4,
  },
  {
    type: 'CLIENT',
    firstName: 'Christian',
    lastName: 'Banza',
    phone: '+243847761203',
    email: 'c.banza@mail.cd',
    birthDate: '1985-11-02',
    commune: 'Limete',
    daysAgo: 168,
    kycLevel: 2,
    lastLoginDaysAgo: 3,
  },
  {
    type: 'CLIENT',
    firstName: 'Ruth',
    lastName: 'Kabila',
    phone: '+243815550101',
    commune: 'Ngaliema',
    daysAgo: 2,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Patience',
    lastName: 'Mwamba',
    phone: '+243815550102',
    email: 'p.mwamba@mail.cd',
    commune: 'Lemba',
    daysAgo: 21,
    kycLevel: 1,
    lastLoginDaysAgo: 6,
  },
  {
    type: 'CLIENT',
    firstName: 'Héritier',
    lastName: 'Lukeba',
    phone: '+243815550103',
    commune: 'Kalamu',
    daysAgo: 40,
    kycLevel: 1,
  },
  {
    type: 'CLIENT',
    firstName: 'Merveille',
    lastName: 'Ngalula',
    phone: '+243995550104',
    email: 'm.ngalula@mail.cd',
    commune: 'Bandalungwa',
    daysAgo: 3,
    pendingLevel: 1,
  },
  {
    type: 'CLIENT',
    firstName: 'Blaise',
    lastName: 'Kalonji',
    phone: '+243995550105',
    commune: 'Matete',
    daysAgo: 64,
    kycLevel: 2,
    lastLoginDaysAgo: 10,
  },
  {
    type: 'CLIENT',
    firstName: 'Nadège',
    lastName: 'Ilunga',
    phone: '+243995550106',
    commune: 'Kasa-Vubu',
    daysAgo: 95,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Fiston',
    lastName: 'Kabeya',
    phone: '+243895550107',
    email: 'f.kabeya@mail.cd',
    commune: 'Ndjili',
    daysAgo: 1,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Clarisse',
    lastName: 'Mutombo',
    phone: '+243895550108',
    commune: 'Gombe',
    daysAgo: 27,
    kycLevel: 1,
    lastLoginDaysAgo: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Joël',
    lastName: 'Tshisekedi',
    phone: '+243895550109',
    commune: 'Limete',
    daysAgo: 130,
    kycLevel: 2,
  },
  {
    type: 'CLIENT',
    firstName: 'Divine',
    lastName: 'Makiese',
    phone: '+243825550110',
    email: 'd.makiese@mail.cd',
    commune: 'Ngaliema',
    daysAgo: 15,
    kycLevel: 0,
    blockReason: 'Perte du téléphone déclarée par la titulaire.',
  },
  {
    type: 'CLIENT',
    firstName: 'Trésor',
    lastName: 'Mabiala',
    phone: '+243825550111',
    commune: 'Lemba',
    daysAgo: 6,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Gloria',
    lastName: 'Nsimba',
    phone: '+243825550112',
    commune: 'Kintambo',
    daysAgo: 48,
    kycLevel: 1,
  },
  {
    type: 'CLIENT',
    firstName: 'Cédric',
    lastName: 'Bokanga',
    phone: '+243855550113',
    email: 'c.bokanga@mail.cd',
    commune: 'Masina',
    daysAgo: 72,
    kycLevel: 2,
  },
  {
    type: 'CLIENT',
    firstName: 'Aimée',
    lastName: 'Kiala',
    phone: '+243855550114',
    commune: 'Kalamu',
    daysAgo: 33,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Olivier',
    lastName: 'Lumbala',
    phone: '+243855550115',
    commune: 'Bandalungwa',
    daysAgo: 110,
    kycLevel: 1,
  },
  {
    type: 'CLIENT',
    firstName: 'Rebecca',
    lastName: 'Kanku',
    phone: '+243975550116',
    email: 'r.kanku@mail.cd',
    commune: 'Gombe',
    daysAgo: 4,
    pendingLevel: 2,
  },
  {
    type: 'CLIENT',
    firstName: 'Junior',
    lastName: 'Mpiana',
    phone: '+243975550117',
    commune: 'Matete',
    daysAgo: 58,
    kycLevel: 0,
  },
  {
    type: 'CLIENT',
    firstName: 'Sandrine',
    lastName: 'Kapinga',
    phone: '+243975550118',
    commune: 'Kasa-Vubu',
    daysAgo: 19,
    kycLevel: 1,
  },

  // Agents
  {
    type: 'AGENT',
    firstName: 'Patrick',
    lastName: 'Ilunga',
    phone: '+243817770201',
    email: 'p.ilunga@agents.cd',
    birthDate: '1988-07-21',
    address: 'Marché central, kiosque 14',
    commune: 'Gombe',
    daysAgo: 120,
    kycLevel: 2,
    byStaff: true,
    lastLoginDaysAgo: 0,
  },
  {
    type: 'AGENT',
    firstName: 'Mamie',
    lastName: 'Kalala',
    phone: '+243817770202',
    commune: 'Masina',
    daysAgo: 90,
    kycLevel: 2,
    byStaff: true,
    lastLoginDaysAgo: 1,
  },
  {
    type: 'AGENT',
    firstName: 'Serge',
    lastName: 'Mulumba',
    phone: '+243997770203',
    commune: 'Limete',
    daysAgo: 9,
    pendingLevel: 2,
    byStaff: true,
  },
  {
    type: 'AGENT',
    firstName: 'Josué',
    lastName: 'Ngoy',
    phone: '+243997770204',
    email: 'j.ngoy@agents.cd',
    commune: 'Ndjili',
    daysAgo: 45,
    kycLevel: 1,
    byStaff: true,
    note: 'Formation agent prévue le 15/12 (point de vente Ndjili).',
  },
  {
    type: 'AGENT',
    firstName: 'Bijou',
    lastName: 'Mbala',
    phone: '+243897770205',
    commune: 'Kintambo',
    daysAgo: 200,
    kycLevel: 2,
    byStaff: true,
    blockReason: 'Écart de caisse en cours de vérification.',
  },
  {
    type: 'AGENT',
    firstName: 'Arsène',
    lastName: 'Kinkela',
    phone: '+243897770206',
    commune: 'Lemba',
    daysAgo: 3,
    kycLevel: 0,
    byStaff: true,
  },

  // Marchands
  {
    type: 'MERCHANT',
    businessName: 'Pharmacie Lumière',
    firstName: 'Albert',
    lastName: 'Kayembe',
    phone: '+243818880301',
    email: 'contact@pharmacie-lumiere.cd',
    address: 'Bd du 30 Juin 220',
    commune: 'Gombe',
    daysAgo: 60,
    kycLevel: 2,
    byStaff: true,
    lastLoginDaysAgo: 0,
  },
  {
    type: 'MERCHANT',
    businessName: 'Alimentation Chez Maman Rose',
    firstName: 'Rose',
    lastName: 'Mukeba',
    phone: '+243818880302',
    commune: 'Kalamu',
    daysAgo: 11,
    pendingLevel: 2,
    byStaff: true,
  },
  {
    type: 'MERCHANT',
    businessName: 'Kin Telecom Services',
    phone: '+243998880303',
    email: 'info@kintelecom.cd',
    commune: 'Limete',
    daysAgo: 150,
    kycLevel: 2,
    byStaff: true,
  },
  {
    type: 'MERCHANT',
    businessName: 'Boulangerie Le Fleuve',
    firstName: 'Jean',
    lastName: 'Matondo',
    phone: '+243898880304',
    commune: 'Ngaliema',
    daysAgo: 6,
    kycLevel: 0,
    byStaff: true,
  },
  {
    type: 'MERCHANT',
    businessName: 'Quincaillerie Ndolo',
    phone: '+243898880305',
    commune: 'Barumbu',
    daysAgo: 85,
    kycLevel: 1,
    byStaff: true,
    note: 'RCCM à renouveler en janvier.',
  },
];

const DAY = 24 * 3600 * 1000;
const ID_TYPES: IdType[] = ['VOTER_CARD', 'PASSPORT', 'DRIVER_LICENSE'];

// ── Vignettes d'illustration (PNG uni, sans dépendance) ──
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** Rectangle de couleur avec un bandeau plus clair : tient lieu de photo de pièce. */
function placeholderPng(rgb: [number, number, number], width = 240, height = 150): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    const band = y > height * 0.3 && y < height * 0.5;
    for (let x = 0; x < width; x++) {
      const light = band && x > width * 0.1 && x < width * 0.9 ? 40 : 0;
      row[1 + x * 3] = Math.min(255, rgb[0] + light);
      row[2 + x * 3] = Math.min(255, rgb[1] + light);
      row[3 + x * 3] = Math.min(255, rgb[2] + light);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // profondeur
  ihdr[9] = 2; // RVB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const DOC_COLORS = {
  ID_FRONT: [120, 150, 200],
  ID_BACK: [150, 165, 190],
  SELFIE: [200, 160, 130],
  RCCM: [170, 190, 150],
} as const;

export async function seedDemoAccounts(db: PrismaClient): Promise<number> {
  const reviewer = await db.admin.findUnique({ where: { email: 'm.lukusa@demo.kinpay.cd' } });
  const operator = await db.admin.findUnique({ where: { email: 'd.kalala@demo.kinpay.cd' } });
  const now = Date.now();
  let created = 0;

  for (const [i, a] of ACCOUNTS.entries()) {
    if (await db.account.findUnique({ where: { phone: a.phone }, select: { id: true } })) continue;
    const createdAt = new Date(now - a.daysAgo * DAY - (i % 7) * 3600 * 1000);
    const kycLevel = a.kycLevel ?? 0;
    const account = await db.account.create({
      data: {
        type: a.type,
        firstName: a.firstName ?? null,
        lastName: a.lastName ?? null,
        businessName: a.businessName ?? null,
        phone: a.phone,
        email: a.email ?? null,
        birthDate: a.birthDate ? new Date(`${a.birthDate}T00:00:00Z`) : null,
        address: a.address ?? null,
        commune: a.commune,
        city: 'Kinshasa',
        kycLevel,
        status: a.blockReason ? 'BLOCKED' : 'ACTIVE',
        blockReason: a.blockReason ?? null,
        blockedAt: a.blockReason ? new Date(now - 2 * DAY) : null,
        pinResetRequired: !!a.byStaff && !a.lastLoginDaysAgo,
        createdById: a.byStaff ? (operator?.id ?? null) : null,
        createdAt,
        lastLoginAt:
          a.lastLoginDaysAgo !== undefined
            ? new Date(now - a.lastLoginDaysAgo * DAY - 3 * 3600 * 1000)
            : null,
      },
    });
    const label = accountDisplayName(account);
    created += 1;

    if (a.byStaff) {
      await db.auditLog.create({
        data: {
          adminId: operator?.id ?? null,
          type: 'ACCOUNT',
          action: 'ACCOUNT_CREATED',
          targetType: 'ACCOUNT',
          targetId: account.id,
          targetLabel: label,
          detail: `${a.type === 'AGENT' ? 'Agent' : 'Marchand'} · ${formatPhone(a.phone)}`,
          createdAt,
        },
      });
    }

    // Dossier KYC validé (niveau atteint) et, le cas échéant, dossier en attente
    const profile = a.type;
    const kinds =
      a.type === 'MERCHANT'
        ? (['ID_FRONT', 'ID_BACK', 'SELFIE', 'RCCM'] as const)
        : (['ID_FRONT', 'ID_BACK', 'SELFIE'] as const);
    const submissions: { level: number; status: 'APPROVED' | 'PENDING'; at: Date }[] = [];
    if (kycLevel > 0)
      submissions.push({
        level: kycLevel,
        status: 'APPROVED',
        at: new Date(createdAt.getTime() + 2 * DAY),
      });
    if (a.pendingLevel)
      submissions.push({ level: a.pendingLevel, status: 'PENDING', at: new Date(now - DAY) });

    for (const s of submissions) {
      const idNumber = `${100000000 + i * 7919}${s.level}`;
      const submission = await db.kycSubmission.create({
        data: {
          accountId: account.id,
          profile,
          requestedLevel: s.level,
          status: s.status,
          idType: ID_TYPES[i % ID_TYPES.length]!,
          idNumberEncrypted: encrypt(idNumber),
          idLast4: idNumber.slice(-4),
          checklist:
            s.status === 'APPROVED'
              ? { photosReadable: true, nameMatches: true, idValid: true, selfieMatches: true }
              : {},
          reviewedById: s.status === 'APPROVED' ? (reviewer?.id ?? null) : null,
          reviewedAt: s.status === 'APPROVED' ? s.at : null,
          createdAt: new Date(s.at.getTime() - 6 * 3600 * 1000),
        },
      });
      for (const kind of kinds) {
        const key = `demo/kyc/${submission.id}/${kind.toLowerCase().replace('_', '-')}.png`;
        const body = placeholderPng([...DOC_COLORS[kind]]);
        await saveFile(key, body);
        await db.kycDocument.create({
          data: {
            submissionId: submission.id,
            kind,
            storageKey: key,
            mimeType: 'image/png',
            size: body.length,
          },
        });
      }
      if (s.status === 'APPROVED') {
        await db.auditLog.create({
          data: {
            adminId: reviewer?.id ?? null,
            type: 'KYC',
            action: 'KYC_APPROVED',
            targetType: 'KYC_SUBMISSION',
            targetId: submission.id,
            targetLabel: label,
            detail: `Niveau ${s.level}`,
            createdAt: s.at,
          },
        });
      }
    }

    if (a.blockReason) {
      await db.auditLog.create({
        data: {
          adminId: operator?.id ?? null,
          type: 'ACCOUNT',
          action: 'ACCOUNT_BLOCKED',
          targetType: 'ACCOUNT',
          targetId: account.id,
          targetLabel: label,
          detail: `Motif : ${a.blockReason}`,
          createdAt: new Date(now - 2 * DAY),
        },
      });
    }

    if (a.note && operator) {
      await db.internalNote.create({
        data: {
          accountId: account.id,
          authorId: operator.id,
          body: a.note,
          createdAt: new Date(now - DAY),
        },
      });
      await db.auditLog.create({
        data: {
          adminId: operator.id,
          type: 'ACCOUNT',
          action: 'ACCOUNT_NOTE_ADDED',
          targetType: 'ACCOUNT',
          targetId: account.id,
          targetLabel: label,
          detail: a.note,
          createdAt: new Date(now - DAY),
        },
      });
    }
  }
  return created;
}
