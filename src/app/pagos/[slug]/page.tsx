import { notFound } from 'next/navigation';
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { GlowBackdrop } from '@/components/GlowBackdrop';
import { ClubPaymentPortal } from '@/components/member/ClubPaymentPortal';
import { MemberNav } from '@/components/member/MemberNav';
import { InstitutionThemeInjector } from '@/components/admin/InstitutionThemeInjector';
import { DarkModeInjector } from '@/components/admin/DarkModeInjector';

interface SlugPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export const dynamic = 'force-dynamic';

export default async function ClubPaymentPage({ params, searchParams }: SlugPageProps) {
  const { slug } = await params;
  const { dni } = await searchParams;

  const club = await prisma.club.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      logoUrl: true,
      logoShape: true,
      primaryColor: true,
      secondaryColor: true,
      accentColor: true,
    },
  });

  if (!club || club.status !== 'ACTIVE') {
    notFound();
  }

  const prefilledDni = typeof dni === 'string' ? dni : undefined;

  return (
    <div
      className="relative flex min-h-screen flex-col overflow-hidden"
      style={{
        '--club-primary': club.primaryColor,
        '--club-secondary': club.secondaryColor,
        '--club-accent': club.accentColor,
      } as React.CSSProperties}
    >
      <GlowBackdrop />
      <InstitutionThemeInjector primaryColor={club.primaryColor} />
      <MemberNav
        institutionName={club.name}
        institutionSlug={club.slug}
        institutionLogo={club.logoUrl}
        institutionLogoShape={club.logoShape}
        primaryColor={club.primaryColor}
      />

      <main className="flex-1 px-4 py-10">
        <div className="container mx-auto max-w-2xl">
          <ClubPaymentPortal
            clubName={club.name}
            slug={club.slug}
            prefilledDni={prefilledDni}
            primaryColor={club.primaryColor}
            secondaryColor={club.secondaryColor}
            accentColor={club.accentColor}
          />
        </div>
      </main>

      <footer className="border-t bg-muted/20 py-5 text-center text-xs text-muted-foreground mt-auto">
        <div className="container mx-auto px-4">
          <p className="font-medium">{club.name} — Sistema de cobros</p>
          <p className="mt-1">Ante cualquier duda, contactate con administración.</p>
          <Link
            href="/login"
            className="mt-2 inline-block text-muted-foreground/60 hover:text-accent transition-colors"
          >
            Admin
          </Link>
        </div>
      </footer>
    </div>
  );
}
