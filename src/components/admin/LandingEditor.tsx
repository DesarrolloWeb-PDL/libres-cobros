'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, Eye, EyeOff, Image as ImageIcon, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import {
  BUILTIN_SECTION_LABELS,
  SOCIAL_PLATFORMS,
  buildSocialUrl,
  userFromUrl,
  type LandingContent,
  type SocialPlatform,
  type LandingAppearance,
} from '@/lib/landing';
import { LandingWireframe, type WireZone } from '@/components/admin/LandingWireframe';

const COVER_MAX_BYTES = 2 * 1024 * 1024;
const FLYER_MAX_BYTES = 1024 * 1024;

// Available landing templates (mirrors landing-template/variants/*).
// Each one renders the SAME content from this panel — only the design differs.
const LANDING_DESIGNS = [
  {
    slug: 'salgueiro',
    name: 'Salgueiro',
    cover: '/disenos/salgueiro.jpg',
    description: 'Enérgico y deportivo: portada a pantalla completa, titulares enormes y carteles con parallax.',
  },
  {
    slug: 'editorial',
    name: 'Editorial',
    cover: '/disenos/editorial.jpg',
    description: 'Clásico y elegante: serif sobrio sobre papel, eventos en lista y historia a dos columnas.',
  },
  {
    slug: 'impacto',
    name: 'Impacto',
    cover: '/disenos/impacto.jpg',
    description: 'Moderno y oscuro: bloques en el color del club, tarjetas numeradas y títulos con contorno.',
  },
] as const;

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function SectionCard({
  title,
  description,
  zone,
  saving,
  onSave,
  children,
}: {
  title: string;
  description: string;
  zone: WireZone;
  saving: boolean;
  onSave: () => void;
  children: React.ReactNode;
}) {
  return (
    <Card className="rounded-2xl shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle className="text-base">{title}</CardTitle>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          <LandingWireframe zone={zone} className="hidden w-[184px] shrink-0 sm:block" />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
      <div className="flex justify-end border-t px-5 py-3">
        <Button onClick={onSave} disabled={saving} className="gap-2">
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Guardar
        </Button>
      </div>
    </Card>
  );
}

function ImageField({
  label,
  value,
  maxBytes,
  onChange,
}: {
  label: string;
  value: string | null;
  maxBytes: number;
  onChange: (dataUrl: string | null) => void;
}) {
  return (
    <div className="space-y-2">
      <Label className="text-sm font-medium">{label}</Label>
      <div className="flex items-start gap-3">
        {value ? (
          // eslint-disable-next-line @next/next/no-img-element -- data-URL previews can't use next/image
          <img src={value} alt={label} className="size-20 rounded-lg border object-cover" />
        ) : (
          <div className="flex size-20 items-center justify-center rounded-lg border border-dashed text-muted-foreground">
            <ImageIcon className="size-5" />
          </div>
        )}
        <div className="flex flex-col items-start gap-2">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > maxBytes) {
                toast.add({
                  title: 'Imagen demasiado grande',
                  description: `Máximo ${Math.round(maxBytes / 1024 / 1024)} MB. Achicala antes de subirla.`,
                  type: 'error',
                });
                e.target.value = '';
                return;
              }
              const reader = new FileReader();
              reader.onload = () => onChange(String(reader.result));
              reader.onerror = () =>
                toast.add({ title: 'Error', description: 'No se pudo leer la imagen', type: 'error' });
              reader.readAsDataURL(file);
            }}
          />
          {value && (
            <Button variant="outline" size="sm" onClick={() => onChange(null)}>
              Quitar imagen
            </Button>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        PNG, JPG, WebP o GIF · máximo {Math.round(maxBytes / 1024 / 1024)} MB
      </p>
    </div>
  );
}

