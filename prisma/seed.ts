/**
 * npm run db:seed — données de départ + Super Admin initial.
 * Le nom, l'e-mail et le mot de passe du Super Admin viennent des variables SEED_ADMIN_* ;
 * il devra changer son mot de passe à la première connexion.
 */
import { SUPER_ADMIN_ROLE_KEY, emailSchema, passwordSchema } from '../src/domain';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/crypto';
import { seedBase } from './seed-base';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || value === 'change-me') {
    throw new Error(`Variable d'environnement ${name} manquante (voir .env.example).`);
  }
  return value;
}

async function main(): Promise<void> {
  const db = new PrismaClient();
  try {
    await seedBase(db);

    const email = emailSchema.parse(required('SEED_ADMIN_EMAIL'));
    const password = required('SEED_ADMIN_PASSWORD');
    const check = passwordSchema.safeParse(password);
    if (!check.success)
      throw new Error(`SEED_ADMIN_PASSWORD invalide : ${check.error.issues[0]?.message}`);

    const existing = await db.admin.findUnique({ where: { email } });
    if (existing) {
      process.stdout.write(`Super Admin ${email} déjà présent : inchangé.\n`);
    } else {
      const role = await db.role.findUniqueOrThrow({ where: { key: SUPER_ADMIN_ROLE_KEY } });
      await db.admin.create({
        data: {
          firstName: required('SEED_ADMIN_FIRSTNAME'),
          lastName: required('SEED_ADMIN_LASTNAME'),
          email,
          passwordHash: await hashPassword(password),
          roleId: role.id,
          status: 'ACTIVE',
          mustChangePassword: true,
        },
      });
      process.stdout.write(
        `Super Admin ${email} créé (changement de mot de passe à la première connexion).\n`,
      );
    }
    process.stdout.write('Données de départ en place.\n');
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
});
