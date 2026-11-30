/**
 * Données de départ communes à toutes les installations (production comprise) et aux tests.
 * Idempotent : peut être relancé sans dupliquer ni écraser les réglages saisis depuis l'admin.
 */
import {
  ALL_PERMISSIONS,
  FEE_OPERATIONS,
  SITE_SETTING_KEYS,
  SUPER_ADMIN_ROLE_KEY,
  parsePermissionKey,
} from '../src/domain';
import type { FeeOperation, FeePayer, PermissionKey } from '../src/domain';
import type { PrismaClient } from '@prisma/client';

interface RoleSeed {
  key: string | null;
  name: string;
  description: string;
  permissions: PermissionKey[] | 'ALL';
}

/** Matrice des rôles du seed — voir docs/DECISIONS.md (D3). */
export const SEED_ROLES: RoleSeed[] = [
  {
    key: SUPER_ADMIN_ROLE_KEY,
    name: 'Super Admin',
    description: 'Accès complet à la console, y compris les administrateurs et les rôles',
    permissions: 'ALL',
  },
  {
    key: null,
    name: 'Opérations',
    description: 'Suit les comptes et le support au quotidien',
    permissions: [
      'DASHBOARD:VIEW',
      'ACCOUNTS:VIEW',
      'ACCOUNTS:EDIT',
      'KYC:VIEW',
      'CURRENCIES:VIEW',
      'FEES:VIEW',
      'MODULES:VIEW',
      'AUDIT:VIEW',
      'SUPPORT:VIEW',
      'SUPPORT:EDIT',
    ],
  },
  {
    key: null,
    name: 'Conformité',
    description: 'Valide les dossiers KYC et surveille les comptes',
    permissions: [
      'DASHBOARD:VIEW',
      'ACCOUNTS:VIEW',
      'ACCOUNTS:EDIT',
      'KYC:VIEW',
      'KYC:EDIT',
      'KYC:APPROVE',
      'CURRENCIES:VIEW',
      'FEES:VIEW',
      'AUDIT:VIEW',
      'SUPPORT:VIEW',
      'SUPPORT:EDIT',
    ],
  },
  {
    key: null,
    name: 'Finance',
    description: 'Gère les devises, les taux de change et la grille de frais',
    permissions: [
      'DASHBOARD:VIEW',
      'ACCOUNTS:VIEW',
      'CURRENCIES:VIEW',
      'CURRENCIES:EDIT',
      'FEES:VIEW',
      'FEES:EDIT',
      'MODULES:VIEW',
      'AUDIT:VIEW',
    ],
  },
  {
    key: null,
    name: 'Support',
    description: 'Répond aux clients et consulte leurs comptes',
    permissions: ['DASHBOARD:VIEW', 'ACCOUNTS:VIEW', 'KYC:VIEW', 'SUPPORT:VIEW', 'SUPPORT:EDIT'],
  },
];

/** Modules : tous désactivés (phase 2 et au-delà) — docs/DECISIONS.md (D2). */
export const SEED_MODULES = [
  { key: 'customer-signup', name: 'Inscription des clients', phase: 2 },
  { key: 'transfers', name: 'Transferts et QR', phase: 3 },
  { key: 'deposits-withdrawals', name: 'Dépôts et retraits', phase: 3 },
  { key: 'merchant-payments', name: 'Paiements marchands', phase: 5 },
  { key: 'agent-network', name: 'Réseau d’agents', phase: 5 },
  { key: 'bills-airtime', name: 'Factures et recharge', phase: 6 },
  { key: 'currency-exchange', name: 'Change CDF / USD', phase: 6 },
  { key: 'customer-support', name: 'Support client', phase: 6 },
] as const;

const FEE_PAYER_BY_OPERATION: Record<FeeOperation, FeePayer> = {
  P2P_TRANSFER: 'SENDER',
  MERCHANT_PAYMENT: 'MERCHANT',
  MOBILE_MONEY_DEPOSIT: 'CLIENT',
  MOBILE_MONEY_WITHDRAWAL: 'CLIENT',
  AGENT_WITHDRAWAL: 'CLIENT',
  CURRENCY_EXCHANGE: 'CLIENT',
  BILL_PAYMENT: 'CLIENT',
  AIRTIME: 'CLIENT',
};

export async function seedBase(db: PrismaClient): Promise<void> {
  // Permissions : 11 écrans × 4 actions
  for (const p of ALL_PERMISSIONS) {
    await db.permission.upsert({
      where: { screen_action: { screen: p.screen, action: p.action } },
      update: {},
      create: { screen: p.screen, action: p.action },
    });
  }
  const permissions = await db.permission.findMany();
  const permissionId = (key: PermissionKey) => {
    const { screen, action } = parsePermissionKey(key);
    return permissions.find((p) => p.screen === screen && p.action === action)!.id;
  };

  // Rôles : créés s'ils n'existent pas ; les permissions du Super Admin sont toujours complètes.
  for (const r of SEED_ROLES) {
    const existing = await db.role.findUnique({ where: { name: r.name } });
    const role =
      existing ??
      (await db.role.create({
        data: { key: r.key, name: r.name, description: r.description, isSystem: true },
      }));
    const keys =
      r.permissions === 'ALL'
        ? permissions.map((p) => `${p.screen}:${p.action}` as PermissionKey)
        : r.permissions;
    if (!existing || r.permissions === 'ALL') {
      await db.rolePermission.createMany({
        data: keys.map((k) => ({ roleId: role.id, permissionId: permissionId(k) })),
        skipDuplicates: true,
      });
    }
  }

  // Devises
  await db.currency.upsert({
    where: { code: 'CDF' },
    update: {},
    create: { code: 'CDF', name: 'Franc congolais', symbol: 'FC', isDefault: true, isActive: true },
  });
  await db.currency.upsert({
    where: { code: 'USD' },
    update: {},
    create: {
      code: 'USD',
      name: 'Dollar américain',
      symbol: '$',
      isDefault: false,
      isActive: true,
    },
  });

  // Plafonds KYC : valeurs nulles, saisies par KinPay
  for (const level of [0, 1, 2]) {
    for (const currency of ['CDF', 'USD']) {
      await db.kycLevelLimit.upsert({
        where: { level_currency: { level, currency } },
        update: {},
        create: { level, currency },
      });
    }
  }

  // Grille de frais : une ligne par opération et par devise, montants à définir
  for (const operation of FEE_OPERATIONS) {
    for (const currency of ['CDF', 'USD']) {
      const exists = await db.fee.findFirst({ where: { operation, currency } });
      if (!exists) {
        await db.fee.create({
          data: { operation, currency, payer: FEE_PAYER_BY_OPERATION[operation] },
        });
      }
    }
  }

  // Modules : tous désactivés
  for (const m of SEED_MODULES) {
    await db.module.upsert({
      where: { key: m.key },
      update: {},
      create: { key: m.key, name: m.name, phase: m.phase, enabled: false },
    });
  }

  // Textes du site public : vides (affichés entre crochets)
  for (const key of SITE_SETTING_KEYS) {
    await db.siteSetting.upsert({ where: { key }, update: {}, create: { key, value: null } });
  }
}
