'use client';

import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import {
  LayoutDashboard,
  Users,
  Receipt,
  CreditCard,
  FileText,
  Settings,
  Building2,
  UserCog,
  Wallet,
  MessageCircle,
  Download,
  Menu,
  X,
  LogOut,
  Repeat,
  Palette,
  Layers,
  BookOpen,
  Globe,
  Ticket,
  UsersRound,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { InstitutionSelector } from '@/components/admin/InstitutionSelector';
import { Logo } from '@/components/Logo';

const navItems = [
  { href: '/admin', label: 'Panel', icon: LayoutDashboard, roles: ['SUPER_ADMIN', 'ADMIN'] as const, group: 'main' as const },
  { href: '/admin/socios', label: 'Socios', icon: Users, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/planes', label: 'Planes', icon: Wallet, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/cuotas', label: 'Cuotas', icon: Receipt, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/pagos', label: 'Pagos', icon: CreditCard, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/debito-automatico', label: 'Débito automático', icon: Repeat, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/reportes', label: 'Reportes', icon: FileText, roles: ['ADMIN'] as const, group: 'club' as const },
  { href: '/admin/mensajes', label: 'Mensajes', icon: MessageCircle, roles: ['SUPER_ADMIN', 'ADMIN'] as const, group: 'club' as const },
  { href: '/admin/eventos', label: 'Eventos', icon: Ticket, roles: ['SUPER_ADMIN', 'ADMIN'] as const, flag: 'events' as const, group: 'events' as const },
  { href: '/admin/eventos/organizadores', label: 'Organizadores', icon: UsersRound, roles: ['SUPER_ADMIN', 'ADMIN'] as const, flag: 'events' as const, group: 'events' as const },
  { href: '/admin/instituciones', label: 'Instituciones', icon: Building2, roles: ['SUPER_ADMIN'] as const, group: 'platform' as const },
  { href: '/admin/usuarios', label: 'Usuarios', icon: UserCog, roles: ['SUPER_ADMIN'] as const, group: 'platform' as const },
  { href: '/admin/exportaciones', label: 'Exportaciones', icon: Download, roles: ['SUPER_ADMIN'] as const, group: 'platform' as const },
  { href: '/admin/saas/planes', label: 'Planes SaaS', icon: Layers, roles: ['SUPER_ADMIN'] as const, group: 'platform' as const },
  { href: '/admin/saas/suscripciones', label: 'Suscripciones SaaS', icon: CreditCard, roles: ['SUPER_ADMIN'] as const, flag: 'saas' as const, group: 'platform' as const },
  { href: '/admin/suscripcion', label: 'Mi suscripción', icon: Wallet, roles: ['ADMIN'] as const, group: 'settings' as const },
  { href: '/admin/configuracion', label: 'Configuración', icon: Settings, roles: ['SUPER_ADMIN', 'ADMIN'] as const, group: 'settings' as const },
  { href: '/admin/apariencia', label: 'Apariencia', icon: Palette, roles: ['SUPER_ADMIN', 'ADMIN'] as const, group: 'settings' as const },
  { href: '/admin/landing', label: 'Landing', icon: Globe, roles: ['SUPER_ADMIN', 'ADMIN'] as const, flag: 'landing' as const, group: 'settings' as const },
];

/**
 * Navigation groups — the domain's own structure made visible: the club
 * management service and the one-off events service never mix (the product's
 * core rule), and platform administration is its own world. A group renders
 * only when it has at least one visible item (role/flag filtering).
 */
const NAV_GROUPS: { id: 'main' | 'club' | 'events' | 'platform' | 'settings'; label: string }[] = [
  { id: 'main', label: '' },
  { id: 'club', label: 'Gestión del club' },
  { id: 'events', label: 'Eventos puntuales' },
  { id: 'platform', label: 'Plataforma' },
  { id: 'settings', label: 'Ajustes' },
];

interface InstitutionData {
  id: string;
  name: string;
  logoUrl?: string | null;
  logoShape?: string;
  landingEnabled?: boolean;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
}

export interface AdminSidebarProps {
  institution?: InstitutionData | null;
  themeColor?: string | null;
  saasEnabled?: boolean;
  /**
   * Resolved server-side by `AdminSidebar` (gate design D9). The events nav
   * entry renders ONLY when this is true, so a flag-off deployment shows no
   * event navigation at all. Fail-closed: an absent flag behaves like off.
   */
  eventsEnabled?: boolean;
}

/**
 * Client shell of the admin sidebar.
 *
 * It lives under `components/admin/eventos/` because the edit surfaces for
 * task 2.2 are limited to the events area; `components/admin/AdminSidebar.tsx`
 * is the server entry point that resolves the `events_enabled` gate and
 * renders this shell with the resolved flag.
 */
export function AdminSidebarClient({
  institution,
  themeColor,
  saasEnabled,
  eventsEnabled,
}: AdminSidebarProps) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [mobileOpen, setMobileOpen] = useState(false);

  const userRole = session?.user?.role as string | undefined;
  const isSuperAdmin = userRole === 'SUPER_ADMIN';
  // Organizer account: an ADMIN session with no institution of its own. Its
  // world is the events area only — no club management, no platform items,
  // and no settings that require an institution (the /admin panel itself
  // redirects these accounts to /admin/eventos).
  const isOrganizerAccount = userRole === 'ADMIN' && !session?.user?.institutionId;

  const filteredNavItems = userRole
    ? navItems.filter(
        (item) =>
          (!isOrganizerAccount || item.group === 'events') &&
          item.roles.some((r) => r === userRole) &&
          (!item.flag ||
            (item.flag === 'saas' && saasEnabled) ||
            (item.flag === 'landing' && (isSuperAdmin || institution?.landingEnabled === true)) ||
            (item.flag === 'events' && eventsEnabled))
      )
    : [];

  // Institution colors for admin - use themeColor for super admin
  const primaryColor = themeColor || institution?.primaryColor || '#582694';
  const accentBgStyle = { backgroundColor: primaryColor };

  return (
    <>
      {/* Mobile Header */}
      <div
        className="lg:hidden fixed top-0 left-0 right-0 z-40 flex h-14 items-center justify-between border-b bg-background/90 backdrop-blur-md px-4"
        style={accentBgStyle}
      >
        <Link href="/admin" className="flex items-center gap-2.5">
          {institution?.logoUrl ? (
            <div
              className={`flex size-8 items-center justify-center overflow-hidden border border-white/20 ${
                institution.logoShape === 'round' ? 'rounded-full' : 'rounded-lg'
              }`}
            >
              <Image src={institution.logoUrl} alt={institution.name} width={32} height={32} className="size-full object-cover" />
            </div>
          ) : (
            <div className="flex size-8 items-center justify-center">
              <Logo size={32} showScroll={false} color="white" />
            </div>
          )}
          <span className="font-semibold text-white text-sm">
            {isSuperAdmin ? 'Libres Cobros' : institution?.name || 'Admin'}
          </span>
        </Link>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setMobileOpen(!mobileOpen)}
          aria-label={mobileOpen ? 'Cerrar menú' : 'Abrir menú'}
          className="text-white hover:bg-white/15 size-9"
        >
          {mobileOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </Button>
      </div>

      {/* Sidebar */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-30 w-60 transform border-r bg-background transition-transform duration-200 ease-in-out lg:translate-x-0 lg:static lg:inset-auto',
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        )}
        style={accentBgStyle}
      >
        <div className="flex h-full flex-col">
          {/* Logo */}
          <div className="flex h-14 items-center border-b border-white/15 px-4">
            <Link href="/admin" className="flex items-center gap-2.5 group">
              {institution?.logoUrl ? (
                <div
                  className={`flex size-8 items-center justify-center overflow-hidden border border-white/20 group-hover:scale-105 transition-transform duration-200 ${
                    institution.logoShape === 'round' ? 'rounded-full' : 'rounded-lg'
                  }`}
                >
                  <Image src={institution.logoUrl} alt={institution.name} width={32} height={32} className="size-full object-cover" />
                </div>
              ) : (
                <div className="flex size-8 items-center justify-center group-hover:scale-105 transition-transform duration-200">
                  <Logo size={32} showScroll={false} color="white" />
                </div>
              )}
              <span className="font-semibold text-white text-sm transition-colors">
                {isSuperAdmin ? 'Libres Cobros' : institution?.name || 'Admin'}
              </span>
            </Link>
          </div>

          {/* Navigation */}
          <nav className="flex-1 space-y-1 p-2.5 overflow-y-auto">
            {NAV_GROUPS.map((group) => {
              const items = filteredNavItems.filter((item) => item.group === group.id);
              if (items.length === 0) return null;
              return (
                <div key={group.id}>
                  {group.label && (
                    <p className="px-3 pb-1 pt-2 text-xs font-medium text-white/70">
                      {group.label}
                    </p>
                  )}
                  {items.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      pathname === item.href || pathname.startsWith(`${item.href}/`);

                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        className={cn(
                          'relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 motion-reduce:transition-none',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70',
                          isActive
                            ? 'bg-white/25 text-white shadow-sm before:absolute before:inset-y-1.5 before:left-0 before:w-1 before:rounded-r-full before:bg-white'
                            : 'text-white/80 hover:bg-white/12 hover:text-white'
                        )}
                      >
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              );
            })}

            {/* Interactive user manual (static HTML — opens in a new tab) */}
            <a
              href="/manual"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-white/80 hover:bg-white/12 hover:text-white transition-all duration-150"
            >
              <BookOpen className="size-4 shrink-0" />
              <span className="truncate">Manual</span>
            </a>
          </nav>

          {/* Institution Selector */}
          {isSuperAdmin && <InstitutionSelector userRole={userRole} />}

          {/* Logout */}
          <div className="border-t border-white/15 p-2.5">
            <Button
              variant="ghost"
              className="w-full justify-start gap-3 text-white/80 hover:bg-white/12 hover:text-white h-auto py-2"
              onClick={() => signOut({ callbackUrl: '/login' })}
            >
              <LogOut className="size-4" />
              Cerrar sesión
            </Button>
          </div>
        </div>
      </aside>

      {/* Mobile Overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/40 backdrop-blur-sm lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}
    </>
  );
}
