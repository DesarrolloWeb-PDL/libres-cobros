/**
 * Landing content model (spec S6): stored in SiteConfig rows under the
 * `landing_` prefix — no migration, one key per section so partial saves
 * never rewrite the big image blobs of other sections.
 *
 * Images are data-URLs (the only pattern that works on Vercel, whose FS is
 * read-only at runtime): cover ≤ ~2.2MB, event flyer ≤ ~1MB, max 8 events.
 */
export const LANDING_KEYS = {
  url: 'landing_url',
  cover: 'landing_cover',
  events: 'landing_events',
  authorities: 'landing_authorities',
  contacts: 'landing_contacts',
  history: 'landing_history',
  appearance: 'landing_appearance',
  backgrounds: 'landing_backgrounds',
  social: 'landing_social',
  sections: 'landing_sections',
  design: 'landing_design',
} as const;

/** Visual template chosen for this institution's landing. */
export const LANDING_DESIGN_SLUGS = ['salgueiro', 'editorial', 'impacto'] as const;
export type LandingDesign = (typeof LANDING_DESIGN_SLUGS)[number];

/** Section key → background image (data-URL) with parallax on the landing.
 *  `null` means "clear this section's background" on PATCH. */
export type LandingBackgroundSection = 'events' | 'history' | 'authorities' | 'contacts';
export type LandingBackgrounds = Partial<Record<LandingBackgroundSection, string | null>>;

/** Social networks selectable from the admin; rendered as footer icons. */
export const SOCIAL_PLATFORMS = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  x: 'X (Twitter)',
  whatsapp: 'WhatsApp',
} as const;
export type SocialPlatform = keyof typeof SOCIAL_PLATFORMS;

export interface LandingSocial {
  id: string;
  platform: SocialPlatform;
  /** Raw handle/username typed by the admin (the URL is derived from it). */
  user: string;
  url: string;
}

/** Builds the canonical profile URL for a platform from a username/phone. */
export function buildSocialUrl(platform: SocialPlatform, user: string): string {
  const u = user.trim().replace(/^@/, '');
  switch (platform) {
    case 'instagram':
      return `https://www.instagram.com/${encodeURIComponent(u)}`;
    case 'facebook':
      return `https://www.facebook.com/${encodeURIComponent(u)}`;
    case 'youtube':
      return `https://www.youtube.com/@${encodeURIComponent(u)}`;
    case 'x':
      return `https://x.com/${encodeURIComponent(u)}`;
    case 'tiktok':
      return `https://www.tiktok.com/@${encodeURIComponent(u)}`;
    case 'whatsapp':
      return `https://wa.me/${u.replace(/[^\d]/g, '')}`;
    default:
      return '';
  }
}

/** Recovers the displayed username from a stored URL (pre-fill on edit). */
export function userFromUrl(platform: SocialPlatform, url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(last);
  } catch {
    void platform;
    return '';
  }
}

/** Ordered section list: built-in kinds reference the shared content blocks;
 *  `custom` sections carry their own title/body/cover image. Array order is
 *  the landing display order; `visible` toggles the section (and its nav link). */
export type SectionKind = 'events' | 'history' | 'authorities' | 'contacts' | 'custom';
export const SECTION_KINDS: readonly SectionKind[] = ['events', 'history', 'authorities', 'contacts', 'custom'];

export const BUILTIN_SECTION_LABELS: Record<Exclude<SectionKind, 'custom'>, string> = {
  events: 'Eventos',
  history: 'Historia',
  authorities: 'Autoridades',
  contacts: 'Contacto',
};

export interface LandingSectionItem {
  id: string;
  kind: SectionKind;
  visible: boolean;
  title: string;
  body: string;
  image: string | null;
}

const DEFAULT_SECTION_KINDS: SectionKind[] = ['events', 'history', 'authorities', 'contacts'];

export interface LandingCover {
  image: string | null;
  title: string;
  subtitle: string;
  ctaLabel: string;
  ctaHref: string;
}

export interface LandingEvent {
  id: string;
  title: string;
  image: string | null;
  date: string;
  link: string;
}

export interface LandingAuthority {
  id: string;
  name: string;
  role: string;
}

export interface LandingContact {
  id: string;
  area: string;
  phone: string;
  email: string;
  note: string;
}

export interface LandingFooter {
  /** Show the tagline under the club name (default: on). */
  showTagline: boolean;
  /** Tagline text (empty hides it). */
  tagline: string;
  /** Show social icons (default: on). */
  showSocial: boolean;
  /** Show nav links (Inicio/Eventos/Contacto) (default: on). */
  showNavLinks: boolean;
  /** Show "Portal de socios" button (default: on). */
  showPortalLink: boolean;
  /** Show "Administración" button (default: on). */
  showAdminLink: boolean;
  /** Show "Hecho con Libres Cobros" badge (default: on). */
  showLibresBadge: boolean;
  /** Show "DesarrolloWeb-pdl" credit (default: on). */
  showDevCredit: boolean;
  /** Show copyright line (default: on). */
  showCopyright: boolean;
}

