/**
 * Envoi d'argent entre clients depuis l'espace web (C1, D44).
 *
 * Même devise de bout en bout, frais selon la grille « Transfert entre clients » payés par
 * l'expéditeur : expéditeur − (montant + frais), destinataire + montant, « Frais encaissés » + frais.
 * Confirmation par le code PIN (5 essais incorrects → 30 minutes de blocage, comme la connexion).
 */
import { Prisma } from '@prisma/client';
import type { Account } from '@prisma/client';
import { accountDisplayName, formatMoney, formatPhone } from '../../domain';
import type {
  SavedRecipientDto,
  SavedRecipientInput,
  SavedRecipientUpdateInput,
  SpaceTransactionDetailDto,
  TransferInput,
  TransferPreviewDto,
  TransferPreviewInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { verifyPassword } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import {
  ensureWallet,
  operationCurrency,
  operationFee,
  postTransaction,
  toAmount,
} from '../transactions/ledger';
import { kycLimits, once, reference } from '../transactions/transactions.service';
import type { BalanceCheck } from '../transactions/transactions.service';
import { isPinLocked, recordPinFailure } from './space-auth.service';
import { spaceTransaction } from './space.service';

/**
 * Destinataire d'un envoi : un client KinPay actif, autre que l'expéditeur. Un numéro inconnu, un
 * agent, un marchand ou un compte bloqué reçoivent la même réponse.
 */
async function findRecipient(db: Tx, senderId: string, phone: string): Promise<Account> {
  const recipient = await db.account.findUnique({ where: { phone } });
  if (recipient?.id === senderId) throw AppError.badRequest('TRANSFER_SELF');
  if (!recipient || recipient.type !== 'CLIENT' || recipient.status !== 'ACTIVE') {
    throw AppError.notFound('TRANSFER_RECIPIENT_NOT_FOUND');
  }
  return recipient;
}

/** Aperçu avant confirmation : destinataire, frais, total ; solde et plafond par envoi contrôlés. */
export async function previewTransfer(
  senderId: string,
  input: TransferPreviewInput,
): Promise<TransferPreviewDto> {
  const db = prisma();
  const sender = await db.account.findUniqueOrThrow({ where: { id: senderId } });
  const recipient = await findRecipient(db, senderId, input.phone);
  const currency = await operationCurrency(db, input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  const fee = await operationFee(db, 'P2P_TRANSFER', currency, amount);
  const total = amount.plus(fee);

  const [wallet, limit, saved] = await Promise.all([
    db.wallet.findUnique({
      where: { accountId_currency: { accountId: senderId, currency: currency.code } },
    }),
    db.kycLevelLimit.findUnique({
      where: { level_currency: { level: sender.kycLevel, currency: currency.code } },
    }),
    db.savedRecipient.findUnique({
      where: { ownerId_recipientId: { ownerId: senderId, recipientId: recipient.id } },
      select: { id: true },
    }),
  ]);
  if (limit?.perTransaction && amount.greaterThan(limit.perTransaction)) {
    throw AppError.conflict('KYC_LIMIT_TRANSACTION');
  }
  if ((wallet?.balance ?? new Prisma.Decimal(0)).lessThan(total)) {
    throw AppError.conflict('INSUFFICIENT_FUNDS');
  }
  return {
    recipient: { name: accountDisplayName(recipient), phone: recipient.phone },
    currency: currency.code,
    amount: amount.toFixed(),
    fee: fee.toFixed(),
    total: total.toFixed(),
    saved: !!saved,
  };
}

/** Code PIN de confirmation : un essai incorrect compte comme à la connexion. */
export async function confirmPin(
  senderId: string,
  pin: string,
  ctx: RequestContext,
): Promise<void> {
  const now = new Date();
  const sender = await prisma().account.findUnique({ where: { id: senderId } });
  if (!sender?.pinHash) throw AppError.unauthorized();
  if (isPinLocked(sender, now)) throw AppError.badRequest('TRANSFER_PIN_LOCKED');
  if (!(await verifyPassword(sender.pinHash, pin))) {
    const locked = await recordPinFailure(sender, now, ctx);
    throw AppError.badRequest(locked ? 'TRANSFER_PIN_LOCKED' : 'TRANSFER_PIN_INVALID');
  }
  if (sender.pinFailedCount > 0) {
    await prisma().account.update({ where: { id: senderId }, data: { pinFailedCount: 0 } });
  }
}

/** Envoi confirmé : renvoie la transaction telle que l'expéditeur la voit (reçu). */
export async function transfer(
  senderId: string,
  input: TransferInput,
  ctx: RequestContext,
): Promise<SpaceTransactionDetailDto> {
  await confirmPin(senderId, input.pin, ctx);
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);

  const result = await once(
    input.idempotencyKey,
    { type: 'TRANSFER', accountId: senderId, currency: currency.code, amount },
    async (tx) => {
      const sender = await tx.account.findUniqueOrThrow({ where: { id: senderId } });
      if (sender.status !== 'ACTIVE') throw AppError.forbidden('SPACE_ACCOUNT_BLOCKED');
      const recipient = await findRecipient(tx, senderId, input.phone);
      const fee = await operationFee(tx, 'P2P_TRANSFER', currency, amount);

      const from = await ensureWallet(tx, { accountId: sender.id }, currency.code);
      const to = await ensureWallet(tx, { accountId: recipient.id }, currency.code);
      const checks = [
        await kycLimits(tx, sender, {
          currency: currency.code,
          amount,
          walletId: from,
          initiated: true,
          credited: false,
        }),
        await kycLimits(tx, recipient, {
          currency: currency.code,
          amount,
          walletId: to,
          initiated: false,
          credited: true,
          balanceError: 'TRANSFER_RECIPIENT_LIMIT',
        }),
      ].filter((c): c is BalanceCheck => !!c);

      const legs = [
        { walletId: from, amount: amount.plus(fee).negated() },
        { walletId: to, amount },
      ];
      if (!fee.isZero()) {
        legs.push({
          walletId: await ensureWallet(tx, { internalKind: 'FEES' }, currency.code),
          amount: fee,
        });
      }
      const t = await postTransaction(tx, {
        type: 'TRANSFER',
        currency: currency.code,
        amount,
        fee,
        accountId: sender.id,
        recipientId: recipient.id,
        reason: input.note ?? null,
        idempotencyKey: input.idempotencyKey,
        createdById: null,
        legs,
        check: (balances) => checks.forEach((c) => c(balances)),
      });

      // Carnet : enregistré sur demande ; un destinataire déjà enregistré remonte en tête
      const now = new Date();
      if (input.saveRecipient) {
        await tx.savedRecipient.upsert({
          where: { ownerId_recipientId: { ownerId: sender.id, recipientId: recipient.id } },
          create: { ownerId: sender.id, recipientId: recipient.id, lastUsedAt: now },
          update: { lastUsedAt: now },
        });
      } else {
        await tx.savedRecipient.updateMany({
          where: { ownerId: sender.id, recipientId: recipient.id },
          data: { lastUsedAt: now },
        });
      }

      const money = (v: Prisma.Decimal) =>
        formatMoney(v.toFixed(), currency.code, currency.symbol, currency.decimals);
      await recordAudit(tx, ctx, {
        adminId: null,
        action: 'TRANSACTION_TRANSFERRED',
        targetType: 'ACCOUNT',
        targetId: sender.id,
        targetLabel: accountDisplayName(sender),
        detail: [
          reference(t),
          `${money(amount)} à ${accountDisplayName(recipient)} (${formatPhone(recipient.phone)})`,
          ...(fee.isZero() ? [] : [`Frais : ${money(fee)}`]),
        ].join(' · '),
        after: {
          transactionId: t.id,
          recipientId: recipient.id,
          currency: currency.code,
          amount: amount.toFixed(),
          fee: fee.toFixed(),
        },
      });
      return t;
    },
  );
  return spaceTransaction(senderId, result.id);
}

// ── Carnet de destinataires ───────────────────────────────────

const recipientInclude = {
  recipient: {
    select: { type: true, firstName: true, lastName: true, businessName: true, phone: true },
  },
} as const;

type RecipientRow = Prisma.SavedRecipientGetPayload<{ include: typeof recipientInclude }>;

function toRecipientDto(r: RecipientRow): SavedRecipientDto {
  return {
    id: r.id,
    name: accountDisplayName(r.recipient),
    phone: r.recipient.phone,
    nickname: r.nickname,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Carnet du client : derniers utilisés d'abord, puis les plus récemment ajoutés. */
export async function listRecipients(ownerId: string): Promise<SavedRecipientDto[]> {
  const rows = await prisma().savedRecipient.findMany({
    where: { ownerId },
    include: recipientInclude,
    orderBy: [{ lastUsedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
  });
  return rows.map(toRecipientDto);
}

export async function addRecipient(
  ownerId: string,
  input: SavedRecipientInput,
): Promise<SavedRecipientDto> {
  const db = prisma();
  const recipient = await findRecipient(db, ownerId, input.phone);
  try {
    const row = await db.savedRecipient.create({
      data: { ownerId, recipientId: recipient.id, nickname: input.nickname ?? null },
      include: recipientInclude,
    });
    return toRecipientDto(row);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('RECIPIENT_ALREADY_SAVED');
    }
    throw err;
  }
}

export async function updateRecipient(
  ownerId: string,
  id: string,
  input: SavedRecipientUpdateInput,
): Promise<SavedRecipientDto> {
  const db = prisma();
  const { count } = await db.savedRecipient.updateMany({
    where: { id, ownerId },
    data: { nickname: input.nickname ?? null },
  });
  if (count === 0) throw AppError.notFound();
  return toRecipientDto(
    await db.savedRecipient.findUniqueOrThrow({ where: { id }, include: recipientInclude }),
  );
}

export async function removeRecipient(ownerId: string, id: string): Promise<void> {
  const { count } = await prisma().savedRecipient.deleteMany({ where: { id, ownerId } });
  if (count === 0) throw AppError.notFound();
}
