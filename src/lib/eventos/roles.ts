import { EventAuthError, type EventStaffRoleValue } from '@/lib/eventos/guard';

/**
 * Role matrix for event staff (task 3.4 / spec STA-4 / design D8; extended
 * by task 6.3 / design line 349).
 *
 * Each operational role reaches its own capability set: `PUERTA` the door
 * alone, `CAJA` cash sessions PLUS POS sales, `CANTINA` POS sales PLUS
 * delivery handovers — the two roles design line 349 puts behind the POS.
 * There is deliberately NO capability for member, fee, payment, or
 * monthly-closing data: event staff are operational volunteers, not
 * administrators, and the events domain owns no such route at all — so
 * those requests are denied structurally, not by a checklist that could be
 * forgotten.
 */

export type EventCapability = 'entry' | 'cash' | 'sale' | 'delivery';

export const EVENT_CAPABILITIES: readonly EventCapability[] = [
  'entry',
  'cash',
  'sale',
  'delivery',
];

export const EVENT_ROLE_CAPABILITIES: Record<EventStaffRoleValue, readonly EventCapability[]> = {
  PUERTA: ['entry'],
  CAJA: ['cash', 'sale'],
  CANTINA: ['sale', 'delivery'],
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
  sale: 'venta POS',
  delivery: 'entrega de cantina',
};