export interface LandingAppearance {
  dark: boolean;
  sections: {
    events: boolean;
    authorities: boolean;
    contacts: boolean;
    history: boolean;
  };
  /** overlay | brand | image (image = hero with background only, no text). */
  heroStyle: 'overlay' | 'brand' | 'image';
  /** Show the club name next to the logo in the header (default: off). */
  showBrandName: boolean;
  /** Landing logo size in header + footer: sm | md | lg (default sm). */
  logoSize: 'sm' | 'md' | 'lg';
  /** Footer settings. */
  footer: LandingFooter;
}

export interface LandingContent {
  url: string | null;
  cover: LandingCover | null;
  events: LandingEvent[];
  authorities: LandingAuthority[];
  contacts: LandingContact[];
  history: string;
  appearance: LandingAppearance;
  backgrounds: LandingBackgrounds;
  social: LandingSocial[];
  sections: LandingSectionItem[];
  design: LandingDesign;
}

export const DEFAULT_FOOTER: LandingFooter = {
  showTagline: true,
  tagline: 'Sistema de cobros para clubes e instituciones',
  showSocial: true,
  showNavLinks: true,
  showPortalLink: true,
  showAdminLink: true,
  showLibresBadge: true,
  showDevCredit: true,
  showCopyright: true,
};

export const DEFAULT_APPEARANCE: LandingAppearance = {
  dark: false,
  sections: { events: true, authorities: true, contacts: true, history: true },
  heroStyle: 'overlay',
  showBrandName: false,
  logoSize: 'sm',
  footer: DEFAULT_FOOTER,
};

export const EMPTY_COVER: LandingCover = {
  image: null,
  title: '',
  subtitle: '',
  ctaLabel: '',
  ctaHref: '',
};

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function readList<T>(
  raw: string | undefined,
  maxItems: number,
  normalize: (item: Record<string, unknown>, index: number) => T
): T[] {
  const parsed = parseJson<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && typeof item === 'object')
    .slice(0, maxItems)
    .map((item, index) => normalize(item as Record<string, unknown>, index));
}

/** Normalizes the stored section list, or materializes the default from the
 *  legacy `appearance.sections` visibility when the key does not exist yet
 *  (no migration: old data keeps working unchanged). */
function readSections(
  raw: string | undefined,
  appearance: LandingAppearance
): LandingSectionItem[] {
  const parsed = parseJson<unknown>(raw, []);
  const fromStorage: LandingSectionItem[] = Array.isArray(parsed)
    ? parsed
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
        .slice(0, 12)
        .flatMap((item, index) => {
          const kind = item.kind;
          if (typeof kind !== 'string' || !SECTION_KINDS.includes(kind as SectionKind)) return [];
          const builtin = kind !== 'custom';
          return [
            {
              id: typeof item.id === 'string' && item.id ? item.id : builtin ? kind : `cs-${index}`,
              kind: kind as SectionKind,
              visible: item.visible !== false,
              title: String(item.title ?? '').slice(0, 140),
              body: String(item.body ?? '').slice(0, 20000),
              image:
                typeof item.image === 'string' && item.image.startsWith('data:image/')
                  ? item.image.slice(0, 3_000_000)
                  : null,
            },
          ];
        })
    : [];

  if (fromStorage.length) {
    // The four built-ins are never deletable (only hidden): append any missing.
    const present = new Set(fromStorage.filter((s) => s.kind !== 'custom').map((s) => s.kind));
    for (const kind of DEFAULT_SECTION_KINDS) {
      if (!present.has(kind)) {
        fromStorage.push({
          id: kind,
          kind,
          visible: appearance.sections[kind as keyof typeof appearance.sections] ?? true,
          title: '',
          body: '',
          image: null,
        });
      }
    }
    return fromStorage;
  }

  return DEFAULT_SECTION_KINDS.map((kind) => ({
    id: kind,
    kind,
    visible: appearance.sections[kind as keyof typeof appearance.sections] ?? true,
    title: '',
    body: '',
    image: null,
  }));
}