export function LandingEditor({
  slug,
  institutionId,
  isSuperAdmin = false,
}: {
  slug?: string | null;
  institutionId?: string | null;
  isSuperAdmin?: boolean;
}) {
  const router = useRouter();
  const [landingEnabled, setLandingEnabled] = useState<boolean | null>(null);
  const [togglingLanding, setTogglingLanding] = useState(false);
  const [logoShape, setLogoShape] = useState<'square' | 'round'>('square');
  const [savingLogoShape, setSavingLogoShape] = useState(false);

  useEffect(() => {
    if (!institutionId) return;
    fetch(`/api/admin/institutions/${institutionId}`)
      .then((r) => r.json())
      .then((d) => {
        const club = d.data ?? d;
        if (isSuperAdmin) setLandingEnabled(club.landingEnabled === true);
        setLogoShape(club.logoShape === 'round' ? 'round' : 'square');
      })
      .catch(() => {
        if (isSuperAdmin) setLandingEnabled(null);
      });
  }, [isSuperAdmin, institutionId]);

  async function saveLogoShape(shape: 'square' | 'round') {
    if (!institutionId) return;
    setSavingLogoShape(true);
    setLogoShape(shape); // optimistic
    try {
      const r = await fetch(`/api/admin/institutions/${institutionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logoShape: shape }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(d?.error || 'Error al guardar');
      }
      toast.add({ title: 'Guardado', description: 'Forma del logo actualizada', type: 'success' });
    } catch (e) {
      setLogoShape(shape === 'round' ? 'square' : 'round'); // revert
      toast.add({ title: 'Error', description: e instanceof Error ? e.message : 'No se pudo guardar', type: 'error' });
    } finally {
      setSavingLogoShape(false);
    }
  }
  async function toggleLanding(enabled: boolean) {
    if (!institutionId) return;
    setTogglingLanding(true);
    setLandingEnabled(enabled); // optimistic
    try {
      const r = await fetch(`/api/admin/institutions/${institutionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ landingEnabled: enabled }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(d?.error || 'Error al guardar');
      }
      toast.add({
        title: 'Guardado',
        description: enabled
          ? 'Landing habilitada para esta institución.'
          : 'Landing deshabilitada para esta institución.',
        type: 'success',
      });
      router.refresh();
    } catch (error) {
      setLandingEnabled(!enabled); // revert
      toast.add({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo guardar',
        type: 'error',
      });
    } finally {
      setTogglingLanding(false);
    }
  }

  const [content, setContent] = useState<LandingContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const contentRef = useRef(content);
  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  /** Auto-save appearance (so the user doesn't need to click Guardar). */
  const saveAppearance = useCallback((newAppearance: Partial<LandingAppearance>) => {
    setSaving('appearance');
    const fullAppearance = { ...contentRef.current!.appearance, ...newAppearance };
    fetch('/api/admin/landing', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appearance: fullAppearance }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.error) throw new Error(data.error);
        setContent((prev) => {
      if (!prev) return prev;
      return { ...prev, appearance: data.data?.appearance ?? data.appearance ?? fullAppearance };
    });
        toast.add({ title: 'Guardado', description: 'La landing se actualizó correctamente', type: 'success' });
      })
      .catch((error) => {
        toast.add({ title: 'Error', description: error instanceof Error ? error.message : 'No se pudo guardar', type: 'error' });
      })
      .finally(() => setSaving(null));
  }, []);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/landing');
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'No se pudo cargar la landing');
      }
      setContent(data.data ?? data);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'No se pudo cargar la landing');
    }
  }, []);

  useEffect(() => {
    // Defer to avoid synchronous setState inside the effect (React19 lint rule).
    const handle = window.setTimeout(() => {
      load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  async function saveSection(section: string, patch: Partial<LandingContent>) {
    setSaving(section);
    try {
      const response = await fetch('/api/admin/landing', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Error al guardar');
      }
      setContent(data.data ?? data);
      toast.add({ title: 'Guardado', description: 'La landing se actualizó correctamente', type: 'success' });
    } catch (error) {
      toast.add({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo guardar',
        type: 'error',
      });
    } finally {
      setSaving(null);
    }
  }

  if (loadError) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
        {loadError}
        {loadError.includes('institution') || loadError.includes('institución') ? (
          <p className="mt-1 text-xs">Seleccioná una institución desde el selector del panel.</p>
        ) : null}
        <Button variant="outline" size="sm" className="mt-3" onClick={load}>
          Reintentar
        </Button>
      </div>
    );
  }

  if (!content) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Cargando landing…
      </div>
    );
  }

  const patch = (partial: Partial<Omit<LandingContent, 'appearance'>> & { appearance?: Partial<LandingAppearance> }) => {
    setContent((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...partial } as LandingContent;
      if (partial.appearance) {
        next.appearance = { ...prev.appearance, ...partial.appearance } as LandingAppearance;
      }
      return next;
    });
  };

  // Gestor de secciones: orden, visibilidad y creación de customs.
  const moveSection = (index: number, delta: number) => {
    const next = [...content.sections];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const moved = next[index];
    next[index] = next[target];
    next[target] = moved;
    patch({ sections: next });
  };
  const toggleSection = (index: number) =>
    patch({
      sections: content.sections.map((s, i) => (i === index ? { ...s, visible: !s.visible } : s)),
    });
  const updateSection = (index: number, partial: Partial<(typeof content.sections)[number]>) =>
    patch({ sections: content.sections.map((s, i) => (i === index ? { ...s, ...partial } : s)) });
  const removeSection = (index: number) =>
    patch({ sections: content.sections.filter((_, i) => i !== index) });

  return (
    <div className="space-y-6">
      {/* Gate de landing: solo super admin habilita/deshabilita la landing de la institución seleccionada */}
      {isSuperAdmin && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Habilitar la landing de esta institución</CardTitle>
            <p className="text-sm text-muted-foreground">
              {institutionId
                ? 'Mientras esté deshabilitada, el administrador de la institución no ve ni puede editar esta sección.'
                : 'Seleccioná una institución en el selector del panel para gestionar su landing.'}
            </p>
          </CardHeader>
          <CardContent>
            {institutionId && landingEnabled !== null ? (
              <label className="flex cursor-pointer items-center gap-3 text-sm font-medium">
                <input
                  type="checkbox"
                  className="size-4 rounded border-gray-300"
                  checked={landingEnabled === true}
                  disabled={togglingLanding}
                  onChange={(e) => toggleLanding(e.target.checked)}
                />
                Landing habilitada
                {togglingLanding && <span className="text-xs text-muted-foreground">(guardando…)</span>}
              </label>
            ) : institutionId ? (
              <p className="text-sm text-muted-foreground">Cargando…</p>
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Galería de diseños... */}
      {slug ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Diseños de landing</CardTitle>
            <p className="text-sm text-muted-foreground">
              Las plantillas disponibles para crear landings, viendo el contenido de{' '}
              <span className="font-medium text-foreground">{slug}</span>. Al elegir una, queda
              seleccionada para esta institución.
            </p>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-3">
              {LANDING_DESIGNS.map((design) => {
                const selected = content.design === design.slug;
                return (
                  <a
                    key={design.slug}
                    href={`/disenos/${design.slug}/index.html?slug=${encodeURIComponent(slug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      if (!selected) {
                        void saveSection('design', { design: design.slug });
                      }
                    }}
                    className={`group overflow-hidden rounded-xl border transition-colors ${
                      selected ? 'border-primary ring-1 ring-primary/40' : 'border-border hover:border-primary'
                    }`}
                  >
                    <div className="relative aspect-[16/10] overflow-hidden bg-muted">
                      <Image
                        src={design.cover}
                        alt={`Diseño ${design.name}`}
                        fill
                        sizes="(max-width: 640px) 100vw, 33vw"
                        className="object-cover object-top transition-transform duration-200 group-hover:scale-[1.02]"
                      />
                      {selected && (
                        <span className="absolute left-2 top-2 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">
                          Seleccionado ✓
                        </span>
                      )}
                    </div>
                    <div className="p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold">{design.name}</p>
                        <span className="text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100">
                          Ver en vivo ↗
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{design.description}</p>
                    </div>
                  </a>
                );
              })}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* URL de la landing (spec S4) */}
      <SectionCard
        title="URL del sitio web"
        zone="site"
        description="Enlace a la landing externa de la institución. Se muestra como tarjeta en /institucion/<slug>."
        saving={saving === 'url'}
        onSave={() => saveSection('url', { url: content.url || null })}
      >
        <Input
          type="url"
          placeholder="https://ejemplo.com"
          value={content.url ?? ''}
          onChange={(e) => patch({ url: e.target.value || null })}
        />
        <p className="text-xs text-muted-foreground">
          Dejala vacía para ocultar la tarjeta. La landing se sirve desde donde la hayas
          hospedado (proyecto aparte) y consume el contenido que cargás acá.
        </p>
      </SectionCard>

      {/* Portada publicitaria (spec S3) */}
      <SectionCard
        title="Portada principal"
        zone="hero"
        description="Publicidad de eventos: imagen de fondo, titular, bajada y botón."
        saving={saving === 'cover'}
        onSave={() => saveSection('cover', { cover: content.cover, appearance: content.appearance })}
      >
        <ImageField
          label="Imagen de portada"
          value={content.cover?.image ?? null}
          maxBytes={COVER_MAX_BYTES}
          onChange={(image) =>
            patch({
              cover: {
                image,
                title: content.cover?.title ?? '',
                subtitle: content.cover?.subtitle ?? '',
                ctaLabel: content.cover?.ctaLabel ?? '',
                ctaHref: content.cover?.ctaHref ?? '',
              },
            })
          }
        />
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 rounded border-gray-300"
            checked={content.appearance.heroStyle === 'image'}
            onChange={(e) => {
              const newHeroStyle = e.target.checked ? 'image' : 'overlay';
              patch({ appearance: { heroStyle: newHeroStyle as 'image' | 'overlay' } });
              saveAppearance({ heroStyle: newHeroStyle as 'image' | 'overlay' });
            }}
          />
          Solo imagen: sin ningún texto encima de la foto
        </label>
        <p className="text-xs text-muted-foreground">
          Con esta opción activa la portada muestra únicamente la imagen de fondo: el titular,
          la bajada y el botón quedan ocultos hasta que la desactives.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label className="text-sm font-medium">Titular</Label>
            <Input
              placeholder="Ej: ¡Gran noche de fiesta este sábado!"
              value={content.cover?.title ?? ''}
              onChange={(e) =>
                patch({
                  cover: {
                    image: content.cover?.image ?? null,
                    title: e.target.value,
                    subtitle: content.cover?.subtitle ?? '',
                    ctaLabel: content.cover?.ctaLabel ?? '',
                    ctaHref: content.cover?.ctaHref ?? '',
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">Bajada</Label>
            <Input
              placeholder="Ej: Con entrada libre desde las21 hs"
              value={content.cover?.subtitle ?? ''}
              onChange={(e) =>
                patch({
                  cover: {
                    image: content.cover?.image ?? null,
                    title: content.cover?.title ?? '',
                    subtitle: e.target.value,
                    ctaLabel: content.cover?.ctaLabel ?? '',
                    ctaHref: content.cover?.ctaHref ?? '',
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">Texto del botón</Label>
            <Input
              placeholder="Ej: Ver detalles"
              value={content.cover?.ctaLabel ?? ''}
              onChange={(e) =>
                patch({
                  cover: {
                    image: content.cover?.image ?? null,
                    title: content.cover?.title ?? '',
                    subtitle: content.cover?.subtitle ?? '',
                    ctaLabel: e.target.value,
                    ctaHref: content.cover?.ctaHref ?? '',
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">Link del botón</Label>
            <Input
              placeholder="https://… o /pagos/tu-club"
              value={content.cover?.ctaHref ?? ''}
              onChange={(e) =>
                patch({
                  cover: {
                    image: content.cover?.image ?? null,
                    title: content.cover?.title ?? '',
                    subtitle: content.cover?.subtitle ?? '',
                    ctaLabel: content.cover?.ctaLabel ?? '',
                    ctaHref: e.target.value,
                  },
                })
              }
            />
          </div>
        </div>
      </SectionCard>

      {/* Gestor de secciones: orden + mostrar/ocultar + crear */}
      <SectionCard
        title="Secciones"
        zone="sections"
        description="Qué secciones tiene la landing, en qué orden aparecen y cuáles creás nuevas. El ojo muestra/oculta; las flechas ordenan."
        saving={saving === 'sections'}
        onSave={() => saveSection('sections', { sections: content.sections })}
      >
        {content.sections.map((section, index) => {
          const isCustom = section.kind === 'custom';
          const label =
            section.kind === 'custom'
              ? section.title || 'Sección nueva'
              : BUILTIN_SECTION_LABELS[section.kind];
          return (
            <div
              key={section.id}
              className={`space-y-3 rounded-xl border p-4 ${section.visible ? '' : 'opacity-60'}`}
            >
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Mover arriba"
                  disabled={index === 0}
                  onClick={() => moveSection(index, -1)}
                >
                  <ArrowUp className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Mover abajo"
                  disabled={index === content.sections.length - 1}
                  onClick={() => moveSection(index, 1)}
                >
                  <ArrowDown className="size-4" />
                </Button>
                <span className="ml-1 min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
                {!isCustom && (
                  <span className="mr-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    Fija
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={section.visible ? 'Ocultar sección' : 'Mostrar sección'}
                  onClick={() => toggleSection(index)}
                >
                  {section.visible ? (
                    <Eye className="size-4" />
                  ) : (
                    <EyeOff className="size-4 text-muted-foreground" />
                  )}
                </Button>
                {isCustom && (
                  <Button variant="ghost" size="sm" aria-label="Eliminar sección" onClick={() => removeSection(index)}>
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                )}
              </div>

              {isCustom && (
                <>
                  <Input
                    placeholder="Título de la sección"
                    value={section.title}
                    onChange={(e) => updateSection(index, { title: e.target.value })}
                  />
                  <Textarea
                    className="min-h-[120px]"
                    placeholder="Texto de la sección (los párrafos se separan con una línea en blanco)"
                    value={section.body}
                    onChange={(e) => updateSection(index, { body: e.target.value })}
                  />
                  <ImageField
                    label="Imagen de fondo (efecto parallax)"
                    value={section.image}
                    maxBytes={COVER_MAX_BYTES}
                    onChange={(image) => updateSection(index, { image })}
                  />
                </>
              )}

              {!section.visible && (
                <p className="text-xs text-muted-foreground">
                  Oculta — no se muestra en la landing ni en el menú.
                </p>
              )}
            </div>
          );
        })}
        <Button
          variant="outline"
          className="gap-2"
          disabled={content.sections.filter((s) => s.kind === 'custom').length >= 6}
          onClick={() =>
            patch({
              sections: [
                ...content.sections,
                { id: newId('cs'), kind: 'custom', visible: true, title: '', body: '', image: null },
              ],
            })
          }
        >
          <Plus className="size-4" />
          Agregar sección
        </Button>
      </SectionCard>

      {/* Eventos / flyers (spec S1, S3) */}
      <SectionCard
        title="Eventos (carteles)"
        zone="events"
        description="Flyers que se muestran como carteles de publicidad en la grilla de la landing. Máximo 8."
        saving={saving === 'events'}
        onSave={() => saveSection('events', { events: content.events, backgrounds: { ...content.backgrounds, events: content.backgrounds?.events ?? null } })}
      >
        <ImageField
          label="Imagen de fondo (efecto parallax)"
          value={content.backgrounds?.events ?? null}
          maxBytes={COVER_MAX_BYTES}
          onChange={(image) => patch({ backgrounds: { ...content.backgrounds, events: image } })}
        />
        {content.events.length === 0 && (
          <p className="text-sm text-muted-foreground">Todavía no hay eventos cargados.</p>
        )}
        {content.events.map((event, index) => (
          <div key={event.id} className="space-y-3 rounded-xl border p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Evento {index + 1}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Eliminar evento ${index + 1}`}
                onClick={() => patch({ events: content.events.filter((_, i) => i !== index) })}
              >
                <Trash2 className="size-4 text-destructive" />
              </Button>
            </div>
            <ImageField
              label="Flyer"
              value={event.image}
              maxBytes={FLYER_MAX_BYTES}
              onChange={(image) =>
                patch({
                  events: content.events.map((item, i) => (i === index ? { ...item, image } : item)),
                })
              }
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                placeholder="Título del evento"
                value={event.title}
                onChange={(e) =>
                  patch({
                    events: content.events.map((item, i) =>
                      i === index ? { ...item, title: e.target.value } : item
                    ),
                  })
                }
              />
              <Input
                placeholder="Fecha (ej:24 nov,20 hs)"
                value={event.date}
                onChange={(e) =>
                  patch({
                    events: content.events.map((item, i) =>
                      i === index ? { ...item, date: e.target.value } : item
                    ),
                  })
                }
              />
            </div>
            <Input
              placeholder="Link (opcional): entradas, WhatsApp, nota…"
              value={event.link}
              onChange={(e) =>
                patch({
                  events: content.events.map((item, i) =>
                    i === index ? { ...item, link: e.target.value } : item
                  ),
                })
              }
            />
          </div>
        ))}
        <Button
          variant="outline"
          className="gap-2"
          disabled={content.events.length >= 8}
          onClick={() =>
            patch({
              events: [
                ...content.events,
                { id: newId('ev'), title: '', image: null, date: '', link: '' },
              ],
            })
          }
        >
          <Plus className="size-4" />
          Agregar evento
        </Button>
      </SectionCard>

      {/* Autoridades (spec S1) */}
      <SectionCard
        title="Autoridades"
        zone="authorities"
        description="Presidente, vice, comisiones… tal como se muestran en la landing. Máximo12."
        saving={saving === 'authorities'}
        onSave={() => saveSection('authorities', { authorities: content.authorities, backgrounds: { ...content.backgrounds, authorities: content.backgrounds?.authorities ?? null } })}
      >
        <ImageField
          label="Imagen de fondo (efecto parallax)"
          value={content.backgrounds?.authorities ?? null}
          maxBytes={COVER_MAX_BYTES}
          onChange={(image) => patch({ backgrounds: { ...content.backgrounds, authorities: image } })}
        />
        {content.authorities.length === 0 && (
          <p className="text-sm text-muted-foreground">Todavía no hay autoridades cargadas.</p>
        )}
        {content.authorities.map((authority, index) => (
          <div key={authority.id} className="flex items-end gap-3">
            <div className="grid flex-1 gap-3 sm:grid-cols-2">
              <Input
                placeholder="Nombre y apellido"
                value={authority.name}
                onChange={(e) =>
                  patch({
                    authorities: content.authorities.map((item, i) =>
                      i === index ? { ...item, name: e.target.value } : item
                    ),
                  })
                }
              />
              <Input
                placeholder="Cargo (Ej: Presidente)"
                value={authority.role}
                onChange={(e) =>
                  patch({
                    authorities: content.authorities.map((item, i) =>
                      i === index ? { ...item, role: e.target.value } : item
                    ),
                  })
                }
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Eliminar autoridad ${index + 1}`}
              onClick={() =>
                patch({ authorities: content.authorities.filter((_, i) => i !== index) })
              }
            >
              <Trash2 className="size-4 text-destructive" />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          className="gap-2"
          disabled={content.authorities.length >= 12}
          onClick={() =>
            patch({
              authorities: [
                ...content.authorities,
                { id: newId('au'), name: '', role: '' },
              ],
            })
          }
        >
          <Plus className="size-4" />
          Agregar autoridad
        </Button>
      </SectionCard>

      {/* Contactos por área (spec S1) */}
      <SectionCard
        title="Contactos por área"
        zone="contacts"
        description="Sedes, teléfonos y emails por área (Ej: Secretaría, Club, Eventos). Máximo10."
        saving={saving === 'contacts'}
        onSave={() => saveSection('contacts', { contacts: content.contacts, backgrounds: { ...content.backgrounds, contacts: content.backgrounds?.contacts ?? null } })}
      >
        <ImageField
          label="Imagen de fondo (efecto parallax)"
          value={content.backgrounds?.contacts ?? null}
          maxBytes={COVER_MAX_BYTES}
          onChange={(image) => patch({ backgrounds: { ...content.backgrounds, contacts: image } })}
        />
        {content.contacts.length === 0 && (
          <p className="text-sm text-muted-foreground">Todavía no hay contactos cargados.</p>
        )}
        {content.contacts.map((contact, index) => (
          <div key={contact.id} className="space-y-3 rounded-xl border p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Contacto {index + 1}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Eliminar contacto ${index + 1}`}
                onClick={() => patch({ contacts: content.contacts.filter((_, i) => i !== index) })}
              >
                <Trash2 className="size-4 text-destructive" />
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                placeholder="Área (Ej: Secretaría)"
                value={contact.area}
                onChange={(e) =>
                  patch({
                    contacts: content.contacts.map((item, i) =>
                      i === index ? { ...item, area: e.target.value } : item
                    ),
                  })
                }
              />
              <Input
                placeholder="Teléfono (con WhatsApp si aplica)"
                value={contact.phone}
                onChange={(e) =>
                  patch({
                    contacts: content.contacts.map((item, i) =>
                      i === index ? { ...item, phone: e.target.value } : item
                    ),
                  })
                }
              />
              <Input
                type="email"
                placeholder="Email (opcional)"
                value={contact.email}
                onChange={(e) =>
                  patch({
                    contacts: content.contacts.map((item, i) =>
                      i === index ? { ...item, email: e.target.value } : item
                    ),
                  })
                }
              />
              <Input
                placeholder="Nota (Ej: Atención de21 a23 hs)"
                value={contact.note}
                onChange={(e) =>
                  patch({
                    contacts: content.contacts.map((item, i) =>
                      i === index ? { ...item, note: e.target.value } : item
                    ),
                  })
                }
              />
            </div>
          </div>
        ))}
        <Button
          variant="outline"
          className="gap-2"
          disabled={content.contacts.length >= 10}
          onClick={() =>
            patch({
              contacts: [
                ...content.contacts,
                { id: newId('ct'), area: '', phone: '', email: '', note: '' },
              ],
            })
          }
        >
          <Plus className="size-4" />
          Agregar contacto
        </Button>
      </SectionCard>

      {/* Redes sociales (iconos en el footer con link) */}
      <SectionCard
        title="Redes sociales"
        zone="social"
        description="Iconos en el footer de la landing con link a cada red. Elegí la red y escribí tu usuario: el link se arma solo."
        saving={saving === 'social'}
        onSave={() => {
          const empty = content.social.some(
            (item) => !(item.user ?? '').trim() && !item.url.trim()
          );
          if (empty) {
            toast.add({
              title: 'Red incompleta',
              description: 'Escribí el usuario de cada red antes de guardar',
              type: 'error',
            });
            return;
          }
          saveSection('social', { social: content.social });
        }}
      >
        {content.social.length === 0 && (
          <p className="text-sm text-muted-foreground">Todavía no agregaste redes sociales.</p>
        )}
        {content.social.map((item, index) => (
          <div key={item.id} className="grid items-end gap-3 sm:grid-cols-[160px_1fr_auto]">
            <div className="space-y-2">
              <Label htmlFor={`social-platform-${index}`}>Red</Label>
              <select
                id={`social-platform-${index}`}
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                value={item.platform}
                onChange={(e) =>
                  patch({
                    social: content.social.map((s, i) => {
                      if (i !== index) return s;
                      const platform = e.target.value as SocialPlatform;
                      // Keep the typed handle and rebuild the URL for the new red.
                      const user = s.user ?? userFromUrl(s.platform, s.url);
                      return { ...s, platform, user, url: user ? buildSocialUrl(platform, user) : '' };
                    }),
                  })
                }
              >
                {Object.entries(SOCIAL_PLATFORMS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`social-user-${index}`}>Usuario</Label>
              <Input
                id={`social-user-${index}`}
                type="text"
                placeholder="@zumzumoficial"
                value={item.user ?? userFromUrl(item.platform, item.url)}
                onChange={(e) => {
                  const user = e.target.value.trim();
                  patch({
                    social: content.social.map((s, i) =>
                      i === index
                        ? { ...s, user, url: user ? buildSocialUrl(s.platform, user) : '' }
                        : s
                    ),
                  });
                }}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Eliminar red ${index + 1}`}
              onClick={() => patch({ social: content.social.filter((_, i) => i !== index) })}
            >
              <Trash2 className="size-4 text-destructive" />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          className="gap-2"
          disabled={content.social.length >= 6}
          onClick={() =>
            patch({
              social: [
                ...content.social,
                { id: newId('so'), platform: 'instagram', user: '', url: '' },
              ],
            })
          }
        >
          <Plus className="size-4" />
          Agregar red
        </Button>
      </SectionCard>

      {/* Historia (spec S1) */}
      <SectionCard
        title="Historia de la institución"
        zone="history"
        description="Texto que se muestra en la sección Historia de la landing."
        saving={saving === 'history'}
        onSave={() => saveSection('history', { history: content.history, backgrounds: { ...content.backgrounds, history: content.backgrounds?.history ?? null } })}
      >
        <ImageField
          label="Imagen de fondo (efecto parallax)"
          value={content.backgrounds?.history ?? null}
          maxBytes={COVER_MAX_BYTES}
          onChange={(image) => patch({ backgrounds: { ...content.backgrounds, history: image } })}
        />
        <Textarea
          className="min-h-[180px]"
          placeholder="Contá la historia del club: fundación, logros, tradiciones…"
          value={content.history}
          onChange={(e) => patch({ history: e.target.value })}
        />
      </SectionCard>

      {/* Apariencia (spec S2) */}
      <SectionCard
        title="Apariencia"
        zone="appearance"
        description="Cómo se ve la landing: tema, secciones visibles y estilo de la portada."
        saving={saving === 'appearance'}
        onSave={() => saveSection('appearance', { appearance: content.appearance })}
      >
        <div className="space-y-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 rounded border-gray-300"
              checked={content.appearance.dark}
              onChange={(e) => {
                patch({ appearance: { dark: e.target.checked } });
                saveAppearance({ dark: e.target.checked });
              }}
            />
            Tema oscuro
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 rounded border-gray-300"
              checked={content.appearance.showBrandName === true}
              onChange={(e) => {
                patch({ appearance: { showBrandName: e.target.checked } });
                saveAppearance({ showBrandName: e.target.checked });
              }}
            />
            Mostrar el nombre del club junto al logo
          </label>

          <div className="rounded-xl border p-3">
            <p className="mb-2 text-sm font-medium">Estilo de la portada</p>
            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['overlay', 'Foto con overlay'],
                  ['brand', 'Color de marca'],
                  ['image', 'Solo imagen'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="heroStyle"
                    className="size-4"
                    value={value}
                    checked={content.appearance.heroStyle === value}
                    onChange={() => {
                      patch({ appearance: { heroStyle: value } });
                      saveAppearance({ heroStyle: value });
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-xl border p-3">
            <p className="mb-2 text-sm font-medium">Tamaño del logo (header y footer)</p>
            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['sm', 'Chico'],
                  ['md', 'Mediano'],
                  ['lg', 'Grande'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="logoSize"
                    className="size-4"
                    value={value}
                    checked={(content.appearance.logoSize ?? 'sm') === value}
                    onChange={() => {
                      patch({ appearance: { logoSize: value } });
                      saveAppearance({ logoSize: value });
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-xl border p-3">
            <p className="mb-2 text-sm font-medium">Forma del logo (header y footer)</p>
            <div className="flex flex-wrap gap-4">
              {([
                ['square', 'Cuadrado'],
                ['round', 'Redondo'],
              ] as const).map(([value, label]) => (
                <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="logoShape"
                    className="size-4"
                    value={value}
                    checked={logoShape === value}
                    disabled={savingLogoShape}
                    onChange={() => void saveLogoShape(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              El cambio se guarda automáticamente y se refleja en la landing pública.
            </p>
          </div>
        </div>
      {/* Pie de página (footer) */}
      <SectionCard
        title="Pie de página (footer)"
        zone="footer"
        description="Qué se muestra en el footer de la landing: tagline, enlaces, botones y créditos."
        saving={saving === 'appearance'}
        onSave={() => saveSection('appearance', { appearance: content.appearance })}
      >
        <div className="space-y-3">
          <div className="space-y-2">
            <Label className="text-sm font-medium">Tagline (bajo el nombre del club)</Label>
            <Input
              placeholder="Ej: Sistema de cobros para clubes e instituciones"
              value={content.appearance.footer?.tagline ?? ''}
              onChange={(e) =>
                patch({ appearance: { footer: { ...content.appearance.footer, tagline: e.target.value } } })
              }
            />
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="size-4 rounded border-gray-300"
                checked={content.appearance.footer?.showTagline !== false}
                onChange={(e) => {
                  const newFooter = { ...content.appearance.footer, showTagline: e.target.checked };
                  patch({ appearance: { footer: newFooter } });
                  saveAppearance({ footer: newFooter });
                }}
              />
              Mostrar tagline
            </label>
          </div>

          {([
            ['showSocial', 'Iconos de redes sociales'],
            ['showNavLinks', 'Enlaces de navegación (Inicio/Eventos/Contacto)'],
            ['showPortalLink', 'Botón "Portal de socios"'],
            ['showAdminLink', 'Botón "Administración"'],
            ['showLibresBadge', 'Badge "Hecho con Libres Cobros"'],
            ['showDevCredit', 'Crédito "DesarrolloWeb-pdl"'],
            ['showCopyright', 'Línea de copyright'],
          ] as const).map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="size-4 rounded border-gray-300"
                checked={content.appearance.footer?.[key] !== false}
                onChange={(e) => {
                  const newFooter = { ...content.appearance.footer, [key]: e.target.checked };
                  patch({ appearance: { footer: newFooter } });
                  saveAppearance({ footer: newFooter });
                }}
              />
              {label}
            </label>
          ))}
        </div>
      </SectionCard>

      </SectionCard>
    </div>
  );
}
