import { randomBytes } from 'node:crypto';
import {
  ACCOUNT_PHOTO_MAX_BYTES,
  ACCOUNT_PHOTO_TYPES,
  ACCOUNT_STATUS_LABELS,
  ACCOUNT_TYPE_LABELS,
  ID_TYPE_LABELS,
  KYC_DOCUMENT_KIND_LABELS,
  KYC_REASON_LABELS,
  kycRequestLabel,
  accountDisplayName,
  auditActionLabel,
  formatDate,
  formatPhone,
  maskIdNumber,
  permissionKey,
  shortName,
} from '../../domain';
import type {
  AccountActionCommentInput,
  AccountDetailDto,
  AccountListItemDto,
  AccountListResponse,
  BlockAccountInput,
  CreateAccountInput,
  CreateNoteInput,
  InternalNoteDto,
  KycLevel,
  ListAccountsQuery,
} from '../../domain';
import type { Prisma } from '@prisma/client';
import { AppError } from '../../lib/app-error';
import { logoUrl } from '../../lib/currency-logo';
import { IMAGE_EXTENSIONS, acceptedImageType } from '../../lib/images';
import { toCsv } from '../../lib/csv';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { deleteFile, saveFile, signedFileUrl } from '../../lib/storage';
import type { AuthenticatedAdmin } from '../../types/express';
import { recordAudit } from '../audit/audit.service';
import { revokeAccountSessions } from '../space/space-token.service';
import { createAccountWallets } from '../transactions/ledger';
import * as repo from './accounts.repository';
import type { AccountFilter, AccountListRow } from './accounts.repository';

const EXPORT_MAX_ROWS = 50_000;
const dec = (v: Prisma.Decimal | null): string | null => (v === null ? null : v.toString());
const authorName = (a: { firstName: string; lastName: string } | null): string | null =>
  a ? shortName(a.firstName, a.lastName) : null;

function toListItem(a: AccountListRow, photoUrl: string | null = null): AccountListItemDto {
  return {
    id: a.id,
    type: a.type,
    displayName: accountDisplayName(a),
    email: a.email,
    phone: a.phone,
    kycLevel: a.kycLevel as KycLevel,
    kycPending: a.kycSubmissions.length > 0,
    status: a.status,
    createdAt: a.createdAt.toISOString(),
    photoUrl,
    activated: a.pinHash !== null,
  };
}

/**
 * Liste paginée. Photo de chaque ligne comme sur la fiche (D33) : téléversée, sinon selfie du
 * dossier validé si l'administrateur peut voir les documents KYC. Un marchand n'a que son logo
 * téléversé : le selfie du gérant ne le remplace pas (D40).
 */
export async function listAccounts(
  q: ListAccountsQuery,
  actor: AuthenticatedAdmin,
): Promise<AccountListResponse> {
  const db = prisma();
  const now = new Date();
  const [rows, counts] = await Promise.all([
    repo.findAccounts(db, q, now, (q.page - 1) * q.pageSize, q.pageSize),
    repo.countByType(db, q, now),
  ]);
  const canSeeDocuments = actor.permissions.has(permissionKey('KYC', 'VIEW'));
  const selfies = canSeeDocuments
    ? await repo.approvedSelfies(
        db,
        rows.filter((r) => !r.photoKey && r.type !== 'MERCHANT').map((r) => r.id),
      )
    : new Map<string, string>();
  const photoOf = (r: AccountListRow): string | null => {
    const key = r.photoKey ?? selfies.get(r.id);
    return key ? signedFileUrl(key).url : null;
  };
  return {
    items: rows.map((r) => toListItem(r, photoOf(r))),
    page: q.page,
    pageSize: q.pageSize,
    total: counts[q.type],
    counts,
  };
}

