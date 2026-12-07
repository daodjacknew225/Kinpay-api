import type { RequestHandler } from 'express';
import { AppError } from '../lib/app-error';
import { prisma } from '../lib/prisma';
import { verifyAccountAccessToken } from '../modules/space/space-token.service';

/**
 * Exige le jeton d'accès d'un titulaire (espaces web, D43). Le compte est relu à chaque requête :
 * un compte bloqué ou dont le code PIN a été effacé perd l'accès immédiatement.
 */
export const authenticateAccount: RequestHandler = async (req, _res, next) => {
  const header = req.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!token) throw AppError.unauthorized();

  const payload = verifyAccountAccessToken(token);
  if (!payload) throw AppError.unauthorized();

  const account = await prisma().account.findUnique({
    where: { id: payload.accountId },
    select: { id: true, type: true, status: true, pinHash: true },
  });
  if (!account || account.status !== 'ACTIVE' || !account.pinHash) {
    throw AppError.unauthorized();
  }

  req.account = { id: account.id, type: account.type, sessionFamilyId: payload.familyId };
  next();
};
