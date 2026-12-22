import { randomBytes, randomUUID } from 'node:crypto';
import {
  ID_TYPE_LABELS,
  KYC_CHECKLIST_ITEMS,
  KYC_DOCUMENT_KIND_LABELS,
  KYC_DOCUMENT_MAX_BYTES,
  KYC_DOCUMENT_TYPES,
  KYC_PROFILES,
  KYC_REASON_LABELS,
  KYC_REQUIRED_DOCUMENTS,
  accountDisplayName,
  auditActionLabel,
  kycRequestLabel,
  maskIdNumber,
  shortName,
} from '../../domain';
import type {
  ApproveKycInput,
  DecideKycInput,
  KycChecklistItem,
  KycDocumentKind,
  KycLevel,
  KycProfile,
  KycQueueItemDto,
  KycQueueResponse,
  KycSubmissionDto,
  ListKycQuery,
  SpaceKycDto,
  SpaceSubmitKycInput,
  SubmitKycInput,
} from '../../domain';
import type { Prisma } from '@prisma/client';
import { AppError } from '../../lib/app-error';
import { encrypt } from '../../lib/crypto';
import { IMAGE_EXTENSIONS, acceptedImageType } from '../../lib/images';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { deleteFile, saveFile, signedFileUrl } from '../../lib/storage';
import { recordAudit } from '../audit/audit.service';

const accountSelect = {
  id: true,
  type: true,
  firstName: true,
  lastName: true,
  businessName: true,
  phone: true,
  kycLevel: true,
  createdAt: true,
  birthDate: true,
  commune: true,
  city: true,
} satisfies Prisma.AccountSelect;

