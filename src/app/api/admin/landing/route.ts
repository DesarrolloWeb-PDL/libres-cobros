import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { apiError, apiSuccess, apiDbError } from '@/lib/api-response';
import { requireInstitution, AuthError } from '@/lib/access';
import { getInstitutionSiteConfigValues } from '@/lib/site-config';
import { LANDING_KEYS, readLandingContent, buildSocialUrl, userFromUrl, type SocialPlatform } from '@/lib/landing';

export const dynamic = 'force-dynamic';

const DATA_URL = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const imageField = (maxChars: number) =>
  z
    .string()
    .max(maxChars, 'Imagen demasiado grande')
    .refine((value) => DATA_URL.test(value), 'Formato de imagen inválido (data-URL)')
    .nullable();

const CoverSchema = z.object({
  image: imageField(3_000_000),
  title: z.string().max(140),
  subtitle: z.string().max(240),
  ctaLabel: z.string().max(60),
  ctaHref: z.string().max(300),
});

const EventSchema = z.object({
  id: z.string().max(40).optional(),
  title: z.string().min(1, 'El título es obligatorio').max(140),
  image: imageField(1_400_000),
  date: z.string().max(40),
  link: z.string().max(300),
});

const AuthoritySchema = z.object({
  id: z.string().max(40).optional(),
  name: z.string().min(1, 'El nombre es obligatorio').max(90),
  role: z.string().max(90),
});

const ContactSchema = z.object({
  id: z.string().max(40).optional(),
  area: z.string().min(1, 'El área es obligatoria').max(70),
  phone: z.string().max(40),
  email: z.string().max(130),
  note: z.string().max(180),
});

const FooterSchema = z.object({
  showTagline: z.boolean().optional(),
  tagline: z.string().max(120).optional(),
  showSocial: z.boolean().optional(),
  showNavLinks: z.boolean().optional(),
  showPortalLink: z.boolean().optional(),
  showAdminLink: z.boolean().optional(),
  showLibresBadge: z.boolean().optional(),
  showDevCredit: z.boolean().optional(),
  showCopyright: z.boolean().optional(),
});

const AppearanceSchema = z.object({
  dark: z.boolean(),
  sections: z.object({
    events: z.boolean(),
    authorities: z.boolean(),
    contacts: z.boolean(),
    history: z.boolean(),
  }),
  heroStyle: z.enum(['overlay', 'brand', 'image']),
  showBrandName: z.boolean().optional(),
  logoSize: z.enum(['sm', 'md', 'lg']).optional(),
  footer: FooterSchema.optional(),
});

// Partial record: each provided key is merged into the stored backgrounds
// (null clears that section; omitted keys are left untouched).
const BackgroundsSchema = z.object({
  events: imageField(3_000_000).optional(),
  history: imageField(3_000_000).optional(),
  authorities: imageField(3_000_000).optional(),
  contacts: imageField(3_000_000).optional(),
});

const SocialSchema = z
  .object({
    id: z.string().max(40).optional(),
    platform: z.enum(['instagram', 'facebook', 'youtube', 'tiktok', 'x', 'whatsapp']),
    /** Handle typed by the admin; the canonical URL is derived from it. */
    user: z.string().max(80).optional(),
    /** Full URL kept for legacy rows; optional when `user` is provided. */
    url: z.string().url('URL inválida').max(300).optional(),
  })
  .refine((item) => Boolean(item.user?.trim()) || Boolean(item.url), {
    message: 'Completá el usuario de la red social',
  });

const SectionSchema = z.object({
  id: z.string().max(40).optional(),
  kind: z.enum(['events', 'history', 'authorities', 'contacts', 'custom']),
  visible: z.boolean(),
  title: z.string().max(140),
  body: z.string().max(20000),
  image: imageField(3_000_000).optional(),
});

const PatchLandingSchema = z.object({
  url: z.string().url('URL inválida').nullable().optional(),
  cover: CoverSchema.nullable().optional(),
  events: z.array(EventSchema).max(8, 'Máximo 8 eventos').optional(),
  authorities: z.array(AuthoritySchema).max(12, 'Máximo 12 autoridades').optional(),
  contacts: z.array(ContactSchema).max(10, 'Máximo 10 contactos').optional(),
  history: z.string().max(20000).optional(),
  appearance: AppearanceSchema.optional(),
  backgrounds: BackgroundsSchema.optional(),
  social: z.array(SocialSchema).max(6, 'Máximo 6 redes').optional(),
  // Full list replace; `null` deletes the key so reads materialize the default.
  sections: z.array(SectionSchema).max(12, 'Máximo 12 secciones').nullable().optional(),
  // Selected visual template (persisted when picked in the gallery).
  design: z.enum(['salgueiro', 'editorial', 'impacto']).optional(),
});

type PatchInput = z.infer<typeof PatchLandingSchema>;

function withIds<T extends { id?: string }>(items: T[], prefix: string): T[] {
  return items.map((item, index) =>
    item.id ? item : { ...item, id: `${prefix}-${index}-${Date.now().toString(36)}` }
  );
}

