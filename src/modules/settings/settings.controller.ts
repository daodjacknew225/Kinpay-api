import {
  createCurrencySchema,
  createExchangeRateSchema,
  currencyCodeSchema,
  rateAutomationSchema,
  updateCurrencySchema,
  updateFeesSchema,
  updateLimitsSchema,
  updateModuleSchema,
} from '../../domain';
import type { Request, Response } from 'express';
import { AppError } from '../../lib/app-error';
import { currentAdmin, param, parse, requestContext } from '../../lib/request';
import * as automation from './rate-automation.service';
import * as service from './settings.service';

export async function get(req: Request, res: Response): Promise<void> {
  res.json(await service.getSettings(currentAdmin(req)));
}

export function codeParam(req: Request): string {
  const code = currencyCodeSchema.safeParse(param(req, 'code'));
  if (!code.success) throw AppError.notFound();
  return code.data;
}

export async function currencyDetail(req: Request, res: Response): Promise<void> {
  res.json(await service.getCurrencyDetail(codeParam(req), currentAdmin(req)));
}

/** PUT /admin/settings/currencies/:code/logo — corps brut (image/png, image/jpeg, image/webp, image/svg+xml). */
export async function uploadLogo(req: Request, res: Response): Promise<void> {
  res.json(
    await service.setCurrencyLogo(
      codeParam(req),
      req.get('content-type'),
      req.body,
      requestContext(req),
    ),
  );
}

export async function removeLogo(req: Request, res: Response): Promise<void> {
  await service.removeCurrencyLogo(codeParam(req), requestContext(req));
  res.status(204).end();
}

export async function marketRate(req: Request, res: Response): Promise<void> {
  res.json(await service.getMarketRate(codeParam(req)));
}

export async function createCurrency(req: Request, res: Response): Promise<void> {
  await service.createCurrency(parse(createCurrencySchema, req.body), requestContext(req));
  res.status(201).end();
}

export async function updateCurrency(req: Request, res: Response): Promise<void> {
  const code = currencyCodeSchema.safeParse(param(req, 'code'));
  if (!code.success) throw AppError.notFound();
  await service.updateCurrency(
    code.data,
    parse(updateCurrencySchema, req.body),
    requestContext(req),
  );
  res.status(204).end();
}

export async function createExchangeRate(req: Request, res: Response): Promise<void> {
  await service.createExchangeRate(parse(createExchangeRateSchema, req.body), requestContext(req));
  res.status(204).end();
}

export async function updateFees(req: Request, res: Response): Promise<void> {
  const changed = await service.updateFees(parse(updateFeesSchema, req.body), requestContext(req));
  res.json({ changed });
}

export async function updateLimits(req: Request, res: Response): Promise<void> {
  const changed = await service.updateLimits(
    parse(updateLimitsSchema, req.body),
    requestContext(req),
  );
  res.json({ changed });
}

export async function updateModule(req: Request, res: Response): Promise<void> {
  const { enabled } = parse(updateModuleSchema, req.body);
  await service.setModuleEnabled(param(req, 'key'), enabled, requestContext(req));
  res.status(204).end();
}

// ── Cours automatiques (D48) ──

export async function rateAutomation(_req: Request, res: Response): Promise<void> {
  res.json(await automation.getAutomation());
}

export async function updateRateAutomation(req: Request, res: Response): Promise<void> {
  res.json(
    await automation.updateAutomation(parse(rateAutomationSchema, req.body), requestContext(req)),
  );
}

/** POST /admin/settings/rate-automation/run — « Mettre à jour maintenant ». */
export async function runRateAutomation(req: Request, res: Response): Promise<void> {
  await automation.runRateUpdate(requestContext(req));
  res.json(await automation.getAutomation());
}
