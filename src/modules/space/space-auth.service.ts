import { randomInt } from 'node:crypto';
import {
  ACCOUNT_TYPE_LABELS,
  ACTIVATION_CODE_LENGTH,
  accountDisplayName,
  formatDate,
  formatPhone,
} from '../../domain';
import type {
  ActivateInput,
  ActivationCodeDto,
  ChangePinInput,
  KycLevel,
  SignupInput,
  SpaceLoginInput,
  SpaceMeDto,
} from '../../domain';
import type { Account } from '@prisma/client';
import { AppError } from '../../lib/app-error';
import { hashPassword, verifyDummyPassword, verifyPassword } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import { signedFileUrl } from '../../lib/storage';
import type { RequestContext } from '../../lib/request';
import { approvedSelfies } from '../accounts/accounts.repository';
import { recordAudit } from '../audit/audit.service';
import { createAccountWallets } from '../transactions/ledger';
import { revokeAccountSessions } from './space-token.service';

/** 5 essais incorrects consécutifs (code PIN ou code d'activation) → connexion bloquée 30 min. */
export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCK_MS = 30 * 60 * 1000;
/** Durée de validité d'un code d'activation remis en main propre. */
export const ACTIVATION_CODE_TTL_DAYS = 7;

/**
 * Photo du titulaire, comme sur la console (D33) : téléversée par l'équipe, sinon son propre selfie du
 * dernier dossier KYC validé. Un marchand n'a que son logo téléversé (D40).
 */
export async function spacePhotoUrl(a: Account): Promise<string | null> {
  if (a.photoKey) return signedFileUrl(a.photoKey).url;
  if (a.type === 'MERCHANT') return null;
  const selfie = (await approvedSelfies(prisma(), [a.id])).get(a.id);
  return selfie ? signedFileUrl(selfie).url : null;
}

export function toSpaceMe(a: Account, photoUrl: string | null): SpaceMeDto {
  return {
    id: a.id,
    type: a.type,
    displayName: accountDisplayName(a),
    firstName: a.firstName,
    lastName: a.lastName,
    businessName: a.businessName,
    phone: a.phone,
    email: a.email,
    kycLevel: a.kycLevel as KycLevel,
    createdAt: a.createdAt.toISOString(),
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    photoUrl,
  };
}

const locked = (a: Account, now: Date) => !!a.pinLockedUntil && a.pinLockedUntil > now;
export const isPinLocked = locked;

/**
 * Essai incorrect : compteur + 1 ; au 5e, blocage de 30 minutes (journalisé). Renvoie vrai si cet
 * essai bloque le code PIN.
 */
async function recordFailure(a: Account, now: Date, ctx: RequestContext): Promise<boolean> {
  // Si un blocage précédent a expiré, le compteur repart de zéro.
  const attempts = (a.pinLockedUntil ? 0 : a.pinFailedCount) + 1;
  const lock = attempts >= MAX_PIN_ATTEMPTS;
  await prisma().$transaction(async (tx) => {
    await tx.account.update({
      where: { id: a.id },
      data: lock
        ? { pinFailedCount: 0, pinLockedUntil: new Date(now.getTime() + PIN_LOCK_MS) }
        : { pinFailedCount: attempts, pinLockedUntil: null },
    });
    if (lock) {
      await recordAudit(tx, ctx, {
        adminId: null,
        action: 'ACCOUNT_LOGIN_LOCKED',
        targetType: 'ACCOUNT',
        targetId: a.id,
        targetLabel: accountDisplayName(a),
        detail: `${MAX_PIN_ATTEMPTS} essais incorrects : connexion bloquée 30 minutes`,
      });
    }
  });
  return lock;
}
export const recordPinFailure = recordFailure;

// ── Inscription en ligne ──────────────────────────────────────

/**
 * Un client s'inscrit seul (D43) : compte actif mais pas encore activé (aucun code PIN).
 * Il ne pourra se connecter qu'avec le code d'activation remis après contrôle de sa pièce d'identité.
 */
export async function signup(input: SignupInput, ctx: RequestContext): Promise<void> {
  await prisma().$transaction(async (tx) => {
    if (await tx.account.findUnique({ where: { phone: input.phone }, select: { id: true } })) {
      throw AppError.conflict('PHONE_ALREADY_USED');
    }
    const account = await tx.account.create({
      data: {
        type: 'CLIENT',
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        email: input.email ?? null,
        pinResetRequired: true,
        createdById: null,
      },
    });
    await createAccountWallets(tx, account.id);
    await recordAudit(tx, ctx, {
      adminId: null,
      action: 'ACCOUNT_SIGNED_UP',
      targetType: 'ACCOUNT',
      targetId: account.id,
      targetLabel: accountDisplayName(account),
      detail: `${ACCOUNT_TYPE_LABELS.CLIENT} · ${formatPhone(account.phone)}`,
      after: { type: account.type, phone: account.phone, email: account.email },
    });
  });
}

// ── Code d'activation (console) ───────────────────────────────

/**
 * Code à usage unique remis en main propre par un agent ou l'administration (D43), après contrôle
 * de la pièce d'identité. Sert aussi en cas de code PIN oublié. Remplace tout code non utilisé.
 */
