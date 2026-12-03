import { SITE_SETTING_KEYS } from '../../domain';
import type { SiteSettingKey } from '../../domain';
import type { Request, Response } from 'express';
import { AppError } from '../../lib/app-error';
import { logoContentType } from '../../lib/currency-logo';
import { prisma } from '../../lib/prisma';
import { openFile } from '../../lib/storage';
import { codeParam } from '../settings/settings.controller';
import { currencyLogoKey } from '../settings/settings.service';

/** GET /api/public/site-settings — textes du site public (null = non renseigné, affiché entre crochets). */
export async function siteSettings(_req: Request, res: Response): Promise<void> {
  const rows = await prisma().siteSetting.findMany({
    where: { key: { in: [...SITE_SETTING_KEYS] } },
  });
  const values = Object.fromEntries(SITE_SETTING_KEYS.map((k) => [k, null])) as Record<
    SiteSettingKey,
    string | null
  >;
  for (const row of rows) values[row.key as SiteSettingKey] = row.value?.trim() ? row.value : null;
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(values);
}

/**
 * GET /api/public/currencies/:code/logo — logo d'une devise (D31). Public : il sert aussi au site
 * et à l'application. L'adresse porte une version (?v=…) : le navigateur peut le garder une journée.
 * Un SVG est servi avec une politique de sécurité qui interdit tout script.
 */
export async function currencyLogo(req: Request, res: Response): Promise<void> {
  const key = await currencyLogoKey(codeParam(req));
  const type = key ? logoContentType(key) : null;
  const file = key && type ? await openFile(key) : null;
  if (!file || !type) throw AppError.notFound();
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  );
  file.stream.pipe(res);
}
