import { inviteAdminSchema, listAdminsQuerySchema, updateAdminSchema } from '../../domain';
import type { Request, Response } from 'express';
import { currentAdmin, param, parse, requestContext } from '../../lib/request';
import * as service from './admins.service';

export async function list(req: Request, res: Response): Promise<void> {
  const query = parse(listAdminsQuerySchema, req.query);
  res.json(await service.listAdmins(query));
}

export async function invite(req: Request, res: Response): Promise<void> {
  const input = parse(inviteAdminSchema, req.body);
  res.status(201).json(await service.inviteAdmin(input, currentAdmin(req), requestContext(req)));
}

export async function update(req: Request, res: Response): Promise<void> {
  const input = parse(updateAdminSchema, req.body);
  res.json(
    await service.updateAdmin(param(req, 'id'), input, currentAdmin(req), requestContext(req)),
  );
}
