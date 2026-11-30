import { createRoleSchema, updateRolePermissionsSchema } from '../../domain';
import type { Request, Response } from 'express';
import { param, parse, requestContext } from '../../lib/request';
import * as service from './roles.service';

export async function list(_req: Request, res: Response): Promise<void> {
  res.json(await service.listRoles());
}

export async function create(req: Request, res: Response): Promise<void> {
  const input = parse(createRoleSchema, req.body);
  res.status(201).json(await service.createRole(input, requestContext(req)));
}

export async function updatePermissions(req: Request, res: Response): Promise<void> {
  const input = parse(updateRolePermissionsSchema, req.body);
  res.json(await service.updateRolePermissions(param(req, 'id'), input, requestContext(req)));
}
