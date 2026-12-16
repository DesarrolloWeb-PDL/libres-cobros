import { z } from 'zod';
import { UNCAPPED_REMAINING } from '@/lib/eventos/stock';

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

/**
 * Organizer edit (standalone surface): ONLY `name` and `email` are editable.
 * An empty string clears the contact email (stored as null), mirroring
 * create. `clubId`, `phone`, `cuit`, and `status` deliberately do NOT exist
 * here: unknown keys are dropped by parsing, so nothing else can reach the
 * update.
 */
export const OrganizerUpdateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido').optional(),
  email: z.string().email('Email inválido').or(z.literal('')).nullable().optional(),
});

export type OrganizerUpdateInput = z.infer<typeof OrganizerUpdateSchema>;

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

/**
 * Quote line (task 3.1 / spec `event-pricing` / design D2): the server is
 * the ONLY source of line math, so this schema both rejects and normalizes.
 *
 * | Kind                    | quantity rule                       | stored |
 * |-------------------------|-------------------------------------|--------|
 * | `TICKETING_BASE`        | `1` or omitted                      | `1`    |
 * | `TICKETING_PER_TICKET`  | not accepted (settlement derives it)| `0`    |
 * | `POS_USER` / `EQUIPMENT`| required integer `>= 1`             | posted |
 *
 * - only the four `EventQuoteLineKind` values are accepted — connectivity is
 *   never a priced kind, it may only appear as `description` text;
 * - unknown keys are stripped (zod's default object mode), so a posted
 *   `total`/`lineTotal` is discarded before anything can reach the database;
 * - `unitAmount` is required and `>= 0`; line totals are never persisted or
 *   echoed — settlement recomputes them in `Decimal` (design D3).
 *
 * Every failure carries a Spanish message so `validationDetail` answers 400
 * `VALIDATION_ERROR` with Spanish detail, exactly like `ContractUpsertSchema`.
 */
export const QuoteLineSchema = z
  .object({
    kind: z.enum(
      ['TICKETING_BASE', 'TICKETING_PER_TICKET', 'POS_USER', 'EQUIPMENT'],
      'Tipo de línea inválido'
    ),
    description: z.string().optional(),
    quantity: z
      .number('La cantidad debe ser un número entero')
      .int('La cantidad debe ser un número entero')
      .optional(),
    unitAmount: z.number('unitAmount es obligatoria').min(0, 'unitAmount no puede ser negativo'),
  })
  .superRefine((line, ctx) => {
    if (line.kind === 'TICKETING_BASE') {
      if (line.quantity !== undefined && line.quantity !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['quantity'],
          message: 'La cantidad de TICKETING_BASE debe ser 1',
        });
      }
      return;
    }
    if (line.kind === 'TICKETING_PER_TICKET') {
      // The per-ticket quantity cannot be known at quote time: settlement
      // substitutes `ticketsIssued` (design D2/D3), so whatever the client
      // posts here is ignored and normalized to the `0` placeholder below.
      return;
    }
    // POS_USER / EQUIPMENT: an operator-entered integer >= 1.
    if (line.quantity === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message: 'quantity es obligatoria para este tipo de línea',
      });
    } else if (line.quantity < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message: 'quantity debe ser al menos 1',
      });
    }
  })
  .transform((line) => ({
    ...line,
    // Forced server-side (design D2). `superRefine` above already rejected a
    // POS_USER/EQUIPMENT line without a quantity, so only the two fixed
    // kinds reach the branches that do not read the posted value.
    quantity:
      line.kind === 'TICKETING_BASE'
        ? 1
        : line.kind === 'TICKETING_PER_TICKET'
          ? 0
          : line.quantity!,
  }));

export type QuoteLineInput = z.infer<typeof QuoteLineSchema>;

/**
 * The ONE payload the quote `PUT` accepts (task 3.1 / design D6): a line
 * replace set and nothing else — no totals, no ids; the route derives the
 * quote from the guarded event (`EventQuote.eventId @unique`).
 */
export const QuoteUpsertSchema = z.object(
  {
    lines: z
      .array(QuoteLineSchema, 'lines debe ser un arreglo de líneas')
      .min(1, 'El presupuesto debe tener al menos una línea'),
  },
  'El cuerpo debe ser un objeto con lines'
);

export type QuoteUpsertInput = z.infer<typeof QuoteUpsertSchema>;

/**
 * CLOSED -> SETTLED belongs exclusively to the Phase 7 settlement endpoint
 * (spec `event-settlement` SET-1), never the generic transition route: until
 * that endpoint exists, `SETTLED` must not be reachable through this schema.
 */
export const TransitionSchema = z.object({
  status: z.enum(['PUBLISHED', 'ON_SALE', 'CLOSED']),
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

/**
 * Ticket types (task 4.1 / spec TIC-1).
 *
 * `cap` and `perOrderLimit` are OPTIONAL because TIC-1 defines both as
 * optional: a missing cap means "no cap", never a validation error. In an
 * update, `null` explicitly REMOVES the cap while `undefined` leaves the
 * stored value alone.
 *
 * `price` travels as a non-negative JS number and is stored by Prisma as
 * `Decimal` (design D7). This file never does money arithmetic, so no
 * floating-point drift can be introduced between the wire and the column.
 *
 * `cap` is capped at the INT4 ceiling (the uncapped stand-in used by
 * `initialRemainingData`): Prisma `Int` columns cannot hold more, and a cap
 * above the ceiling could never be reached by the guarded moves anyway.
 */
export const TicketTypeCreateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido'),
  kind: z.enum(['GENERAL', 'ANTICIPADA', 'CORTESIA']),
  price: z.number().min(0, 'Precio inválido'),
  cap: z
    .number()
    .int('El cap debe ser un número entero')
    .min(1, 'El cap debe ser al menos 1')
    .max(UNCAPPED_REMAINING, 'El cap supera el máximo permitido')
    .nullable()
    .optional(),
  perOrderLimit: z
    .number()
    .int('El límite por compra debe ser un número entero')
    .min(1, 'El límite por compra debe ser al menos 1')
    .nullable()
    .optional(),
});

