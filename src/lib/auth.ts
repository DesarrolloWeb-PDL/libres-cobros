import { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { compare } from 'bcryptjs';
import { prisma } from '@/lib/db';
import { loginThroughAuthApi } from '@/lib/auth-api';
import type { ScopedRole } from '@/lib/access';

// Extend next-auth types
declare module 'next-auth' {
  interface User {
    id: string;
    role?: string;
    institutionId?: string | null;
    mustChangePassword?: boolean;
  }
  interface Session {
    user: {
      id: string;
      name: string | null;
      email: string | null;
      role: ScopedRole;
      institutionId: string | null;
      mustChangePassword: boolean;
    };
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id?: string;
    role?: string;
    institutionId?: string | null;
    mustChangePassword?: boolean;
  }
}

/**
 * Resolve the local AdminUser for a login attempt, checking the password
 * according to the active mode.
 *
 * - `AUTH_API_URL` unset → legacy path: bcrypt against the local
 *   `passwordHash`, byte-identical to the pre-bridge behavior.
 * - `AUTH_API_URL` set → bridge path: the password goes ONLY to auth-api;
 *   local bcrypt never sees it. The returned access token is verified
 *   locally (jose) and must belong to the submitted email. Identity (and
 *   therefore role/institution scoping) stays the local AdminUser — a valid
 *   auth-api login with no matching account is rejected with the same
 *   generic error as a wrong password (no auto-provisioning, no
 *   account-existence oracle). Every failure returns null.
 */
async function verifyCredentials(email: string, password: string) {
  if (process.env.AUTH_API_URL) {
    const claims = await loginThroughAuthApi(email, password);

    if (!claims || claims.email.toLowerCase() !== email.trim().toLowerCase()) {
      return null;
    }

    // Resolve by EMAIL in AdminUser; role/institution come from this local
    // record, never from the token.
    return prisma.adminUser.findUnique({ where: { email } });
  }

  const user = await prisma.adminUser.findUnique({
    where: { email },
  });

  if (!user) {
    return null;
  }

  const isValid = await compare(password, user.passwordHash);

  return isValid ? user : null;
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const user = await verifyCredentials(credentials.email, credentials.password);

        if (!user) {
          return null;
        }

        // Club admins can only log in once their institution is ACTIVE.
        // PENDING/INACTIVE clubs must not gain access. Throwing (instead of
        // returning null) surfaces the message on the login form: next-auth
        // forwards error.message via the ?error= param and signIn({redirect:false})
        // decodes it into result.error.
        if (user.role === 'ADMIN' && user.clubId) {
          const club = await prisma.club.findUnique({
            where: { id: user.clubId },
            select: { status: true },
          });

          if (club && club.status === 'PENDING') {
            throw new Error(
              'Tu institución está pendiente de aprobación. Contactá al administrador de la plataforma para que active tu cuenta.'
            );
          }

          if (club && club.status === 'INACTIVE') {
            throw new Error(
              'Tu institución está desactivada. Contactá al administrador de la plataforma.'
            );
          }
        }

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          institutionId: user.clubId,
          mustChangePassword: user.mustChangePassword,
        };
      },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 24 * 60 * 60, // 1 day
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.institutionId = user.institutionId ?? null;
        token.mustChangePassword = user.mustChangePassword ?? false;
      }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        session.user.id = token.id as string;
        session.user.role = (token.role as ScopedRole) ?? 'ADMIN';
        session.user.institutionId = (token.institutionId as string | null) ?? null;
        session.user.mustChangePassword = token.mustChangePassword ?? false;
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  secret: process.env.NEXTAUTH_SECRET,
};
