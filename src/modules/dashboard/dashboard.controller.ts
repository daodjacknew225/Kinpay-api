import type { Request, Response } from 'express';
import { currentAdmin } from '../../lib/request';
import { buildDashboard } from './dashboard.service';

/** GET /api/admin/dashboard — indicateurs du tableau de bord (D38). */
export async function get(req: Request, res: Response): Promise<void> {
  res.json(await buildDashboard(currentAdmin(req)));
}