/** Export CSV avec les filtres de la liste ; l'export de données personnelles est journalisé. */
export async function exportAccountsCsv(
  f: AccountFilter,
  ctx: RequestContext,
): Promise<{ filename: string; csv: string }> {
  const db = prisma();
  const rows = await repo.findAccounts(db, f, new Date(), 0, EXPORT_MAX_ROWS);
  const csv = toCsv(
    ['Type', 'Titulaire', 'Téléphone', 'E-mail', 'Niveau KYC', 'Statut', 'Inscrit le'],
    rows.map((r) => {
      const d = toListItem(r);
      return [
        ACCOUNT_TYPE_LABELS[d.type],
        d.displayName,
        formatPhone(d.phone),
        d.email ?? '',
        d.kycPending ? `${d.kycLevel} (dossier en attente)` : d.kycLevel,
        ACCOUNT_STATUS_LABELS[d.status],
        formatDate(r.createdAt),
      ];
    }),
  );
  await db.$transaction((tx) =>
    recordAudit(tx, ctx, {
      action: 'ACCOUNTS_EXPORTED',
      targetType: 'ACCOUNT',
      detail: `${ACCOUNT_TYPE_LABELS[f.type]} · ${rows.length} ligne${rows.length > 1 ? 's' : ''}${f.q ? ` · recherche « ${f.q} »` : ''}`,
    }),
  );
  const date = new Date().toISOString().slice(0, 10);
  return { filename: `comptes-${f.type.toLowerCase()}-${date}.csv`, csv };
}

export async function getAccount(id: string, actor: AuthenticatedAdmin): Promise<AccountDetailDto> {
  const db = prisma();
  const a = await repo.findAccountDetail(db, id);
  if (!a) throw AppError.notFound();

  const approved = a.kycSubmissions.find((s) => s.status === 'APPROVED');
  const canSeeDocuments = actor.permissions.has(permissionKey('KYC', 'VIEW'));
  const [history, currencies, creator] = await Promise.all([
    repo.findHistory(
      db,
      a.id,
      a.kycSubmissions.map((s) => s.id),
      a.nfcChips.map((c) => c.id),
    ),
    db.currency.findMany({
      where: { isActive: true },
      include: { limits: { where: { level: a.kycLevel } } },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
    }),
    a.createdById
      ? db.admin.findUnique({
          where: { id: a.createdById },
          select: { firstName: true, lastName: true },
        })
      : null,
  ]);

  return {
    id: a.id,
    type: a.type,
    displayName: accountDisplayName(a),
    firstName: a.firstName,
    lastName: a.lastName,
    businessName: a.businessName,
    phone: a.phone,
    email: a.email,
    birthDate: a.birthDate?.toISOString().slice(0, 10) ?? null,
    address: a.address,
    commune: a.commune,
    city: a.city,
    status: a.status,
    blockReason: a.blockReason,
    blockedAt: a.blockedAt?.toISOString() ?? null,
    kycLevel: a.kycLevel as KycLevel,
    kycPending: a.kycSubmissions.some((s) =>
      (repo.OPEN_KYC_STATUSES as readonly string[]).includes(s.status),
    ),
    openKyc: (() => {
      const open = a.kycSubmissions.find(
        (s) => s.status === 'PENDING' || s.status === 'INFO_REQUESTED',
      );
      return open ? { id: open.id, status: open.status as 'PENDING' | 'INFO_REQUESTED' } : null;
    })(),
    pinResetRequired: a.pinResetRequired,
    activated: a.pinHash !== null,
    activatedAt: a.activatedAt?.toISOString() ?? null,
    activationCodeExpiresAt: (() => {
      const code = a.activationCodes[0];
      return code && code.expiresAt > new Date() ? code.expiresAt.toISOString() : null;
    })(),
    pinLockedUntil:
      a.pinLockedUntil && a.pinLockedUntil > new Date() ? a.pinLockedUntil.toISOString() : null,
    createdAt: a.createdAt.toISOString(),
    createdBy: authorName(creator),
    photo: accountPhoto(a.photoKey, approved, canSeeDocuments && a.type !== 'MERCHANT'),
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    kyc: approved
      ? {
          level: approved.requestedLevel as KycLevel,
          idTypeLabel: ID_TYPE_LABELS[approved.idType],
          idNumberMasked: maskIdNumber(approved.idLast4),
          approvedAt: approved.reviewedAt?.toISOString() ?? null,
          approvedBy: authorName(approved.reviewedBy),
          documents: canSeeDocuments
            ? approved.documents.map((d) => ({
                kind: d.kind,
                label: KYC_DOCUMENT_KIND_LABELS[d.kind],
                url: signedFileUrl(d.storageKey).url,
              }))
            : null,
        }
      : null,
    kycSubmissions: a.kycSubmissions.map((s) => ({
      id: s.id,
      status: s.status,
      requestedLevel: s.requestedLevel,
      requestLabel: kycRequestLabel(s.profile, s.requestedLevel),
      submittedAt: s.createdAt.toISOString(),
      reviewedAt: s.reviewedAt?.toISOString() ?? null,
      reviewedBy: authorName(s.reviewedBy),
      reasonLabel: s.reason ? KYC_REASON_LABELS[s.reason] : null,
    })),
    limits: currencies.map((c) => {
      const l = c.limits[0];
      return {
        currency: c.code,
        kind: c.kind,
        name: c.name,
        symbol: c.symbol,
        logoUrl: logoUrl(c.code, c.logoKey),
        decimals: c.decimals,
        perTransaction: dec(l?.perTransaction ?? null),
        perDay: dec(l?.perDay ?? null),
        maxBalance: dec(l?.maxBalance ?? null),
      };
    }),
    history: history.map((h) => ({
      id: h.id,
      createdAt: h.createdAt.toISOString(),
      action: h.action,
      actionLabel: auditActionLabel(h.action),
      detail: h.detail,
      author: authorName(h.admin),
    })),
    notes: a.notes.map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      author: shortName(n.author.firstName, n.author.lastName),
    })),
  };
}

