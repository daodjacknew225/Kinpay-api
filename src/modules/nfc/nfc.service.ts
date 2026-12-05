import { Prisma } from '@prisma/client';
import {
  NFC_CHIP_ACTIONS,
  NFC_CHIP_STATUS_LABELS,
  accountDisplayName,
  auditActionLabel,
  formatNfcUid,
  shortName,
} from '../../domain';
import type {
  AuditAction,
  ChangeNfcUidInput,
  NfcChipAction,
  NfcChipDetailDto,
  NfcChipDto,
  NfcChipListResponse,
  NfcChipStatusInput,
  NfcTransactionDto,
  NfcTransactionListResponse,
  ListNfcChipsQuery,
  ListNfcTransactionsQuery,
  RegisterNfcChipInput,
  ReplaceNfcChipInput,
  UpdateNfcChipInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import * as repo from './nfc.repository';
import type { ChipRow, TransactionRow } from './nfc.repository';

/** Action du journal pour chaque changement de statut. */
const STATUS_AUDIT: Record<NfcChipAction, AuditAction> = {
  SUSPEND: 'NFC_CHIP_SUSPENDED',
  REACTIVATE: 'NFC_CHIP_REACTIVATED',
  BLOCK: 'NFC_CHIP_BLOCKED',
  UNBLOCK: 'NFC_CHIP_UNBLOCKED',
  DEACTIVATE: 'NFC_CHIP_DEACTIVATED',
};

async function authorNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const admins = await prisma().admin.findMany({
    where: { id: { in: unique } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(admins.map((a) => [a.id, shortName(a.firstName, a.lastName)]));
}

async function replacements(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const chips = await prisma().nfcChip.findMany({
    where: { id: { in: unique } },
    select: { id: true, uid: true },
  });
  return new Map(chips.map((c) => [c.id, c.uid]));
}

function toChipDto(
  c: ChipRow,
  authors: Map<string, string>,
  replaced: Map<string, string>,
): NfcChipDto {
  return {
    id: c.id,
    uid: c.uid,
    label: c.label,
    status: c.status,
    statusReason: c.statusReason,
    statusChangedAt: c.statusChangedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    createdBy: c.createdById ? (authors.get(c.createdById) ?? null) : null,
    account: {
      id: c.account.id,
      displayName: accountDisplayName(c.account),
      phone: c.account.phone,
      status: c.account.status,
    },
    replacedBy:
      c.replacedById && replaced.has(c.replacedById)
        ? { id: c.replacedById, uid: replaced.get(c.replacedById)! }
        : null,
  };
}

async function toChipDtos(rows: ChipRow[]): Promise<NfcChipDto[]> {
  const [authors, replaced] = await Promise.all([
    authorNames(rows.map((r) => r.createdById)),
    replacements(rows.map((r) => r.replacedById)),
  ]);
  return rows.map((r) => toChipDto(r, authors, replaced));
}

/** Libellé du journal : « 04:A2:3B:1C · Doe John ». */
const chipLabel = (c: { uid: string; account: Parameters<typeof accountDisplayName>[0] }) =>
  `${formatNfcUid(c.uid)} · ${accountDisplayName(c.account)}`;

/** Identifiant déjà pris : par n'importe quelle puce, même désactivée (D34). */
async function assertUidFree(tx: Tx, uid: string): Promise<void> {
  if (await tx.nfcChip.findUnique({ where: { uid }, select: { id: true } })) {
    throw AppError.conflict('NFC_UID_TAKEN');
  }
}

/** Course entre deux enregistrements du même identifiant : la contrainte d'unicité tranche. */
function uidConflict(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw AppError.conflict('NFC_UID_TAKEN');
  }
  throw err;
}

async function findOrFail(tx: Tx, id: string): Promise<ChipRow> {
  const chip = await repo.findChip(tx, id);
  if (!chip) throw AppError.notFound();
  return chip;
}

function assertModifiable(chip: ChipRow): void {
  if (chip.status === 'DEACTIVATED') throw AppError.conflict('NFC_CHIP_DEACTIVATED');
}

// ── Lecture ───────────────────────────────────────────────────

export async function listChips(q: ListNfcChipsQuery): Promise<NfcChipListResponse> {
  const db = prisma();
  const [rows, counts] = await Promise.all([
    repo.findChips(db, q, (q.page - 1) * q.pageSize, q.pageSize),
    repo.countByStatus(db, q),
  ]);
  const total = q.status ? counts[q.status] : Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { items: await toChipDtos(rows), page: q.page, pageSize: q.pageSize, total, counts };
}

export async function getChip(id: string): Promise<NfcChipDetailDto> {
  const db = prisma();
  const chip = await repo.findChip(db, id);
  if (!chip) throw AppError.notFound();
  const [[dto], history] = await Promise.all([toChipDtos([chip]), repo.chipHistory(db, id)]);
  return {
    ...dto!,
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

// ── Enregistrement et identifiant ─────────────────────────────

/** Associe une nouvelle puce à un client (D34) : active d'emblée ; un client peut en avoir plusieurs. */
export async function registerChip(
  input: RegisterNfcChipInput,
  ctx: RequestContext,
): Promise<NfcChipDto> {
  const chip = await prisma()
    .$transaction(async (tx) => {
      const account = await tx.account.findUnique({ where: { id: input.accountId } });
      if (!account) throw AppError.notFound();
      if (account.type !== 'CLIENT') throw AppError.badRequest('NFC_CLIENTS_ONLY');
      await assertUidFree(tx, input.uid);
      const created = await tx.nfcChip.create({
        data: {
          uid: input.uid,
          label: input.label ?? null,
          accountId: account.id,
          createdById: ctx.adminId,
        },
        include: repo.chipInclude,
      });
      await recordAudit(tx, ctx, {
        action: 'NFC_CHIP_REGISTERED',
        targetType: 'NFC_CHIP',
        targetId: created.id,
        targetLabel: chipLabel(created),
        detail: `Associée à ${accountDisplayName(account)}${input.label ? ` · ${input.label}` : ''}`,
        after: { uid: created.uid, accountId: account.id, status: created.status },
      });
      return created;
    })
    .catch(uidConflict);
  return (await toChipDtos([chip]))[0]!;
}

export async function updateChip(
  id: string,
  input: UpdateNfcChipInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const chip = await findOrFail(tx, id);
    assertModifiable(chip);
    const label = input.label ?? null;
    if (label === chip.label) return;
    await tx.nfcChip.update({ where: { id }, data: { label } });
    await recordAudit(tx, ctx, {
      action: 'NFC_CHIP_LABEL_UPDATED',
      targetType: 'NFC_CHIP',
      targetId: id,
      targetLabel: chipLabel(chip),
      detail: `Libellé : ${chip.label ?? '—'} → ${label ?? '—'}`,
    });
  });
}

/** Corrige l'identifiant de la même puce physique (erreur de saisie) ; double saisie exigée. */
export async function changeUid(
  id: string,
  input: ChangeNfcUidInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma()
    .$transaction(async (tx) => {
      const chip = await findOrFail(tx, id);
      assertModifiable(chip);
      if (input.uid === chip.uid) throw AppError.badRequest('NFC_UID_UNCHANGED');
      await assertUidFree(tx, input.uid);
      await tx.nfcChip.update({ where: { id }, data: { uid: input.uid } });
      await recordAudit(tx, ctx, {
        action: 'NFC_CHIP_UID_CHANGED',
        targetType: 'NFC_CHIP',
        targetId: id,
        targetLabel: chipLabel({ uid: input.uid, account: chip.account }),
        detail: `${formatNfcUid(chip.uid)} → ${formatNfcUid(input.uid)} · Motif : ${input.reason}`,
        before: { uid: chip.uid },
        after: { uid: input.uid },
      });
    })
    .catch(uidConflict);
}

/**
 * Remplace la puce (perte, casse) : l'ancienne est désactivée définitivement et une nouvelle,
 * active, est associée au même client. Renvoie la nouvelle puce.
 */
export async function replaceChip(
  id: string,
  input: ReplaceNfcChipInput,
  ctx: RequestContext,
): Promise<NfcChipDto> {
  const created = await prisma()
    .$transaction(async (tx) => {
      const old = await findOrFail(tx, id);
      assertModifiable(old);
      await assertUidFree(tx, input.uid);
      const fresh = await tx.nfcChip.create({
        data: {
          uid: input.uid,
          label: input.label ?? old.label,
          accountId: old.accountId,
          createdById: ctx.adminId,
        },
        include: repo.chipInclude,
      });
      await tx.nfcChip.update({
        where: { id },
        data: {
          status: 'DEACTIVATED',
          statusReason: `Remplacée : ${input.reason}`,
          statusChangedAt: new Date(),
          replacedById: fresh.id,
        },
      });
      const detail = `${formatNfcUid(old.uid)} → ${formatNfcUid(fresh.uid)} · Motif : ${input.reason}`;
      await recordAudit(tx, ctx, {
        action: 'NFC_CHIP_REPLACED',
        targetType: 'NFC_CHIP',
        targetId: old.id,
        targetLabel: chipLabel(old),
        detail: `${detail} · ancienne puce désactivée`,
        before: { status: old.status },
        after: { status: 'DEACTIVATED', replacedBy: fresh.id },
      });
      await recordAudit(tx, ctx, {
        action: 'NFC_CHIP_REGISTERED',
        targetType: 'NFC_CHIP',
        targetId: fresh.id,
        targetLabel: chipLabel(fresh),
        detail: `Remplace la puce ${formatNfcUid(old.uid)}`,
        after: { uid: fresh.uid, accountId: fresh.accountId, status: fresh.status },
      });
      return fresh;
    })
    .catch(uidConflict);
  return (await toChipDtos([created]))[0]!;
}

// ── Statut ────────────────────────────────────────────────────

/** Suspendre, réactiver, bloquer, débloquer ou désactiver définitivement (motif obligatoire). */
export async function changeStatus(
  id: string,
  input: NfcChipStatusInput,
  ctx: RequestContext,
): Promise<void> {
  const rule = NFC_CHIP_ACTIONS[input.action];
  await prisma().$transaction(async (tx) => {
    const chip = await findOrFail(tx, id);
    assertModifiable(chip);
    if (!(rule.from as readonly string[]).includes(chip.status)) {
      throw AppError.conflict('NFC_CHIP_TRANSITION');
    }
    await tx.nfcChip.update({
      where: { id },
      data: { status: rule.to, statusReason: input.reason, statusChangedAt: new Date() },
    });
    await recordAudit(tx, ctx, {
      action: STATUS_AUDIT[input.action],
      targetType: 'NFC_CHIP',
      targetId: id,
      targetLabel: chipLabel(chip),
      detail: `${NFC_CHIP_STATUS_LABELS[chip.status]} → ${NFC_CHIP_STATUS_LABELS[rule.to]} · Motif : ${input.reason}`,
      before: { status: chip.status },
      after: { status: rule.to },
    });
  });
}

// ── Transactions (phase 2 : la table est alimentée par le moteur de paiement) ──

export function toTransactionDto(t: TransactionRow): NfcTransactionDto {
  return {
    id: t.id,
    createdAt: t.createdAt.toISOString(),
    chip: { id: t.chip.id, uid: t.chip.uid, label: t.chip.label },
    account: { id: t.account.id, displayName: accountDisplayName(t.account) },
    merchant: t.merchant
      ? { id: t.merchant.id, displayName: accountDisplayName(t.merchant) }
      : null,
    amount: t.amount.toString(),
    currency: t.currency,
    fee: t.fee.toString(),
    feePayer: t.feePayer,
    status: t.status,
    failureReason: t.failureReason,
  };
}

export async function listTransactions(
  q: ListNfcTransactionsQuery,
): Promise<NfcTransactionListResponse> {
  const db = prisma();
  const [rows, total, totals] = await Promise.all([
    repo.findTransactions(db, q, (q.page - 1) * q.pageSize, q.pageSize),
    repo.countTransactions(db, q),
    repo.feeTotals(db, q),
  ]);
  return {
    items: rows.map(toTransactionDto),
    page: q.page,
    pageSize: q.pageSize,
    total,
    feeTotals: totals.map((t) => ({
      currency: t.currency,
      total: (t._sum.fee ?? new Prisma.Decimal(0)).toString(),
    })),
  };
}
