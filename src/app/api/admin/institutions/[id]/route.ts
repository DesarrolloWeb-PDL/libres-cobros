import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { apiError, apiSuccess, apiDbError } from '@/lib/api-response';
import { requireInstitution, AuthError } from '@/lib/access';

/**
 * Mirrors the institution CUIT to the club-scoped arca_cuit SiteConfig key so
 * ARCA emission reads the same value the user enters in "Datos fiscales".
 * Club.cuit remains the source of truth; the SiteConfig row is kept in sync.
 */
async function syncArcaCuit(clubId: string, cuit: string | null): Promise<void> {
  const existing = await prisma.siteConfig.findUnique({
    where: { clubId_key: { clubId, key: 'arca_cuit' } },
  });

  if (existing) {
    await prisma.siteConfig.update({
      where: { id: existing.id },
      data: { value: cuit ?? '' },
    });
  } else {
    await prisma.siteConfig.create({
      data: { clubId, key: 'arca_cuit', value: cuit ?? '' },
    });
  }
}

const InstitutionCommissionTypeSchema = z.enum(['PERCENTAGE', 'FIXED']);
const InstitutionStatusSchema = z.enum(['ACTIVE', 'INACTIVE', 'PENDING']);
const IvaCondicionSchema = z.enum(['CF', 'MONO', 'RI', 'EXENTO']);

const UpdateInstitutionSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio').optional(),
  siglas: z.string().nullable().optional(),
  phone: z.string().max(50).nullable().optional(),
  slug: z
    .string()
    .min(1, 'El slug es obligatorio')
    .regex(/^[a-z0-9-]+$/, 'El slug solo admite minúsculas, números y guiones')
    .optional(),
  commissionType: InstitutionCommissionTypeSchema.optional(),
  commissionValue: z.number().optional(),
  status: InstitutionStatusSchema.optional(),
  cuit: z.string().regex(/^\d{11}$/).nullable().optional(),
  ivaCondicion: IvaCondicionSchema.optional(),
  logoUrl: z.string().url().nullable().optional(),
  logoShape: z.enum(['square', 'round']).optional(),
  landingEnabled: z.boolean().optional(),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  bgColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  feeGenerationStart: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha inválido (YYYY-MM-DD)')
    .nullable()
    .optional(),
});

function validateCommission(
  commissionType: 'PERCENTAGE' | 'FIXED',
  commissionValue: number
): string | null {
  if (commissionType === 'PERCENTAGE') {
    if (commissionValue < 0 || commissionValue > 100) {
      return 'La comisión porcentual debe estar entre 0 y 100';
    }
    return null;
  }
  if (commissionValue < 0) {
    return 'La comisión fija no puede ser negativa';
  }
  return null;
}

