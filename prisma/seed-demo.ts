/**
 * npm run seed:demo — données FICTIVES pour les démonstrations. Ne jamais lancer en production.
 * Sprint 1 : un administrateur par rôle, pour tester le masquage des écrans.
 * Sprint 2 : clients, agents et marchands fictifs, avec dossiers KYC, blocages et notes.
 */
import { passwordSchema } from '../src/domain';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/crypto';
import { seedBase } from './seed-base';
import { seedDemoAccounts } from './seed-demo-accounts';

const DEMO_ADMINS = [
  {
    firstName: 'Merveille',
    lastName: 'Lukusa',
    email: 'm.lukusa@demo.kinpay.cd',
    role: 'Conformité',
  },
  { firstName: 'Daniel', lastName: 'Kalala', email: 'd.kalala@demo.kinpay.cd', role: 'Opérations' },
  { firstName: 'Ruth', lastName: 'Nsimba', email: 'r.nsimba@demo.kinpay.cd', role: 'Finance' },
  { firstName: 'Joseph', lastName: 'Mbala', email: 'j.mbala@demo.kinpay.cd', role: 'Support' },
];

async function main(): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('seed:demo est interdit en production.');
  }
  const password = process.env['SEED_DEMO_PASSWORD'];
  if (!password || !passwordSchema.safeParse(password).success) {
    throw new Error(
      'SEED_DEMO_PASSWORD manquant ou trop faible (4 caractères, une lettre, un chiffre).',
    );
  }

  const db = new PrismaClient();
  try {
    await seedBase(db);
    const passwordHash = await hashPassword(password);
    for (const a of DEMO_ADMINS) {
      const role = await db.role.findUniqueOrThrow({ where: { name: a.role } });
      await db.admin.upsert({
        where: { email: a.email },
        update: {},
        create: {
          firstName: a.firstName,
          lastName: a.lastName,
          email: a.email,
          passwordHash,
          roleId: role.id,
          status: 'ACTIVE',
        },
      });
      process.stdout.write(`  ${a.role.padEnd(12)} ${a.email}\n`);
    }
    process.stdout.write(
      'Administrateurs de démonstration en place (mot de passe : SEED_DEMO_PASSWORD).\n',
    );
    const accounts = await seedDemoAccounts(db);
    process.stdout.write(`Comptes de démonstration ajoutés : ${accounts}.\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
});