/** Collects the provided sections as SiteConfig writes (partial update). */
function buildWrites(data: PatchInput): { key: string; value: string }[] {
  const writes: { key: string; value: string }[] = [];

  if (data.url !== undefined) {
    writes.push({ key: LANDING_KEYS.url, value: data.url ?? '' });
  }
  if (data.cover !== undefined) {
    writes.push({ key: LANDING_KEYS.cover, value: data.cover ? JSON.stringify(data.cover) : '' });
  }
  if (data.events !== undefined) {
    writes.push({
      key: LANDING_KEYS.events,
      value: JSON.stringify(withIds(data.events, 'ev')),
    });
  }
  if (data.authorities !== undefined) {
    writes.push({
      key: LANDING_KEYS.authorities,
      value: JSON.stringify(withIds(data.authorities, 'au')),
    });
  }
  if (data.contacts !== undefined) {
    writes.push({
      key: LANDING_KEYS.contacts,
      value: JSON.stringify(withIds(data.contacts, 'ct')),
    });
  }
  if (data.history !== undefined) {
    writes.push({ key: LANDING_KEYS.history, value: data.history });
  }
  if (data.appearance !== undefined) {
    writes.push({ key: LANDING_KEYS.appearance, value: JSON.stringify(data.appearance) });
  }
  if (data.social !== undefined) {
    // The admin types a handle: derive the canonical URL from it. Legacy rows
    // carrying only a URL keep working (the handle is recovered from it).
    const social = data.social.map((item) => {
      const user = (item.user ?? '').trim() || userFromUrl(item.platform as SocialPlatform, item.url ?? '');
      const url = user ? buildSocialUrl(item.platform as SocialPlatform, user) : item.url ?? '';
      return { ...item, user, url };
    });
    writes.push({
      key: LANDING_KEYS.social,
      value: JSON.stringify(withIds(social, 'so')),
    });
  }
  if (data.design !== undefined) {
    writes.push({ key: LANDING_KEYS.design, value: data.design });
  }
  if (data.sections !== undefined) {
    writes.push({
      key: LANDING_KEYS.sections,
      value:
        data.sections === null
          ? ''
          : JSON.stringify(
              data.sections.map((section, index) => ({
                ...section,
                id: section.id || (section.kind === 'custom' ? `cs-${index}-${Date.now().toString(36)}` : section.kind),
              }))
            ),
    });
  }

  return writes;
}

async function readContent(institutionId: string) {
  const values = await getInstitutionSiteConfigValues(institutionId, Object.values(LANDING_KEYS));
  return readLandingContent(values);
}

/**
 * Institution admins only manage the landing when the super admin enabled it
 * for their club (feature gate; super admin always has access).
 */
async function landingGate(ctx: { role: string; institutionId: string | null }) {
  if (ctx.role !== 'ADMIN' || !ctx.institutionId) return null;
  const club = await prisma.club.findUnique({
    where: { id: ctx.institutionId },
    select: { landingEnabled: true },
  });
  if (!club?.landingEnabled) {
    return apiError(
      'La landing no está habilitada para esta institución',
      403,
      'Un super admin debe habilitarla desde Instituciones → Editar institución',
      'LANDING_DISABLED'
    );
  }
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireInstitution(request);

    if (!ctx.institutionId) {
      return apiError('Seleccione una institución', 400, 'Se requiere una institución', 'INSTITUTION_REQUIRED');
    }

    const gate = await landingGate(ctx);
    if (gate) return gate;

    const content = await readContent(ctx.institutionId);
    return apiSuccess(content);
  } catch (error) {
    if (error instanceof AuthError) {
      return apiError(error.message, error.status);
    }
    return apiDbError(error, 'Error al obtener la landing');
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requireInstitution(request);

    if (!ctx.institutionId) {
      return apiError('Seleccione una institución', 400, 'Se requiere una institución', 'INSTITUTION_REQUIRED');
    }

    const gate = await landingGate(ctx);
    if (gate) return gate;

    const body = await request.json();
    const parsed = PatchLandingSchema.safeParse(body);

    if (!parsed.success) {
      return apiError(
        'Datos inválidos',
        400,
        parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
        'VALIDATION_ERROR'
      );
    }

    const writes = buildWrites(parsed.data);

    // Section backgrounds: merge the partial record (null clears one key).
    if (parsed.data.backgrounds) {
      const existingBg = await prisma.siteConfig.findUnique({
        where: { clubId_key: { clubId: ctx.institutionId!, key: LANDING_KEYS.backgrounds } },
      });
      let record: Record<string, string> = {};
      if (existingBg?.value) {
        try {
          record = JSON.parse(existingBg.value) ?? {};
        } catch {
          record = {};
        }
      }
      for (const [section, image] of Object.entries(parsed.data.backgrounds)) {
        if (image === null || image === undefined) delete record[section];
        else record[section] = image;
      }
      writes.push({
        key: LANDING_KEYS.backgrounds,
        value: Object.keys(record).length ? JSON.stringify(record) : '',
      });
    }

    if (writes.length === 0) {
      return apiError('Nada para guardar', 400, 'No se enviaron secciones', 'VALIDATION_ERROR');
    }

    for (const write of writes) {
      const existing = await prisma.siteConfig.findUnique({
        where: { clubId_key: { clubId: ctx.institutionId!, key: write.key } },
      });
      if (existing) {
        await prisma.siteConfig.update({
          where: { id: existing.id },
          data: { value: write.value },
        });
      } else {
        await prisma.siteConfig.create({
          data: { clubId: ctx.institutionId!, key: write.key, value: write.value },
        });
      }
    }

    const content = await readContent(ctx.institutionId);
    return apiSuccess(content);
  } catch (error) {
    if (error instanceof AuthError) {
      return apiError(error.message, error.status);
    }
    return apiDbError(error, 'Error al guardar la landing');
  }
}