export type TicketTypeCreateInput = z.infer<typeof TicketTypeCreateSchema>;

/** Partial update; `kind` is immutable once the type exists. */
export const TicketTypeUpdateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido').optional(),
  price: z.number().min(0, 'Precio inválido').optional(),
  cap: z
    .number()
    .int('El cap debe ser un número entero')
    .min(1, 'El cap debe ser al menos 1')
    .max(UNCAPPED_REMAINING, 'El cap supera el máximo permitido')
    .nullable()
    .optional(),
  perOrderLimit: z
    .number()
    .int('El límite por compra debe ser un número entero')
    .min(1, 'El límite por compra debe ser al menos 1')
    .nullable()
    .optional(),
});

export type TicketTypeUpdateInput = z.infer<typeof TicketTypeUpdateSchema>;

/**
 * Public checkout (task 4.3 / spec TIC-3).
 *
 * `event` accepts the event id OR its slug — the public catalog addresses
 * events by slug. `gateway` defaults to Mercado Pago and mirrors the
 * `EventGateway` enum. `idempotencyKey` is OPTIONAL and client-generated:
 * a retry with the same key maps onto the SAME `EventOrder` (whose column is
 * `@unique`) instead of holding the cap twice; the server generates a key
 * when the buyer's client does not send one.
 *
 * Duplicate ticket-type lines are rejected rather than merged: merging would
 * silently change what the per-order limit is measured against.
 *
 * Money never travels through this schema: `qty` is a plain integer and the
 * unit price is read from the column, so no float can enter on the wire.
 */
export const CheckoutItemSchema = z.object({
  ticketTypeId: z.string().min(1, 'Tipo de entrada requerido'),
  qty: z.number().int('Cantidad inválida').min(1, 'Cantidad inválida'),
});

export type CheckoutItemInput = z.infer<typeof CheckoutItemSchema>;

export const CheckoutCreateSchema = z
  .object({
    event: z.string().min(1, 'Evento requerido'),
    gateway: z.enum(['MERCADOPAGO', 'STRIPE']).default('MERCADOPAGO'),
    idempotencyKey: z.string().min(8, 'Clave de idempotencia demasiado corta').max(128).optional(),
    items: z.array(CheckoutItemSchema).min(1, 'Sin entradas para comprar'),
    buyer: z
      .object({
        name: z.string().min(1, 'Nombre requerido'),
        email: z.string().email('Email inválido'),
        phone: z.string().optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.items.forEach((item, index) => {
      if (seen.has(item.ticketTypeId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'ticketTypeId'],
          message: 'Tipo de entrada duplicado',
        });
      }
      seen.add(item.ticketTypeId);
    });
  });

export type CheckoutCreateInput = z.infer<typeof CheckoutCreateSchema>;

/**
 * Door redemption (tasks 4.6–4.7 / specs TIC-5 + TIC-6).
 *
 * `eventId` travels in the body because the redemption route has no `[id]`
 * segment; `requireEventStaff` matches it against the staff session's own
 * event on every request (STA-4), so a payload cannot address another
 * event's door.
 *
 * `token` is the raw QR string — verified by HMAC in `verifyTicketToken`,
 * never parsed as JSON here. The length cap keeps a hostile body from being
 * fed to the HMAC and the base64 decoder.
 */
export const RedemptionCreateSchema = z.object({
  eventId: z.string().min(1, 'Evento requerido'),
  token: z.string().min(1, 'Token requerido').max(4096, 'Token demasiado largo'),
});

export type RedemptionCreateInput = z.infer<typeof RedemptionCreateSchema>;

/**
 * Organizer gateway credentials (spec TIC-3 / Phase 4 public checkout).
 *
 * `secret` is the API credential used to CREATE checkout sessions (Mercado
 * Pago access token / Stripe secret key); `webhookSecret` is the optional
 * signature-verification credential (MP client secret / Stripe whsec). Both
 * travel only on this write payload and are stored through
 * `upsertOrganizerGatewaySecrets` (AES-256-GCM at rest) — responses carry
 * the boolean `GatewayGateStatus` flags alone, never the values.
 *
 * `.trim()` runs BEFORE `.min(1)` (ordered Zod checks), so a whitespace-only
 * secret is rejected instead of encrypting to an empty value.
 */
export const GatewayCredentialsSchema = z.object({
  gateway: z.enum(['MERCADOPAGO', 'STRIPE']),
  secret: z.string().trim().min(1, 'Clave secreta requerida'),
  webhookSecret: z.string().trim().nullable().optional(),
});

export type GatewayCredentialsInput = z.infer<typeof GatewayCredentialsSchema>;

/** One gateway's read-only flags — booleans only, never secret material. */
export interface GatewayGateStatus {
  gateway: 'MERCADOPAGO' | 'STRIPE';
  configured: boolean;
  hasWebhookSecret: boolean;
}
