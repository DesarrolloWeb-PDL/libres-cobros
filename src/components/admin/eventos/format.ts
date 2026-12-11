/**
 * Date helpers shared by the events admin screens. All conversions run in the
 * browser's local time zone, which is what `<input type="datetime-local">`
 * expects.
 */

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** ISO timestamp → `YYYY-MM-DDTHH:mm` for `datetime-local` inputs. */
export function toLocalInputValue(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** ISO timestamp → `YYYY-MM-DD` for `date` inputs. */
export function toDateInputValue(value?: string | null): string {
  return toLocalInputValue(value).slice(0, 10);
}

/** Human-readable date range for the event list (`dd/mm/yyyy – dd/mm/yyyy`). */
export function formatDateRange(startsAt?: string | null, endsAt?: string | null): string {
  const format = (value?: string | null): string => {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  };
  return `${format(startsAt)} – ${format(endsAt)}`;
}
