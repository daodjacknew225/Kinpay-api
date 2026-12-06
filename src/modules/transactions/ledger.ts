/**
 * Moteur du grand livre (D41) : partie double, verrous, idempotence.
 *
 * Chaque transaction porte des écritures signées dont la somme vaut zéro ; le solde d'un portefeuille
 * est mis à jour dans la même transaction SQL que ses écritures, sous verrou (SELECT … FOR UPDATE,
 * dans l'ordre des identifiants pour éviter les interblocages). Le solde d'un compte client, agent
 * ou marchand ne peut pas devenir négatif ; celui d'un compte interne (trésorerie…) le peut.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { InternalWalletKind, LedgerTransaction, LedgerTransactionType } from '@prisma/client';
import { AppError } from '../../lib/app-error';
import type { Tx } from '../../lib/prisma';

const ZERO = new Prisma.Decimal(0);

export type WalletOwner = { accountId: string } | { internalKind: InternalWalletKind };

export interface Leg {
  walletId: string;
  /** Montant signé : positif = crédit du portefeuille, négatif = débit. */
  amount: Prisma.Decimal;
}

export interface PostInput {
  type: LedgerTransactionType;
  currency: string;
  amount: Prisma.Decimal;
  fee?: Prisma.Decimal;
  commission?: Prisma.Decimal;
  accountId: string | null;
  externalRef?: string | null;
  reason?: string | null;
  reversesId?: string | null;
  idempotencyKey: string;
  createdById: string | null;
  legs: Leg[];
}

/** Devise utilisable pour une nouvelle opération : monnaie (pas crypto) active. */
export async function operationCurrency(tx: Tx, code: string) {
  const currency = await tx.currency.findUnique({ where: { code } });
  if (!currency || currency.kind !== 'FIAT' || !currency.isActive) {
    throw AppError.badRequest('WALLET_CURRENCY_INVALID');
  }
  return currency;
}

/** Montant en texte converti, en refusant plus de décimales que la devise n'en autorise. */
export function toAmount(value: string, decimals: number): Prisma.Decimal {
  const amount = new Prisma.Decimal(value);
  if (amount.decimalPlaces() > decimals) throw AppError.badRequest('AMOUNT_PRECISION');
  return amount;
}

/**
 * Portefeuille du propriétaire dans la devise, créé au besoin (nouvelle devise activée après la
 * création du compte). INSERT IGNORE : deux créations simultanées ne se gênent pas.
 */
export async function ensureWallet(tx: Tx, owner: WalletOwner, currency: string): Promise<string> {
  const accountId = 'accountId' in owner ? owner.accountId : null;
  const internalKind = 'internalKind' in owner ? owner.internalKind : null;
  const where = accountId ? { accountId, currency } : { internalKind, currency };
  const existing = await tx.wallet.findFirst({ where, select: { id: true } });
  if (existing) return existing.id;
  await tx.$executeRaw`
    INSERT IGNORE INTO portefeuilles (id, compte_id, type_interne, devise, solde, cree_le, modifie_le)
    VALUES (${randomUUID()}, ${accountId}, ${internalKind}, ${currency}, 0,
            CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`;
  const wallet = await tx.wallet.findFirstOrThrow({ where, select: { id: true } });
  return wallet.id;
}

/** Crée les portefeuilles d'un nouveau compte dans toutes les monnaies actives. */
export async function createAccountWallets(tx: Tx, accountId: string): Promise<void> {
  const currencies = await tx.currency.findMany({
    where: { kind: 'FIAT', isActive: true },
    select: { code: true },
  });
  if (currencies.length === 0) return;
  await tx.wallet.createMany({
    data: currencies.map((c) => ({ accountId, currency: c.code })),
    skipDuplicates: true,
  });
}

/** Ce qui doit être identique pour qu'un nouvel envoi avec la même clé soit le même. */
export interface IdempotencyFingerprint {
  type: LedgerTransactionType;
  accountId: string | null;
  reversesId?: string;
  currency?: string;
  amount?: Prisma.Decimal;
}

/**
 * Transaction déjà enregistrée avec cette clé : renvoyée telle quelle si elle décrit la même
 * opération (double clic, nouvel envoi après une coupure), refusée sinon.
 */