export async function issueActivationCode(
  accountId: string,
  ctx: RequestContext,
): Promise<ActivationCodeDto> {
  const code = String(randomInt(0, 10 ** ACTIVATION_CODE_LENGTH)).padStart(
    ACTIVATION_CODE_LENGTH,
    '0',
  );
  const hash = await hashPassword(code);
  const expiresAt = new Date(Date.now() + ACTIVATION_CODE_TTL_DAYS * 86_400_000);
  await prisma().$transaction(async (tx) => {
    const account = await tx.account.findUnique({ where: { id: accountId } });
    if (!account) throw AppError.notFound();
    if (account.status === 'BLOCKED') throw AppError.conflict('ACTIVATION_CODE_ACCOUNT_BLOCKED');
    const { count: replaced } = await tx.accountActivationCode.deleteMany({
      where: { accountId, usedAt: null },
    });
    await tx.accountActivationCode.create({
      data: { accountId, hash, expiresAt, createdById: ctx.adminId },
    });
    // Identité contrôlée en personne : le blocage après 5 essais incorrects est levé
    if (account.pinLockedUntil || account.pinFailedCount) {
      await tx.account.update({
        where: { id: accountId },
        data: { pinFailedCount: 0, pinLockedUntil: null },
      });
    }
    await recordAudit(tx, ctx, {
      action: 'ACCOUNT_ACTIVATION_CODE_ISSUED',
      targetType: 'ACCOUNT',
      targetId: accountId,
      targetLabel: accountDisplayName(account),
      detail: [
        `Valable jusqu’au ${formatDate(expiresAt)}`,
        account.pinHash ? 'code PIN oublié' : null,
        replaced ? 'remplace le code précédent' : null,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

// ── Activation, connexion, code PIN ───────────────────────────

/** Première connexion (ou code PIN oublié) : code d'activation valide → nouveau code PIN. */
export async function activate(input: ActivateInput, ctx: RequestContext): Promise<Account> {
  const db = prisma();
  const now = new Date();
  const account = await db.account.findUnique({ where: { phone: input.phone } });
  const code = account
    ? await db.accountActivationCode.findFirst({
        where: { accountId: account.id, usedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
      })
    : null;

  if (!account || locked(account, now) || !code) {
    await verifyDummyPassword(input.code);
    if (account && !locked(account, now)) await recordFailure(account, now, ctx);
    throw AppError.unauthorized('ACTIVATION_CODE_INVALID');
  }
  if (!(await verifyPassword(code.hash, input.code))) {
    await recordFailure(account, now, ctx);
    throw AppError.unauthorized('ACTIVATION_CODE_INVALID');
  }
  if (account.status === 'BLOCKED') throw AppError.forbidden('SPACE_ACCOUNT_BLOCKED');

  const pinHash = await hashPassword(input.pin);
  return db.$transaction(async (tx) => {
    // Usage unique, même en cas de double envoi simultané
    const { count } = await tx.accountActivationCode.updateMany({
      where: { id: code.id, usedAt: null },
      data: { usedAt: now },
    });
    if (count === 0) throw AppError.unauthorized('ACTIVATION_CODE_INVALID');
    const firstTime = !account.activatedAt;
    const updated = await tx.account.update({
      where: { id: account.id },
      data: {
        pinHash,
        pinResetRequired: false,
        pinFailedCount: 0,
        pinLockedUntil: null,
        activatedAt: account.activatedAt ?? now,
        lastLoginAt: now,
      },
    });
    // Un nouveau code PIN ferme les sessions ouvertes avec l'ancien
    await revokeAccountSessions(tx, account.id);
    await recordAudit(tx, ctx, {
      adminId: null,
      action: 'ACCOUNT_ACTIVATED',
      targetType: 'ACCOUNT',
      targetId: account.id,
      targetLabel: accountDisplayName(account),
      detail: firstTime ? 'Première activation de l’espace' : 'Nouveau code PIN choisi',
    });
    return updated;
  });
}

/**
 * Connexion par téléphone et code PIN. Message identique que le numéro existe ou non ;
 * un compte bloqué ne l'apprend qu'après un code PIN correct.
 */
export async function login(input: SpaceLoginInput, ctx: RequestContext): Promise<Account> {
  const db = prisma();
  const now = new Date();
  const account = await db.account.findUnique({ where: { phone: input.phone } });

  if (!account?.pinHash || locked(account, now)) {
    await verifyDummyPassword(input.pin);
    throw AppError.unauthorized('SPACE_INVALID_CREDENTIALS');
  }
  if (!(await verifyPassword(account.pinHash, input.pin))) {
    await recordFailure(account, now, ctx);
    throw AppError.unauthorized('SPACE_INVALID_CREDENTIALS');
  }
  if (account.status === 'BLOCKED') throw AppError.forbidden('SPACE_ACCOUNT_BLOCKED');

  return db.account.update({
    where: { id: account.id },
    data: { pinFailedCount: 0, pinLockedUntil: null, lastLoginAt: now },
  });
}

/** Changement du code PIN depuis l'espace : les autres sessions du titulaire sont fermées. */
export async function changePin(
  accountId: string,
  sessionFamilyId: string,
  input: ChangePinInput,
  ctx: RequestContext,
): Promise<void> {
  const db = prisma();
  const now = new Date();
  const account = await db.account.findUnique({ where: { id: accountId } });
  if (!account?.pinHash) throw AppError.unauthorized();
  if (locked(account, now)) throw AppError.badRequest('INVALID_CURRENT_PIN');
  if (!(await verifyPassword(account.pinHash, input.currentPin))) {
    await recordFailure(account, now, ctx);
    throw AppError.badRequest('INVALID_CURRENT_PIN');
  }
  const pinHash = await hashPassword(input.newPin);
  await db.$transaction(async (tx) => {
    await tx.account.update({
      where: { id: accountId },
      data: { pinHash, pinFailedCount: 0, pinLockedUntil: null, pinResetRequired: false },
    });
    await revokeAccountSessions(tx, accountId, sessionFamilyId);
    await recordAudit(tx, ctx, {
      adminId: null,
      action: 'ACCOUNT_PIN_CHANGED',
      targetType: 'ACCOUNT',
      targetId: accountId,
      targetLabel: accountDisplayName(account),
      detail: 'Les autres sessions du titulaire ont été fermées',
    });
  });
}