const queueInclude = { account: { select: accountSelect } } satisfies Prisma.KycSubmissionInclude;
const detailInclude = {
  account: { select: accountSelect },
  documents: { orderBy: { kind: 'asc' } },
  reviewedBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.KycSubmissionInclude;

type QueueRow = Prisma.KycSubmissionGetPayload<{ include: typeof queueInclude }>;
type DetailRow = Prisma.KycSubmissionGetPayload<{ include: typeof detailInclude }>;

const AUDIT_TARGET = 'KYC_SUBMISSION';

function toQueueItem(s: QueueRow): KycQueueItemDto {
  return {
    id: s.id,
    status: s.status,
    profile: s.profile,
    requestedLevel: s.requestedLevel as KycLevel,
    requestLabel: kycRequestLabel(s.profile, s.requestedLevel),
    submittedAt: s.updatedAt.toISOString(),
    account: { id: s.account.id, displayName: accountDisplayName(s.account), type: s.account.type },
  };
}

/** Points de contrôle enregistrés (JSON) → les quatre cases, non cochées par défaut. */
function readChecklist(value: Prisma.JsonValue): Record<KycChecklistItem, boolean> {
  const raw = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(KYC_CHECKLIST_ITEMS.map((k) => [k, raw[k] === true])) as Record<
    KycChecklistItem,
    boolean
  >;
}

// ── Lecture ───────────────────────────────────────────────────

/** File d'attente (SPECS écran 5) : les plus anciens d'abord pour les dossiers en attente. */
export async function listQueue(q: ListKycQuery): Promise<KycQueueResponse> {
  const db = prisma();
  const where: Prisma.KycSubmissionWhereInput = { status: q.status, profile: q.type };
  const open = q.status === 'PENDING' || q.status === 'INFO_REQUESTED';
  const [rows, total, groups] = await Promise.all([
    db.kycSubmission.findMany({
      where,
      include: queueInclude,
      orderBy: [{ updatedAt: open ? 'asc' : 'desc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    db.kycSubmission.count({ where }),
    db.kycSubmission.groupBy({
      by: ['profile'],
      where: { status: q.status },
      _count: { _all: true },
    }),
  ]);
  const counts = Object.fromEntries(KYC_PROFILES.map((p) => [p, 0])) as Record<KycProfile, number>;
  for (const g of groups) counts[g.profile] = g._count._all;
  return { items: rows.map(toQueueItem), page: q.page, pageSize: q.pageSize, total, counts };
}

export async function getSubmission(id: string): Promise<KycSubmissionDto> {
  const db = prisma();
  const s = await db.kycSubmission.findUnique({ where: { id }, include: detailInclude });
  if (!s) throw AppError.notFound();
  const history = await db.auditLog.findMany({
    where: { targetType: AUDIT_TARGET, targetId: id },
    include: { admin: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return toDetail(s, history);
}

function toDetail(
  s: DetailRow,
  history: {
    id: string;
    createdAt: Date;
    action: string;
    detail: string | null;
    admin: { firstName: string; lastName: string } | null;
  }[],
): KycSubmissionDto {
  const a = s.account;
  return {
    ...toQueueItem(s),
    account: {
      id: a.id,
      displayName: accountDisplayName(a),
      type: a.type,
      phone: a.phone,
      kycLevel: a.kycLevel as KycLevel,
      createdAt: a.createdAt.toISOString(),
      firstName: a.firstName,
      lastName: a.lastName,
      businessName: a.businessName,
      birthDate: a.birthDate?.toISOString().slice(0, 10) ?? null,
      commune: a.commune,
      city: a.city,
    },
    idType: s.idType,
    idTypeLabel: ID_TYPE_LABELS[s.idType],
    idNumberMasked: maskIdNumber(s.idLast4),
    checklist: readChecklist(s.checklist),
    reason: s.reason,
    reasonLabel: s.reason ? KYC_REASON_LABELS[s.reason] : null,
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
    reviewedBy: s.reviewedBy ? shortName(s.reviewedBy.firstName, s.reviewedBy.lastName) : null,
    documents: s.documents.map((d) => ({
      id: d.id,
      kind: d.kind,
      label: KYC_DOCUMENT_KIND_LABELS[d.kind],
      url: signedFileUrl(d.storageKey).url,
    })),
    history: history.map((h) => ({
      id: h.id,
      createdAt: h.createdAt.toISOString(),
      action: h.action,
      actionLabel: auditActionLabel(h.action),
      detail: h.detail,
      author: h.admin ? shortName(h.admin.firstName, h.admin.lastName) : null,
    })),
  };
}

/** Lien signé (5 min) d'un document du dossier. */
export async function documentUrl(
  id: string,
  docId: string,
): Promise<{ url: string; expiresIn: number }> {
  const doc = await prisma().kycDocument.findFirst({ where: { id: docId, submissionId: id } });
  if (!doc) throw AppError.notFound();
  return signedFileUrl(doc.storageKey);
}

// ── Décisions ─────────────────────────────────────────────────

async function pendingOrFail(tx: Tx, id: string) {
  const s = await tx.kycSubmission.findUnique({ where: { id }, include: queueInclude });
  if (!s) throw AppError.notFound();
  if (s.status !== 'PENDING') throw AppError.conflict('KYC_NOT_PENDING');
  return s;
}

/**
 * Valide le dossier : tous les points de contrôle cochés (SPECS, règle 5) ; le compte passe au
 * niveau demandé. La notification par SMS arrivera en phase 2 (D6).
 */
export async function approve(
  id: string,
  input: ApproveKycInput,
  ctx: RequestContext,
): Promise<void> {
  if (!KYC_CHECKLIST_ITEMS.every((k) => input.checklist[k])) {
    throw AppError.badRequest('KYC_CHECKLIST_INCOMPLETE');
  }
  await prisma().$transaction(async (tx) => {
    const s = await pendingOrFail(tx, id);
    await tx.kycSubmission.update({
      where: { id },
      data: {
        status: 'APPROVED',
        checklist: input.checklist,
        reason: null,
        reviewedById: ctx.adminId,
        reviewedAt: new Date(),
      },
    });
    await tx.account.update({
      where: { id: s.accountId },
      data: { kycLevel: s.requestedLevel },
    });
    await recordAudit(tx, ctx, {
      action: 'KYC_APPROVED',
      targetType: AUDIT_TARGET,
      targetId: id,
      targetLabel: accountDisplayName(s.account),
      detail: `Niveau ${s.requestedLevel} validé (niveau ${s.account.kycLevel} → ${s.requestedLevel})`,
      before: { status: s.status, kycLevel: s.account.kycLevel },
      after: { status: 'APPROVED', kycLevel: s.requestedLevel },
    });
  });
}

/** Refus ou demande de complément : motif obligatoire, journalisé. */
async function decide(
  id: string,
  input: DecideKycInput,
  status: 'REJECTED' | 'INFO_REQUESTED',
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const s = await pendingOrFail(tx, id);
    await tx.kycSubmission.update({
      where: { id },
      data: {
        status,
        reason: input.reason,
        checklist: input.checklist ?? (s.checklist as Prisma.InputJsonValue),
        reviewedById: ctx.adminId,
        reviewedAt: new Date(),
      },
    });
    await recordAudit(tx, ctx, {
      action: status === 'REJECTED' ? 'KYC_REJECTED' : 'KYC_INFO_REQUESTED',
      targetType: AUDIT_TARGET,
      targetId: id,
      targetLabel: accountDisplayName(s.account),
      detail: `Motif : ${KYC_REASON_LABELS[input.reason]}`,
      before: { status: s.status },
      after: { status, reason: input.reason },
    });
  });
}

export const reject = (id: string, input: DecideKycInput, ctx: RequestContext) =>
  decide(id, input, 'REJECTED', ctx);
export const requestInfo = (id: string, input: DecideKycInput, ctx: RequestContext) =>
  decide(id, input, 'INFO_REQUESTED', ctx);

// ── Dépôt par l'équipe (D36) ──────────────────────────────────

interface DecodedDocument {
  kind: KycDocumentKind;
  key: string;
  mimeType: string;
  body: Buffer;
}

function decodeDocuments(submissionId: string, input: SubmitKycInput): DecodedDocument[] {
  return input.documents.map((d) => {
    const body = Buffer.from(d.data, 'base64');
    const type = acceptedImageType(d.mimeType, body, KYC_DOCUMENT_TYPES, KYC_DOCUMENT_MAX_BYTES);
    if (!type) {
      throw AppError.badRequest(
        'KYC_DOCUMENT_INVALID',
        `${KYC_DOCUMENT_KIND_LABELS[d.kind]} refusée : photo JPEG, PNG ou WebP de 3 Mo au plus.`,
      );
    }
    const name = `${d.kind.toLowerCase().replace('_', '-')}-${randomBytes(4).toString('hex')}`;
    return {
      kind: d.kind,
      key: `kyc/${submissionId}/${name}.${IMAGE_EXTENSIONS[type]}`,
      mimeType: type,
      body,
    };
  });
}

async function removeFiles(keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await deleteFile(key);
    } catch (err) {
      logger.warn({ err, key }, 'Document KYC remplacé non supprimé');
    }
  }
}

/** Niveaux qu'un compte peut demander : au-dessus du sien pour un client, 2 sinon (D7). */
function requestableLevels(profile: KycProfile, kycLevel: number): (1 | 2)[] {
  if (profile !== 'CLIENT') return kycLevel < 2 ? [2] : [];
  return ([1, 2] as const).filter((l) => l > kycLevel);
}

/**
 * Dépose un dossier pour un compte : par l'équipe (ex. au guichet, D36) ou par le titulaire depuis
 * son espace (D52). Un client demande le niveau 1 ou 2 (au-dessus du sien) ; un agent ou un
 * marchand, le niveau 2 (D7). Si un complément a été demandé, ce dépôt complète le même dossier
 * (les documents fournis remplacent les anciens) et le remet en attente.
 */
async function deposit(
  accountId: string,
  input: SubmitKycInput,
  ctx: RequestContext,
  holder?: { birthDate?: string },
): Promise<string> {
  const db = prisma();
  const account = await db.account.findUnique({ where: { id: accountId } });
  if (!account) throw AppError.notFound();
  const profile = account.type as KycProfile;
  if (!requestableLevels(profile, account.kycLevel).includes(input.requestedLevel)) {
    throw AppError.badRequest('KYC_LEVEL_INVALID');
  }
  // Titulaire : date de naissance obligatoire si le compte n'en a pas ; modifiable tant qu'aucun
  // dossier n'a été validé (niveau 0)
  const birthDate =
    holder?.birthDate && (!account.birthDate || account.kycLevel === 0)
      ? new Date(`${holder.birthDate}T00:00:00Z`)
      : null;
  if (holder && !account.birthDate && !birthDate) {
    throw AppError.badRequest('KYC_BIRTH_DATE_REQUIRED');
  }

  const open = await db.kycSubmission.findFirst({
    where: { accountId, status: { in: ['PENDING', 'INFO_REQUESTED'] } },
    include: { documents: true },
  });
  if (open?.status === 'PENDING') throw AppError.conflict('KYC_ALREADY_PENDING');

  // Documents demandés (D7) : ceux déjà au dossier en complément comptent
  const provided = new Set<KycDocumentKind>([
    ...(open?.documents.map((d) => d.kind) ?? []),
    ...input.documents.map((d) => d.kind),
  ]);
  const missing = KYC_REQUIRED_DOCUMENTS[profile].filter((k) => !provided.has(k));
  if (missing.length) {
    throw AppError.badRequest(
      'KYC_DOCUMENTS_MISSING',
      `Il manque : ${missing.map((k) => KYC_DOCUMENT_KIND_LABELS[k].toLowerCase()).join(', ')}.`,
    );
  }

  const submissionId = open?.id ?? randomUUID();
  const docs = decodeDocuments(submissionId, input);
  for (const d of docs) await saveFile(d.key, d.body);

  const replaced = open?.documents.filter((d) => docs.some((n) => n.kind === d.kind)) ?? [];
  const idLast4 = input.idNumber.slice(-4);
  const label = `${kycRequestLabel(profile, input.requestedLevel)} · ${ID_TYPE_LABELS[input.idType]}`;

  try {
    await db.$transaction(async (tx) => {
      const data = {
        requestedLevel: input.requestedLevel,
        idType: input.idType,
        idNumberEncrypted: encrypt(input.idNumber),
        idLast4,
        status: 'PENDING' as const,
        reason: null,
        reviewedById: null,
        reviewedAt: null,
        checklist: {},
      };
      if (open) {
        await tx.kycDocument.deleteMany({ where: { id: { in: replaced.map((d) => d.id) } } });
        await tx.kycSubmission.update({ where: { id: open.id }, data });
      } else {
        await tx.kycSubmission.create({ data: { id: submissionId, accountId, profile, ...data } });
      }
      await tx.kycDocument.createMany({
        data: docs.map((d) => ({
          submissionId,
          kind: d.kind,
          storageKey: d.key,
          mimeType: d.mimeType,
          size: d.body.length,
        })),
      });
      if (birthDate) await tx.account.update({ where: { id: accountId }, data: { birthDate } });
      const action = holder
        ? open
          ? 'KYC_SELF_RESUBMITTED'
          : 'KYC_SELF_SUBMITTED'
        : open
          ? 'KYC_RESUBMITTED'
          : 'KYC_SUBMITTED';
      await recordAudit(tx, ctx, {
        action,
        targetType: AUDIT_TARGET,
        targetId: submissionId,
        targetLabel: accountDisplayName(account),
        detail: [
          label,
          docs.map((d) => KYC_DOCUMENT_KIND_LABELS[d.kind].toLowerCase()).join(', '),
          ...(birthDate ? [`Date de naissance déclarée : ${holder!.birthDate}`] : []),
        ].join(' · '),
        after: { status: 'PENDING', requestedLevel: input.requestedLevel },
      });
    });
  } catch (err) {
    await removeFiles(docs.map((d) => d.key)); // dossier non enregistré : pas de fichiers orphelins
    throw err;
  }
  await removeFiles(replaced.map((d) => d.storageKey));
  return submissionId;
}

/** Console : dépôt par l'équipe (D36). */
export async function submit(
  accountId: string,
  input: SubmitKycInput,
  ctx: RequestContext,
): Promise<KycSubmissionDto> {
  return getSubmission(await deposit(accountId, input, ctx));
}

// ── Espace web : dépôt par le titulaire (D52) ─────────────────

/** Vérification d'identité vue par le titulaire : niveau, pièces demandées, dernier dossier. */
export async function spaceKyc(accountId: string): Promise<SpaceKycDto> {
  const db = prisma();
  const account = await db.account.findUnique({ where: { id: accountId } });
  if (!account) throw AppError.notFound();
  const profile = account.type as KycProfile;
  const last = await db.kycSubmission.findFirst({
    where: { accountId },
    orderBy: { createdAt: 'desc' },
    include: { documents: { orderBy: { kind: 'asc' } } },
  });
  const levels = requestableLevels(profile, account.kycLevel);
  return {
    kycLevel: account.kycLevel as KycLevel,
    levels,
    requiredDocuments: [...KYC_REQUIRED_DOCUMENTS[profile]],
    birthDateRequired: !account.birthDate,
    canSubmit: levels.length > 0 && last?.status !== 'PENDING',
    submission: last
      ? {
          id: last.id,
          status: last.status,
          requestedLevel: last.requestedLevel,
          idType: last.idType,
          idTypeLabel: ID_TYPE_LABELS[last.idType],
          idNumberMasked: maskIdNumber(last.idLast4),
          reason: last.reason,
          reasonLabel: last.reason ? KYC_REASON_LABELS[last.reason] : null,
          submittedAt: last.createdAt.toISOString(),
          reviewedAt: last.reviewedAt?.toISOString() ?? null,
          documents: last.documents.map((d) => ({
            kind: d.kind,
            label: KYC_DOCUMENT_KIND_LABELS[d.kind],
          })),
        }
      : null,
  };
}

/** Dépôt d'un dossier, ou d'un complément, par le titulaire depuis son espace. */
export async function spaceSubmit(
  accountId: string,
  input: SpaceSubmitKycInput,
  ctx: RequestContext,
): Promise<SpaceKycDto> {
  const { birthDate, ...dossier } = input;
  await deposit(accountId, dossier, { ...ctx, adminId: null }, { birthDate });
  return spaceKyc(accountId);
}
