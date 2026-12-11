import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { EventForm } from '@/components/admin/eventos/EventForm';
import { ORGANIZER_COOKIE } from '@/components/admin/eventos/constants';

export const dynamic = 'force-dynamic';

/**
 * Event creation screen (task 2.2 / spec EMG-2). New events always start as
 * `DRAFT` — the API never accepts a status on create, and this form never
 * sends one.
 */
export default async function NuevoEventoPage() {
  const cookieStore = await cookies();
  const organizerId = cookieStore.get(ORGANIZER_COOKIE)?.value;

  if (!organizerId) {
    redirect('/admin/eventos');
  }

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <Link
          href="/admin/eventos"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-2 -ml-2"
        >
          <ArrowLeft className="size-4" />
          Volver
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Nuevo evento</h1>
        <p className="text-muted-foreground">
          Completá los datos para crear un evento. Se guarda como borrador.
        </p>
      </div>

      <EventForm mode="create" organizerId={organizerId} />
    </div>
  );
}