function serializeInstitution(institution: {
  id: string;
  name: string;
  siglas?: string | null;
  phone?: string | null;
  slug: string;
  commissionType: string;
  commissionValue: number;
  status: string;
  cuit?: string | null;
  ivaCondicion?: string;
  logoUrl?: string | null;
  logoShape?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  bgColor?: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...institution,
    createdAt: institution.createdAt.toISOString(),
    updatedAt: institution.updatedAt.toISOString(),
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireInstitution(request);

    if (ctx.role !== 'SUPER_ADMIN') {
      return apiError('No autorizado', 403, 'Solo SUPER_ADMIN puede gestionar instituciones', 'FORBIDDEN');
    }

    const { id } = await params;

    const institution = await prisma.club.findUnique({
      where: { id },
    });

    if (!institution) {
      return apiError('Institución no encontrada', 404, 'ID de institución inválido', 'INSTITUTION_NOT_FOUND');
    }

    const feeGenerationStart = await prisma.siteConfig.findUnique({
      where: { clubId_key: { clubId: id, key: 'fee_generation_start' } },
    });

    return apiSuccess({
      ...serializeInstitution(institution),
      feeGenerationStart: feeGenerationStart?.value || null,
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return apiError(error.message, error.status);
    }
    return apiDbError(error, 'Error al obtener la institución');
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireInstitution(request);

    const { id } = await params;

    if (ctx.role === 'ADMIN' && ctx.institutionId !== id) {
      return apiError('No autorizado', 403, 'Solo podés editar tu propia institución', 'FORBIDDEN');
    }

    const existing = await prisma.club.findUnique({
      where: { id },
    });

    if (!existing) {
      return apiError('Institución no encontrada', 404, 'ID de institución inválido', 'INSTITUTION_NOT_FOUND');
    }

    const body = await request.json();
    const parsed = UpdateInstitutionSchema.safeParse(body);

    if (!parsed.success) {
      return apiError(
        'Datos inválidos',
        400,
        parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
        'VALIDATION_ERROR'
      );
    }

    const { commissionType, commissionValue } = parsed.data;
    const effectiveType = commissionType ?? existing.commissionType;
    const effectiveValue = commissionValue ?? existing.commissionValue;

    const validationError = validateCommission(
      effectiveType as 'PERCENTAGE' | 'FIXED',
      effectiveValue
    );
    if (validationError) {
      return apiError(validationError, 400, 'Validación de comisión', 'VALIDATION_ERROR');
    }

    if (parsed.data.slug && parsed.data.slug !== existing.slug) {
      const duplicate = await prisma.club.findUnique({
        where: { slug: parsed.data.slug },
      });
      if (duplicate) {
        return apiError(
          'Ya existe una institución con ese slug',
          409,
          'Slug duplicado',
          'DUPLICATE_SLUG'
        );
      }
    }

    const institution = await prisma.club.update({
      where: { id },
      data: {
        ...(parsed.data.name && { name: parsed.data.name }),
        ...(parsed.data.siglas !== undefined && { siglas: parsed.data.siglas }),
        ...(parsed.data.phone !== undefined && { phone: parsed.data.phone }),
        ...(parsed.data.slug && { slug: parsed.data.slug }),
        ...(parsed.data.commissionType && { commissionType: parsed.data.commissionType }),
        ...(parsed.data.commissionValue !== undefined && {
          commissionValue: parsed.data.commissionValue,
        }),
        ...(parsed.data.status && { status: parsed.data.status }),
        ...(parsed.data.cuit !== undefined && { cuit: parsed.data.cuit }),
        ...(parsed.data.ivaCondicion && { ivaCondicion: parsed.data.ivaCondicion }),
        ...(parsed.data.logoUrl !== undefined && { logoUrl: parsed.data.logoUrl }),
        ...(parsed.data.logoShape && { logoShape: parsed.data.logoShape }),
        ...(parsed.data.landingEnabled !== undefined && { landingEnabled: parsed.data.landingEnabled }),
        ...(parsed.data.primaryColor && { primaryColor: parsed.data.primaryColor }),
        ...(parsed.data.secondaryColor && { secondaryColor: parsed.data.secondaryColor }),
        ...(parsed.data.accentColor && { accentColor: parsed.data.accentColor }),
        ...(parsed.data.bgColor && { bgColor: parsed.data.bgColor }),
      },
    });

    if (parsed.data.cuit !== undefined) {
      await syncArcaCuit(id, parsed.data.cuit);
    }

    // The fee generation start lives in SiteConfig and only the platform
    // admin decides when an institution starts generating (spec S5).
    if (parsed.data.feeGenerationStart !== undefined && ctx.role === 'SUPER_ADMIN') {
      const value = parsed.data.feeGenerationStart ?? '';
      const existingStart = await prisma.siteConfig.findUnique({
        where: { clubId_key: { clubId: id, key: 'fee_generation_start' } },
      });
      if (existingStart) {
        await prisma.siteConfig.update({
          where: { id: existingStart.id },
          data: { value },
        });
      } else if (value) {
        await prisma.siteConfig.create({
          data: { clubId: id, key: 'fee_generation_start', value },
        });
      }
    }

    return apiSuccess(serializeInstitution(institution));
  } catch (error) {
    if (error instanceof AuthError) {
      return apiError(error.message, error.status);
    }
    return apiDbError(error, 'Error al actualizar la institución');
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireInstitution(request);

    if (ctx.role !== 'SUPER_ADMIN') {
      return apiError('No autorizado', 403, 'Solo SUPER_ADMIN puede gestionar instituciones', 'FORBIDDEN');
    }

    const { id } = await params;

    const institution = await prisma.club.findUnique({
      where: { id },
    });

    if (!institution) {
      return apiError('Institución no encontrada', 404, 'ID de institución inválido', 'INSTITUTION_NOT_FOUND');
    }

    return apiError(
      'No se puede eliminar una institución: desactívela en su lugar',
      409,
      'Las instituciones con datos solo pueden desactivarse (status INACTIVE), nunca eliminarse',
      'INSTITUTION_DELETE_NOT_ALLOWED'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return apiError(error.message, error.status);
    }
    return apiDbError(error, 'Error al eliminar la institución');
  }
}
