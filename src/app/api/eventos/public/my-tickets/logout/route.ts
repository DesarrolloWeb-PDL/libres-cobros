import { NextResponse } from 'next/server';
import { clearEventBuyerSessionCookie } from '@/lib/eventos/buyer-session';

/**
 * Ends the buyer session behind the "Cambiar email" link: clears the
 * httpOnly cookie (which client code can never touch itself) so the portal
 * returns to the email step with no lingering session for the old email.
 */
export async function POST(): Promise<Response> {
  return NextResponse.json(
    { ok: true },
    { headers: { 'Set-Cookie': clearEventBuyerSessionCookie() } }
  );
}
