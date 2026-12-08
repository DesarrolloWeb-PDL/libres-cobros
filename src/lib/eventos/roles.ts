import { EventAuthError, type EventStaffRoleValue } from '@/lib/eventos/guard';

/**
 * Role matrix for event staff (task 3.4 / spec STA-4 / design D8).
 *
 * Each operational role reaches exactly one capability. There is deliberately
 * NO capability for member, fee, payment, or monthly-closing data: event staff
 * are operational volunteers, not administrators, and the events domain owns no
 * such route at all — so those requests are denied structurally, not by a
 * checklist that could be forgotten.
 */

export type EventCapability = 'entry' | 'cash' | 'delivery';

export const EVENT_CAPABILITIES: readonly EventCapability[] = ['entry', 'cash', 'delivery'];

export const EVENT_ROLE_CAPABILITIES: Record<EventStaffRoleValue, readonly EventCapability[]> = {
  PUERTA: ['entry'],
  CAJA: ['cash'],
  CANTINA: ['delivery'],
};

export function roleAllows(role: EventStaffRoleValue, capability: EventCapability): boolean {
  return EVENT_ROLE_CAPABILITIES[role]?.includes(capability) ?? false;
}

export function assertRoleCapability(role: EventStaffRoleValue, capability: EventCapability): void {
  if (!roleAllows(role, capability)) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }
}

/** Human-readable mapping used by error messages and the admin UI. */
export const EVENT_CAPABILITY_LABELS: Record<EventCapability, string> = {
  entry: 'control de acceso',
  cash: 'caja / sesiones de efectivo',
  delivery: 'entrega de cantina',
};