/**
 * Photo téléversée, sinon selfie du dossier validé (si l'admin peut voir les documents KYC et que le
 * compte n'est pas un marchand : son image est un logo, D40).
 */
function accountPhoto(
  photoKey: string | null,
  approved: { documents: { kind: string; storageKey: string }[] } | undefined,
  canSeeDocuments: boolean,
): AccountDetailDto['photo'] {
  if (photoKey) return { url: signedFileUrl(photoKey).url, source: 'UPLOAD' };
  const selfie = canSeeDocuments ? approved?.documents.find((d) => d.kind === 'SELFIE') : undefined;
  return selfie ? { url: signedFileUrl(selfie.storageKey).url, source: 'KYC' } : null;
}

async function removePhotoFile(key: string | null): Promise<void> {
  if (!key) return;
  try {
    await deleteFile(key);
  } catch (err) {
    logger.warn({ err, key }, 'Ancienne photo non supprimée');
  }
}

/** Image du compte : logo pour un marchand, photo du titulaire sinon (D40). */
function imageNoun(type: string): 'Logo' | 'Photo' {
  return type === 'MERCHANT' ? 'Logo' : 'Photo';
}

/** Remplace la photo du compte (D33) ; l'ancien fichier est supprimé une fois la base à jour. */
export async function setAccountPhoto(
  id: string,
  contentType: string | undefined,
  body: unknown,
  ctx: RequestContext,
): Promise<void> {
  const type = acceptedImageType(contentType, body, ACCOUNT_PHOTO_TYPES, ACCOUNT_PHOTO_MAX_BYTES);
  if (!type) throw AppError.badRequest('ACCOUNT_PHOTO_INVALID');
  const account = await prisma().account.findUnique({ where: { id } });
  if (!account) throw AppError.notFound();
  const key = `comptes/photos/${id}-${randomBytes(6).toString('hex')}.${IMAGE_EXTENSIONS[type]}`;
  await saveFile(key, body as Buffer);
  await prisma().$transaction(async (tx) => {
    await tx.account.update({ where: { id }, data: { photoKey: key } });
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_PHOTO_UPDATED',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: `${imageNoun(account.type)} ${account.photoKey ? 'remplacé' : 'ajouté'}${
        account.type === 'MERCHANT' ? '' : 'e'
      }`,
    });
  });
  await removePhotoFile(account.photoKey);
}

/** Retire la photo téléversée : la fiche revient au selfie KYC, ou aux initiales. */
export async function removeAccountPhoto(id: string, ctx: RequestContext): Promise<void> {
  const account = await prisma().account.findUnique({ where: { id } });
  if (!account) throw AppError.notFound();
  if (!account.photoKey) return;
  await prisma().$transaction(async (tx) => {
    await tx.account.update({ where: { id }, data: { photoKey: null } });
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_PHOTO_UPDATED',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: account.type === 'MERCHANT' ? 'Logo retiré' : 'Photo retirée',
    });
  });
  await removePhotoFile(account.photoKey);
}

async function findOrFail(tx: Tx, id: string) {
  const account = await tx.account.findUnique({ where: { id } });
  if (!account) throw AppError.notFound();
  return account;
}

/**
 * Création par l'équipe (agents et marchands surtout) : niveau KYC 0, statut actif,
 * code PIN à choisir par le titulaire à sa première connexion (application mobile, phase 2).
 */
export async function createAccount(
  input: CreateAccountInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<{ id: string }> {
  return prisma().$transaction(async (tx) => {
    if (await tx.account.findUnique({ where: { phone: input.phone }, select: { id: true } })) {
      throw AppError.conflict('PHONE_ALREADY_USED');
    }
    const isMerchant = input.type === 'MERCHANT';
    const account = await tx.account.create({
      data: {
        type: input.type,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        businessName: isMerchant ? (input.businessName ?? null) : null,
        phone: input.phone,
        email: input.email ?? null,
        birthDate: input.birthDate ? new Date(`${input.birthDate}T00:00:00Z`) : null,
        address: input.address ?? null,
        commune: input.commune ?? null,
        city: input.city ?? null,
        pinResetRequired: true,
        createdById: actor.id,
      },
    });
    await createAccountWallets(tx, account.id);
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_CREATED',
      targetType: 'ACCOUNT',
      targetId: account.id,
      targetLabel: accountDisplayName(account),
      detail: `${ACCOUNT_TYPE_LABELS[account.type]} · ${formatPhone(account.phone)}`,
      after: { type: account.type, phone: account.phone, email: account.email },
    });
    return { id: account.id };
  });
}

export async function blockAccount(
  id: string,
  input: BlockAccountInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const account = await findOrFail(tx, id);
    if (account.status === 'BLOCKED') throw AppError.conflict('ACCOUNT_ALREADY_BLOCKED');
    await tx.account.update({
      where: { id },
      data: { status: 'BLOCKED', blockReason: input.reason, blockedAt: new Date() },
    });
    await revokeAccountSessions(tx, id);
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_BLOCKED',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: `Motif : ${input.reason}`,
      before: { status: 'ACTIVE' },
      after: { status: 'BLOCKED', blockReason: input.reason },
    });
  });
}

export async function unblockAccount(
  id: string,
  input: AccountActionCommentInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const account = await findOrFail(tx, id);
    if (account.status !== 'BLOCKED') throw AppError.conflict('ACCOUNT_NOT_BLOCKED');
    await tx.account.update({
      where: { id },
      data: { status: 'ACTIVE', blockReason: null, blockedAt: null },
    });
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_UNBLOCKED',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: input.reason ? `Commentaire : ${input.reason}` : undefined,
      before: { status: 'BLOCKED', blockReason: account.blockReason },
      after: { status: 'ACTIVE' },
    });
  });
}

/**
 * Le code PIN actuel est effacé et les sessions de l'espace web sont fermées : le titulaire en
 * choisit un nouveau avec un code d'activation remis en main propre (D43).
 */
export async function resetPin(
  id: string,
  input: AccountActionCommentInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const account = await findOrFail(tx, id);
    await tx.account.update({
      where: { id },
      data: { pinHash: null, pinResetRequired: true, pinFailedCount: 0, pinLockedUntil: null },
    });
    // L'espace web se ferme : le titulaire choisira un nouveau code PIN avec un code d'activation (D43)
    await revokeAccountSessions(tx, id);
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_PIN_RESET',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: input.reason ?? 'Nouveau code PIN à choisir à la prochaine connexion',
    });
  });
}

export async function addNote(
  id: string,
  input: CreateNoteInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<InternalNoteDto> {
  return prisma().$transaction(async (tx) => {
    const account = await findOrFail(tx, id);
    const note = await tx.internalNote.create({
      data: { accountId: id, authorId: actor.id, body: input.body },
    });
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_NOTE_ADDED',
      targetType: 'ACCOUNT',
      targetId: id,
      targetLabel: accountDisplayName(account),
      detail: input.body.length > 120 ? `${input.body.slice(0, 119)}…` : input.body,
    });
    return {
      id: note.id,
      body: note.body,
      createdAt: note.createdAt.toISOString(),
      author: shortName(actor.firstName, actor.lastName),
    };
  });
}

export async function listNotes(id: string): Promise<InternalNoteDto[]> {
  const db = prisma();
  if (!(await db.account.findUnique({ where: { id }, select: { id: true } })))
    throw AppError.notFound();
  const notes = await db.internalNote.findMany({
    where: { accountId: id },
    include: { author: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
  });
  return notes.map((n) => ({
    id: n.id,
    body: n.body,
    createdAt: n.createdAt.toISOString(),
    author: shortName(n.author.firstName, n.author.lastName),
  }));
}
