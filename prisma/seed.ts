import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { hashSync } from 'bcryptjs';
import { ensureEventsGateRow, ensureEventQuotePricingGateRow } from '../src/lib/eventos/gate-row';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required to run the seed script');
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const DEFAULT_CLUB = {
  name: 'Institución Libres',
  slug: 'institucion-libres',
  commissionType: 'PERCENTAGE',
  commissionValue: 0,
  status: 'ACTIVE',
} as const;

// Canonical SiteConfig keys per institution. `commission_rate` is gone (superseded by
// Club.commissionValue); `bank_holder` and `whatsapp_access_token` are canonical
// (legacy `bank_account_holder` / `whatsapp_token` variants are merged by the
// backfill script and must not be re-created here).
const SITE_CONFIG_KEYS = [
  'bank_alias',
  'bank_cbu',
  'bank_cuit',
  'bank_name',
  'bank_holder',
  'whatsapp_phone_number_id',
  'whatsapp_access_token',
  'whatsapp_template_name',
];

async function main() {
  const adminEmail = 'admin@libres.com';
  const existingAdmin = await prisma.adminUser.findUnique({
    where: { email: adminEmail },
  });

  if (!existingAdmin) {
    await prisma.adminUser.create({
      data: {
        email: adminEmail,
        name: 'Administrador',
        passwordHash: hashSync('admin123', 10),
        role: 'SUPER_ADMIN',
      },
    });
    console.log('Initial SUPER_ADMIN user created.');
  }

  const club = await prisma.club.upsert({
    where: { slug: DEFAULT_CLUB.slug },
    update: {},
    create: {
      ...DEFAULT_CLUB,
      commissionType: DEFAULT_CLUB.commissionType,
    },
  });
  console.log(`Default institution ensured: ${club.name} (${club.slug}).`);

  const plans = [
    { name: 'ADULT', amount: 15000, description: 'Socio adulto' },
    { name: 'FAMILY', amount: 22000, description: 'Grupo familiar' },
    { name: 'MINOR', amount: 8000, description: 'Socio menor' },
  ];

  for (const plan of plans) {
    await prisma.plan.upsert({
      where: { clubId_name: { clubId: club.id, name: plan.name } },
      update: {},
      create: { ...plan, clubId: club.id },
    });
  }
  console.log(`Default plans ensured for institution ${club.slug}.`);

  // Platform SaaS plan catalog (idempotent by name).
  const saasPlans = [
    { name: 'Hasta 50 socios', minMembers: 0, maxMembers: 50, priceArs: 0, highlight: false },
    { name: '51 a 200 socios', minMembers: 51, maxMembers: 200, priceArs: 35000, highlight: true },
    { name: '201 a 800 socios', minMembers: 201, maxMembers: 800, priceArs: 85000, highlight: false },
  ];

  for (const plan of saasPlans) {
    await prisma.saasPlan.upsert({
      where: { name: plan.name },
      update: {
        minMembers: plan.minMembers,
        maxMembers: plan.maxMembers,
        priceArs: plan.priceArs,
        highlight: plan.highlight,
      },
      create: plan,
    });
  }
  console.log('Platform SaaS plan catalog ensured.');

  for (const key of SITE_CONFIG_KEYS) {
    await prisma.siteConfig.upsert({
      where: { clubId_key: { clubId: club.id, key } },
      update: {},
      create: { clubId: club.id, key, value: '' },
    });
  }
  console.log(`Site config keys ensured for institution ${club.slug}.`);

  // Platform-level events feature gate (design D9), created OFF by default
  // (proposal rollback plan) and left untouched when it already exists, so
  // enabling the gate survives a re-seed.
  const gateOutcome = await ensureEventsGateRow(prisma);
  if (gateOutcome === 'created') {
    console.log('Platform events gate created (events_enabled = false, off by default).');
  } else {
    console.log('Platform events gate already present; value left untouched.');
  }

  // Platform-level event quote pricing flag (design D4 / EMG-11), created OFF
  // by default so rollback stays one toggle away, and left untouched when it
  // already exists, so an operator's choice survives a re-seed.
  const quotePricingOutcome = await ensureEventQuotePricingGateRow(prisma);
  if (quotePricingOutcome === 'created') {
    console.log(
      'Platform event quote pricing gate created (event_quote_pricing_enabled = false, off by default).'
    );
  } else {
    console.log('Platform event quote pricing gate already present; value left untouched.');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
