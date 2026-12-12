import type { Request, Response } from 'express';
import {
  adminMobileMoneySchema,
  listMobileMoneyQuerySchema,
  mobileMoneyQuoteQuerySchema,
  partnerCountryFeesSchema,
  partnerCurrencyRateSchema,
  spaceHostedDepositSchema,
  spaceMobileMoneyDepositSchema,
  spaceMobileMoneyWithdrawalSchema,
  updatePartnerCountrySchema,
} from '../../domain';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { logger } from '../../lib/logger';
import { param, parse, requestContext } from '../../lib/request';
import { validWebhookSignature } from '../../lib/saspay';
import type { PartnerStatus } from '../../lib/saspay';
import { confirmPin } from '../space/transfers.service';
import * as service from './mobile-money.service';
import * as countries from './partner-countries.service';

function accountId(req: Request): string {
  if (!req.account) throw AppError.unauthorized();
  return req.account.id;
}

// ── Espace client ──────────────────────────────────────────────

export async function availability(_req: Request, res: Response): Promise<void> {
  res.json(await service.availability());
}

export async function quote(req: Request, res: Response): Promise<void> {
  res.json(await service.quote(parse(mobileMoneyQuoteQuerySchema, req.query)));
}

export async function spaceDeposit(req: Request, res: Response): Promise<void> {
  const input = parse(spaceMobileMoneyDepositSchema, req.body);
  res.status(201).json(await service.spaceDeposit(accountId(req), input, requestContext(req)));
}

/**
 * Adresse de l'espace client vue par le navigateur (l'espace peut être servi sous plusieurs noms,
 * ex. app.kinpay.cd) : l'en-tête Origin s'il désigne ce même serveur, sinon WEB_ORIGIN.
 */
export function returnOrigin(req: Request): string {
  const fallback = env().WEB_ORIGIN.replace(/\/$/, '');
  const origin = req.get('origin');
  if (!origin) return fallback;
  try {
    const u = new URL(origin);
    if (u.hostname === req.hostname || u.origin === new URL(fallback).origin) return u.origin;
  } catch {
    // En-tête invalide : adresse par défaut
  }
  return fallback;
}

export async function spaceHostedDeposit(req: Request, res: Response): Promise<void> {
  const input = parse(spaceHostedDepositSchema, req.body);
  res
    .status(201)
    .json(
      await service.spaceHostedDeposit(
        accountId(req),
        input,
        returnOrigin(req),
        requestContext(req),
      ),
    );
}

export async function spaceWithdrawal(req: Request, res: Response): Promise<void> {
  const { pin, ...input } = parse(spaceMobileMoneyWithdrawalSchema, req.body);
  const ctx = requestContext(req);
  await confirmPin(accountId(req), pin, ctx);
  res.status(201).json(await service.spaceWithdrawal(accountId(req), input, ctx));
}

export async function spaceOperation(req: Request, res: Response): Promise<void> {
  res.json(await service.spaceOperation(accountId(req), param(req, 'id')));
}

// ── Console ────────────────────────────────────────────────────

export async function list(req: Request, res: Response): Promise<void> {
  res.json(await service.listOperations(parse(listMobileMoneyQuerySchema, req.query)));
}

export async function detail(req: Request, res: Response): Promise<void> {
  res.json(await service.adminOperation(param(req, 'id')));
}

export async function adminDeposit(req: Request, res: Response): Promise<void> {
  const input = parse(adminMobileMoneySchema, req.body);
  res.status(201).json(await service.adminDeposit(input, requestContext(req)));
}

export async function adminWithdrawal(req: Request, res: Response): Promise<void> {
  const input = parse(adminMobileMoneySchema, req.body);
  res.status(201).json(await service.adminWithdrawal(input, requestContext(req)));
}

// ── Notification du partenaire ─────────────────────────────────

const EVENT_STATUS: Record<string, PartnerStatus> = {
  'transaction.success': 'SUCCESS',
  'transaction.failed': 'FAILED',
  'transaction.cancelled': 'FAILED',
};

/**
 * POST /api/webhooks/saspay (corps brut). Répond toujours 200 : une notification non signée
 * (test d'accessibilité de l'URL à l'enregistrement du webhook), d'un autre environnement ou
 * d'un événement non suivi est simplement ignorée. Seule une notification signée agit, et le
 * statut est revérifié auprès du partenaire avant toute écriture.
 */
export async function saspayWebhook(req: Request, res: Response): Promise<void> {
  const secret = env().SASPAY_WEBHOOK_SECRET;
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const signed =
    !!secret &&
    validWebhookSignature(
      raw,
      req.header('x-webhook-signature'),
      req.header('x-webhook-timestamp'),
      secret,
    );
  if (!signed) {
    logger.warn({ event: req.header('x-webhook-event') }, 'Notification SasPay non signée ignorée');
    res.json({ received: true });
    return;
  }
  let payload: { event?: unknown; data?: { id?: unknown } };
  try {
    payload = JSON.parse(raw.toString('utf8')) as typeof payload;
  } catch {
    res.json({ received: true });
    return;
  }
  const status = typeof payload.event === 'string' ? EVENT_STATUS[payload.event] : undefined;
  const id = payload.data?.id;
  if (status && typeof id === 'string' && id) {
    await service.onPartnerEvent(id, status);
  }
  res.json({ received: true });
}

/** GET/HEAD sur l'URL du webhook : confirme qu'elle est en ligne. */
export function webhookAlive(_req: Request, res: Response): void {
  res.json({ status: 'ok' });
}

// ── Pays hors RDC (D47), dans les paramètres ───────────────────

export async function partnerCountries(_req: Request, res: Response): Promise<void> {
  res.json(await countries.listCountries());
}

export async function updatePartnerCountry(req: Request, res: Response): Promise<void> {
  await countries.updateCountry(
    param(req, 'code'),
    parse(updatePartnerCountrySchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function updatePartnerCountryFees(req: Request, res: Response): Promise<void> {
  const changed = await countries.updateCountryFees(
    param(req, 'code'),
    parse(partnerCountryFeesSchema, req.body),
    requestContext(req),
  );
  res.json({ changed: changed ? 1 : 0 });
}

export async function setPartnerCurrencyRate(req: Request, res: Response): Promise<void> {
  await countries.setCurrencyRate(
    param(req, 'code'),
    parse(partnerCurrencyRateSchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}
