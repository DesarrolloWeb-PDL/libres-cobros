import { z } from 'zod';

/**
 * Validation for the event-management surface (tasks 2.1 / 2.2 / 2.4).
 *
 * Deliberately contains NO reference to `Member`, `Fee`, or `Payment`: an event
 * is created and updated entirely from event-owned data (spec EMG-2). A request
 * carrying member fields is stripped by `.strict()`-free object parsing rather
 * than accepted, because those fields simply do not exist in these schemas.
 */

const isoDate = z.coerce.date();

export const OrganizerCreateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido'),
  email: z.string().email('Email inválido').optional().or(z.literal('')),
  phone: z.string().optional(),
  cuit: z.string().optional(),
  // Passive link to an existing SaaS institution. Never used as an auth source
  // (design D1); present only so institution-linked organizers can be modelled.
  clubId: z.string().cuid().nullable().optional(),
});

export type OrganizerCreateInput = z.infer<typeof OrganizerCreateSchema>;

export const EventCreateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido'),
  slug: z
    .string()
    .min(1, 'Slug requerido')
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug inválido (minúsculas, números y guiones)'),
  location: z.string().optional(),
  startsAt: isoDate,
  endsAt: isoDate,
  saleOpensAt: isoDate.nullable().optional(),
  saleClosesAt: isoDate.nullable().optional(),
  redeemOpensAt: isoDate.nullable().optional(),
  redeemClosesAt: isoDate.nullable().optional(),
  config: z.unknown().optional(),
});

export type EventCreateInput = z.infer<typeof EventCreateSchema>;

/** Update accepts any subset; status changes go through the lifecycle helper. */
export const EventUpdateSchema = EventCreateSchema.partial().omit({ slug: true });

export type EventUpdateInput = z.infer<typeof EventUpdateSchema>;

/**
 * `feeMode` is REQUIRED with no default: the fee is agreed per contractor
 * (proposal decision 4), so the API must never invent one.
 * The amount matching the mode is required because settlement (spec SET-*)
 * is defined as paying exactly that amount.
 */
export const ContractUpsertSchema = z
  .object({
    feeMode: z.enum(['FIXED', 'PERCENTAGE', 'MIXED']),
    fixedAmount: z.number().nonnegative().nullable().optional(),
    percentage: z.number().min(0).max(100).nullable().optional(),
    notes: z.string().nullable().optional(),
    signedAt: isoDate.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.feeMode === 'FIXED' && (value.fixedAmount ?? null) === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['fixedAmount'],
        message: 'fixedAmount es obligatorio cuando feeMode es FIXED',
      });
    }
    if (value.feeMode === 'PERCENTAGE' && (value.percentage ?? null) === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['percentage'],
        message: 'percentage es obligatorio cuando feeMode es PERCENTAGE',
      });
    }
    if (value.feeMode === 'MIXED') {
      if ((value.fixedAmount ?? null) === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['fixedAmount'],
          message: 'fixedAmount es obligatorio cuando feeMode es MIXED',
        });
      }
      if ((value.percentage ?? null) === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['percentage'],
          message: 'percentage es obligatorio cuando feeMode es MIXED',
        });
      }
    }
  });

export type ContractUpsertInput = z.infer<typeof ContractUpsertSchema>;

export const TransitionSchema = z.object({
  status: z.enum(['PUBLISHED', 'ON_SALE', 'CLOSED', 'SETTLED']),
});

export type TransitionInput = z.infer<typeof TransitionSchema>;

/**
 * Staff assignment (task 3.1 / spec STA-1). Exactly one `eventId` comes from
 * the route, never from the body, so a payload cannot assign someone to two
 * events at once.
 */
export const StaffCreateSchema = z
  .object({
    name: z.string().min(1, 'Nombre requerido'),
    role: z.enum(['PUERTA', 'CAJA', 'CANTINA']),
    // 4-8 digits: long enough to be a real secret, short enough to type at a door.
    pin: z.string().regex(/^\d{4,8}$/, 'PIN de 4 a 8 dígitos'),
    validFrom: isoDate.nullable().optional(),
    validTo: isoDate.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.validFrom && value.validTo && value.validTo <= value.validFrom) {
      ctx.addIssue({
        code: 'custom',
        path: ['validTo'],
        message: 'validTo debe ser posterior a validFrom',
      });
    }
  });

export type StaffCreateInput = z.infer<typeof StaffCreateSchema>;

export const StaffUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  role: z.enum(['PUERTA', 'CAJA', 'CANTINA']).optional(),
  active: z.boolean().optional(),
  validFrom: isoDate.nullable().optional(),
  validTo: isoDate.nullable().optional(),
});

export type StaffUpdateInput = z.infer<typeof StaffUpdateSchema>;

/** Login identifies the assignment by event + name; the PIN proves it. */
export const StaffLoginSchema = z.object({
  eventId: z.string().min(1, 'Evento requerido'),
  name: z.string().min(1, 'Nombre requerido'),
  pin: z.string().min(1, 'PIN requerido'),
});

export type StaffLoginInput = z.infer<typeof StaffLoginSchema>;

/** Standard validation failure response used by every event route. */
export function validationDetail(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) return 'Datos inválidos';
  return first.path.length > 0
    ? `${first.path.join('.')}: ${first.message}`
    : first.message;
}
