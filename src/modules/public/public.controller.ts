import { SITE_SETTING_KEYS } from '../../domain';
import type { SiteSettingKey } from '../../domain';
import type { Request, Response } from 'express';
import { prisma } from '../../lib/prisma';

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
