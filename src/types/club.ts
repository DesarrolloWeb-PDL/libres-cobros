import { z } from 'zod';

export const InstitutionCommissionTypeSchema = z.enum(['PERCENTAGE', 'FIXED']);
export const InstitutionStatusSchema = z.enum(['ACTIVE', 'INACTIVE', 'PENDING']);
export const IvaCondicionSchema = z.enum(['CF', 'MONO', 'RI', 'EXENTO']);

export const CreateInstitutionSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio'),
  siglas: z.string().optional(),
  slug: z
    .string()
    .min(1, 'El slug es obligatorio')
    .regex(/^[a-z0-9-]+$/, 'El slug solo admite minúsculas, números y guiones'),
  commissionType: InstitutionCommissionTypeSchema.default('PERCENTAGE'),
  commissionValue: z.number().default(0),
  status: InstitutionStatusSchema.default('ACTIVE'),
  cuit: z.string().regex(/^\d{11}$/, 'El CUIT debe tener 11 dígitos').optional(),
  ivaCondicion: IvaCondicionSchema.default('CF'),
});

export const UpdateInstitutionSchema = CreateInstitutionSchema.partial();

export type CreateInstitutionInput = z.infer<typeof CreateInstitutionSchema>;
export type UpdateInstitutionInput = z.infer<typeof UpdateInstitutionSchema>;

export interface InstitutionListItem {
  id: string;
  name: string;
  siglas?: string | null;
  phone?: string | null;
  slug: string;
  commissionType: string;
  commissionValue: number;
  status: string;
  // Institution fiscal data for SaaS billing / ARCA
  cuit?: string | null;
  ivaCondicion?: string;
  // Institution customization fields
  logoUrl?: string | null;
  logoShape?: string;
  landingEnabled?: boolean;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  bgColor?: string;
  // Fee generation start date (YYYY-MM-DD), set by the platform (spec S5).
  // Null/absent = starts the month after signup.
  feeGenerationStart?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InstitutionListResponse {
  data: InstitutionListItem[];
}

// Backward-compatible aliases
export const ClubCommissionTypeSchema = InstitutionCommissionTypeSchema;
export const ClubStatusSchema = InstitutionStatusSchema;
export const CreateClubSchema = CreateInstitutionSchema;
export const UpdateClubSchema = UpdateInstitutionSchema;
export type CreateClubInput = CreateInstitutionInput;
export type UpdateClubInput = UpdateInstitutionInput;
export type ClubListItem = InstitutionListItem;
export type ClubListResponse = InstitutionListResponse;