/** Tolerant read used by the public API (specs S1-S3). */
export function readLandingContent(values: Record<string, string>): LandingContent {
  const rawCover = parseJson<Record<string, unknown> | null>(values[LANDING_KEYS.cover], null);
  const rawAppearance = parseJson<Partial<LandingAppearance> | null>(values[LANDING_KEYS.appearance], null);

  const cover: LandingCover | null = rawCover
    ? {
        image:
          typeof rawCover.image === 'string' && rawCover.image.startsWith('data:image/')
            ? rawCover.image.slice(0, 3_000_000)
            : null,
        title: String(rawCover.title ?? '').slice(0, 140),
        subtitle: String(rawCover.subtitle ?? '').slice(0, 240),
        ctaLabel: String(rawCover.ctaLabel ?? '').slice(0, 60),
        ctaHref: String(rawCover.ctaHref ?? '').slice(0, 300),
      }
    : null;

  const appearance: LandingAppearance = {
    dark: rawAppearance?.dark === true,
    sections: {
      events: rawAppearance?.sections?.events ?? DEFAULT_APPEARANCE.sections.events,
      authorities: rawAppearance?.sections?.authorities ?? DEFAULT_APPEARANCE.sections.authorities,
      contacts: rawAppearance?.sections?.contacts ?? DEFAULT_APPEARANCE.sections.contacts,
      history: rawAppearance?.sections?.history ?? DEFAULT_APPEARANCE.sections.history,
    },
    heroStyle:
      rawAppearance?.heroStyle === 'brand'
        ? 'brand'
        : rawAppearance?.heroStyle === 'image'
          ? 'image'
          : 'overlay',
    showBrandName: rawAppearance?.showBrandName === true,
    logoSize:
      rawAppearance?.logoSize === 'md' || rawAppearance?.logoSize === 'lg'
        ? rawAppearance.logoSize
        : 'sm',
    footer: {
      showTagline: rawAppearance?.footer?.showTagline !== false,
      tagline: String(rawAppearance?.footer?.tagline ?? DEFAULT_FOOTER.tagline).slice(0, 120),
      showSocial: rawAppearance?.footer?.showSocial !== false,
      showNavLinks: rawAppearance?.footer?.showNavLinks !== false,
      showPortalLink: rawAppearance?.footer?.showPortalLink !== false,
      showAdminLink: rawAppearance?.footer?.showAdminLink !== false,
      showLibresBadge: rawAppearance?.footer?.showLibresBadge !== false,
      showDevCredit: rawAppearance?.footer?.showDevCredit !== false,
      showCopyright: rawAppearance?.footer?.showCopyright !== false,
    },
  };

  // Section backgrounds (parallax covers): only known sections, data-URLs only.
  const rawBackgrounds = parseJson<Record<string, unknown> | null>(values[LANDING_KEYS.backgrounds], null);
  const backgrounds: LandingBackgrounds = {};
  if (rawBackgrounds) {
    for (const key of ['events', 'history', 'authorities', 'contacts'] as const) {
      const value = rawBackgrounds[key];
      if (typeof value === 'string' && value.startsWith('data:image/')) {
        backgrounds[key] = value.slice(0, 3_000_000);
      }
    }
  }

  return {
    url: values[LANDING_KEYS.url] || null,
    cover,
    events: readList<LandingEvent>(values[LANDING_KEYS.events], 8, (item, index) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `ev-${index}`,
      title: String(item.title ?? '').slice(0, 140),
      image:
        typeof item.image === 'string' && item.image.startsWith('data:image/')
          ? item.image
          : null,
      date: String(item.date ?? '').slice(0, 40),
      link: String(item.link ?? '').slice(0, 300),
    })),
    authorities: readList<LandingAuthority>(values[LANDING_KEYS.authorities], 12, (item, index) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `au-${index}`,
      name: String(item.name ?? '').slice(0, 90),
      role: String(item.role ?? '').slice(0, 90),
    })),
    contacts: readList<LandingContact>(values[LANDING_KEYS.contacts], 10, (item, index) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `ct-${index}`,
      area: String(item.area ?? '').slice(0, 70),
      phone: String(item.phone ?? '').slice(0, 40),
      email: String(item.email ?? '').slice(0, 130),
      note: String(item.note ?? '').slice(0, 180),
    })),
    // Raw text (not JSON): long prose with newlines must not need escaping.
    history: (values[LANDING_KEYS.history] ?? '').slice(0, 20000),
    appearance,
    backgrounds,
    social: readList<LandingSocial>(values[LANDING_KEYS.social], 6, (item, index) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `so-${index}`,
      platform: String(item.platform ?? '') as SocialPlatform,
      user: String(item.user ?? '').slice(0, 80),
      url: String(item.url ?? '').slice(0, 300),
    })).filter(
      (item) =>
        Object.prototype.hasOwnProperty.call(SOCIAL_PLATFORMS, item.platform) &&
        /^https?:\/\//.test(item.url)
    ),
    sections: readSections(values[LANDING_KEYS.sections], appearance),
    design: (LANDING_DESIGN_SLUGS as readonly string[]).includes(
      (values[LANDING_KEYS.design] ?? '') as string
    )
      ? (values[LANDING_KEYS.design] as LandingDesign)
      : 'salgueiro',
  };
}