export async function findIdempotent(
  tx: Tx,
  key: string,
  expected: IdempotencyFingerprint,
): Promise<LedgerTransaction | null> {
  const existing = await tx.ledgerTransaction.findUnique({ where: { idempotencyKey: key } });
  if (!existing) return null;
  const same =
    existing.type === expected.type &&
    existing.accountId === expected.accountId &&
    (expected.reversesId === undefined || existing.reversesId === expected.reversesId) &&
    (expected.currency === undefined || existing.currency === expected.currency) &&
    (expected.amount === undefined || existing.amount.equals(expected.amount));
  if (!same) throw AppError.conflict('IDEMPOTENCY_CONFLICT');
  return existing;
}

/** Enregistre une transaction équilibrée et met à jour les soldes. */
export async function postTransaction(tx: Tx, input: PostInput): Promise<LedgerTransaction> {
  if (input.legs.length < 2) throw new Error('Une transaction compte au moins deux écritures.');
  const sum = input.legs.reduce((s, l) => s.plus(l.amount), ZERO);
  if (!sum.isZero())
    throw new Error('Transaction déséquilibrée : la somme des écritures doit être nulle.');
  if (input.legs.some((l) => l.amount.isZero())) throw new Error('Écriture de montant nul.');

  // Verrou des portefeuilles, dans l'ordre des identifiants
  const ids = [...new Set(input.legs.map((l) => l.walletId))].sort();
  const locked = await tx.$queryRaw<
    { id: string; compte_id: string | null; devise: string; solde: Prisma.Decimal }[]
  >`SELECT id, compte_id, devise, solde FROM portefeuilles
    WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  if (locked.length !== ids.length) throw new Error('Portefeuille introuvable.');

  const balances = new Map(locked.map((w) => [w.id, new Prisma.Decimal(w.solde)]));
  for (const w of locked) {
    if (w.devise !== input.currency) throw new Error('Portefeuille d’une autre devise.');
  }
  const after: { walletId: string; amount: Prisma.Decimal; balanceAfter: Prisma.Decimal }[] = [];
  for (const leg of input.legs) {
    const next = balances.get(leg.walletId)!.plus(leg.amount);
    balances.set(leg.walletId, next);
    after.push({ walletId: leg.walletId, amount: leg.amount, balanceAfter: next });
  }
  for (const w of locked) {
    if (w.compte_id && balances.get(w.id)!.isNegative()) {
      throw AppError.conflict('INSUFFICIENT_FUNDS');
    }
  }

  const created = await tx.ledgerTransaction.create({
    data: {
      type: input.type,
      currency: input.currency,
      amount: input.amount,
      fee: input.fee ?? ZERO,
      commission: input.commission ?? ZERO,
      accountId: input.accountId,
      externalRef: input.externalRef ?? null,
      reason: input.reason ?? null,
      reversesId: input.reversesId ?? null,
      idempotencyKey: input.idempotencyKey,
      createdById: input.createdById,
    },
  });
  await tx.ledgerEntry.createMany({
    data: after.map((e) => ({
      transactionId: created.id,
      walletId: e.walletId,
      amount: e.amount,
      balanceAfter: e.balanceAfter,
    })),
  });
  for (const [walletId, balance] of balances) {
    await tx.wallet.update({ where: { id: walletId }, data: { balance } });
  }
  return created;
}

/**
 * Conflit d'unicité à l'enregistrement : même clé envoyée deux fois en même temps, ou deux
 * contre-passations simultanées de la même transaction. Renvoie la contrainte en cause.
 */
export function uniqueViolation(err: unknown): 'IDEMPOTENCY' | 'REVERSAL' | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return null;
  const target = JSON.stringify(err.meta?.['target'] ?? '');
  if (target.includes('idempot')) return 'IDEMPOTENCY';
  if (target.includes('annule') || target.includes('reverses')) return 'REVERSAL';
  return null;
}

/** Interblocage ou attente de verrou trop longue (MariaDB 1213 / 1205) : la transaction peut être rejouée. */
function isDeadlock(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (err.code === 'P2034') return true;
  const code = String(err.meta?.['code'] ?? '');
  return err.code === 'P2010' && (code === '1213' || code === '1205');
}

/**
 * Rejoue une transaction annulée par MariaDB pour interblocage (opérations simultanées sur les
 * mêmes portefeuilles) : rien n'a été écrit, la reprise est sans risque.
 */
export async function retryOnDeadlock<T>(run: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (err) {
      if (i >= attempts || !isDeadlock(err)) throw err;
      await new Promise((r) => setTimeout(r, 20 * i + Math.floor(Math.random() * 30)));
    }
  }
}
