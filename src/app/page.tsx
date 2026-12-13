import Link from 'next/link';
import Image from 'next/image';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/landing/Header';
import { ParallaxBackdrop } from '@/components/landing/ParallaxBackdrop';
import { HeroPanel } from '@/components/landing/HeroPanel';
import { SocialProofBar } from '@/components/landing/SocialProofBar';
import { AppScreenshot } from '@/components/landing/AppScreenshot';
import { commitments } from '@/lib/pricing-commitments';
import { getActiveLandingPlans, type LandingPlan } from '@/lib/saas-plans';
import {
  ArrowRight,
  Armchair,
  Banknote,
  BellRing,
  Building2,
  CreditCard,
  Percent,
  Receipt,
  Settings,
  Ticket,
  UserPlus,
  Users,
  UtensilsCrossed,
  Wallet,
  ShoppingCart,
  MonitorSmartphone,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export const dynamic = 'force-dynamic';

/* Marketing copy (Spanish, voseo) per replica/launch/landing.md — Angle A.
   Comparative claims are generic on purpose; approved wording lives in
   replica/launch/pricing.md (LEGAL REVIEW REQUIRED section). */

const problemCards = [
  {
    title: 'Un porcentaje que no siempre está a la vista',
    description:
      'En el mercado hay plataformas que cobran un porcentaje de todo lo que registrás en el sistema — incluso el efectivo que el tesorero carga a mano — y el porcentaje no siempre se publica. El costo del sistema sube cuando más crece la recaudación del club.',
  },
  {
    title: 'Ni una prueba si el club es chico',
    description:
      'Otras no te dejan empezar de a poco: desde el primer socio ya hay un mínimo fijo mensual. Para un club de barrio con 30 o 40 socios, eso puede ser una parte grande de lo que el club recauda por mes.',
  },
  {
    title: 'Un link de pago no alcanza',
    description:
      'Mandar el aviso y esperar no es un sistema de cobro. La mayoría de los socios no paga solo con el empujón del WhatsApp: hay que perseguir, recordar, insistir — y la morosidad se come el presupuesto del club.',
  },
];

const steps = [
  {
    icon: UserPlus,
    title: 'Registrá tu club',
    description: 'Completá los datos de tu institución. Revisamos el registro y te habilitamos el panel.',
  },
  {
    icon: Settings,
    title: 'Cargá el padrón y generá las cuotas',
    description: 'Importá tus socios desde Excel, definí los planes y generá las cuotas del mes en minutos.',
  },
  {
    icon: Wallet,
    title: 'Activá el débito automático y cobrá solo',
    description:
      'El socio autoriza una vez y la cuota se cobra sola todos los meses. Para el resto, links por WhatsApp, Mercado Pago, tarjeta y efectivo cargado a mano — todo en un solo lugar.',
  },
];

const features = [
  {
    icon: CreditCard,
    title: 'Débito automático: la cuota se cobra sola',
    description:
      'El socio autoriza una vez con Mercado Pago o Stripe y la cuota se cobra sola cada mes. Sin perseguir a nadie, sin depender de que alguien abra el link. Lo activás o desactivás desde el panel.',
  },
  {
    icon: Percent,
    title: 'Precio publicado, 0% sobre lo que recaudás',
    description:
      'Pagás un abono fijo por mes. No tomamos ningún porcentaje de lo que cobrás: ni de los pagos online, ni del efectivo que cargás a mano.',
  },
  {
    icon: Users,
    title: 'Gratis hasta 50 socios, para siempre',
    description:
      'Si tu club tiene hasta 50 socios, no pagás nada. No es una prueba: es gratis mientras tu club es chico.',
  },
  {
    icon: BellRing,
    title: 'Recordatorios por WhatsApp y email',
    description:
      'Avisá a tus socios las cuotas pendientes por WhatsApp y email, con plantillas que se personalizan solas.',
  },
  {
    icon: Receipt,
    title: 'Pagos online y comprobantes verificables',
    description:
      'Links de pago, transferencia y tarjeta. Cada cobro genera un comprobante con código QR que el socio puede verificar.',
  },
  {
    icon: Building2,
    title: 'Multi-institución',
    description:
      'Administrá varias instituciones desde un mismo panel, con su propio padrón, sus cuotas y sus reportes.',
  },
];

type EventFeature = {
  icon: LucideIcon;
  title: string;
  description: string;
  /** The event lifecycle phase this service belongs to (information design). */
  phase: EventPhase;
  /** Optional photo background (renders with the navy scrim + white copy). */
  photo?: string;
  /** Optional flow triptych, rendered fully readable inside the card. */
  flow?: string;
};

type EventPhase = 'before' | 'during' | 'close';

/**
 * The six services are not equals: they are phases of an event's life.
 * The phase labels are structural (the content really is a sequence), the
 * one deliberate organizing device of this section.
 */
const EVENT_PHASES: { id: EventPhase; label: string }[] = [
  { id: 'before', label: 'Antes del evento' },
  { id: 'during', label: 'Durante el evento' },
  { id: 'close', label: 'Al cerrar el evento' },
];

const eventFeatures: EventFeature[] = [
  {
    icon: ShoppingCart,
    title: 'Pre-venta y compras anticipadas',
    description:
      'Publicá tu catálogo antes del evento: combos de cantina, merchandising o lo que quieras. Tu público compra online y retira con voucher QR, sin hacer fila.',
    phase: 'before',
    flow: '/img/eventos-pre-venta.jpg',
  },
  {
    icon: Ticket,
    title: 'Entradas con QR',
    description:
      'Vendé entradas online con Mercado Pago o Stripe: el socio o visitante paga, recibe su entrada con código QR y entra con un escaneo. Sin app, sin planillas.',
    phase: 'before',
    photo: '/img/eventos-entradas.jpg',
  },
  {
    icon: Armchair,
    title: 'Sectores, mesas y asientos',
    description:
      'Organizá el espacio como quieras: canchas, sectores, mesas numeradas o butacas. Cada asiento se vende una sola vez, sin dobles reservas.',
    phase: 'before',
    flow: '/img/eventos-ubicaciones.jpg',
  },
  {
    icon: UtensilsCrossed,
    title: 'Cantina y barra bajo control',
    description:
      'Cargá el stock, vendé desde el celular en la barra y entregá los pedidos con entrega exacta. El inventario no se descontrola.',
    phase: 'during',
    photo: '/img/eventos-cantina.jpg',
  },
  {
    icon: MonitorSmartphone,
    title: 'Tótem de autoservicio',
    description:
      'Puntos de venta sin cola: el asistente elige en pantalla, paga con QR y retira su pedido. Funciona en tótems y en cualquier pantalla del predio.',
    phase: 'during',
    photo: '/img/eventos-totem.jpg',
  },
  {
    icon: Banknote,
    title: 'Caja cerrada, plata clara',
    description:
      'Sesiones de caja con arqueo y liquidación al cierre del evento: cuánto entró, cuánto se vendió y qué le corresponde al organizador.',
    phase: 'close',
    photo: '/img/eventos-pto-venta.jpg',
  },
];

const faqs = [
  {
    question: '¿Cómo funciona el débito automático?',
    answer:
      'El socio autoriza una vez — con Mercado Pago o tarjeta — y la cuota se cobra sola todos los meses, sin que tenga que hacer nada. Vos lo ves y lo controlás desde el panel, y se puede desactivar cuando quieras.',
  },
  {
    question: '¿Hay comisión sobre lo que recaudo?',
    answer:
      'No. Cero porcentaje. Pagás el abono mensual publicado y nada más. Las comisiones de Mercado Pago o Stripe por procesar pagos las cobra el medio de pago, no nosotros, y siempre las ves en tu panel.',
  },
  {
    question: '¿Puedo migrar mi padrón desde Excel?',
    answer:
      'Sí. En el panel tenés una importación de socios desde Excel: cargás el archivo, revisás los datos y listo. También podés exportar cuando quieras.',
  },
  {
    question: '¿Mis socios necesitan una app?',
    answer:
      'No. Reciben el link de pago por WhatsApp y pagan desde el celular, sin descargar nada. El club trabaja desde el panel, que también funciona instalado en el teléfono (PWA).',
  },
  {
    question: '¿Qué pasa si mi club es chico?',
    answer:
      'Hasta 50 socios es gratis, para siempre. No es una prueba: si tu club crece recién ahí pasás a un plan publicado.',
  },
  {
    question: '¿Cuánto cuesta de verdad?',
    answer:
      'Lo que ves en la página de precios es lo que se paga: un abono fijo por mes según el tramo de socios, 0% sobre lo recaudado, y podés cancelar cuando quieras.',
  },
];

export default async function LandingPage() {
  const landingPlans: LandingPlan[] = await getActiveLandingPlans();

  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      {/* Hero */}
      <header className="relative flex min-h-[72vh] flex-col items-center justify-center overflow-hidden px-6 pt-[calc(env(safe-area-inset-top)_+_6rem)] pb-16 text-center">
        <ParallaxBackdrop src="/img/landing-hero.jpg" />
        <div className="relative z-10 flex w-full flex-col items-center">
          <h1 className="text-5xl sm:text-6xl md:text-7xl font-heading font-extrabold tracking-tight mb-4">
            Libres Cobros
          </h1>
          <p className="text-primary font-mono text-xs tracking-[0.2em] uppercase mb-5 dark:text-[#d8b4fe]">
            Para clubes e instituciones
          </p>
          <h2 className="text-xl sm:text-2xl md:text-3xl font-heading font-semibold tracking-tight mb-6 max-w-2xl text-foreground/90">
            Cobrá tus cuotas sin comisiones ni letra chica.
          </h2>
          <p className="max-w-xl text-foreground/85 leading-relaxed mb-8">
            Débito automático incluido. Un precio publicado, sin porcentaje sobre lo que recaudás.
            Gratis hasta 50 socios.
          </p>
        <div className="flex flex-col sm:flex-row gap-4 mb-12">
          <Link
            href="/registro"
            className="inline-flex items-center justify-center gap-2 px-8 py-3 rounded-lg bg-accent text-white font-medium hover:bg-accent/90 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Registrar mi club
            <ArrowRight className="size-4" />
          </Link>
          <Link
            href="/login"
            className="inline-flex items-center justify-center px-8 py-3 rounded-lg border border-border font-medium hover:bg-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Ingresar
          </Link>
        </div>
        <HeroPanel />
        </div>
      </header>

      <SocialProofBar />

      <main>
        {/* Problem */}
        {/* LEGAL REVIEW: comparative market claims — approved wording lives in replica/launch/pricing.md (LEGAL REVIEW REQUIRED) */}
        <section id="problema" className="py-16 px-6 border-t border-border scroll-mt-24">
          <div className="max-w-4xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Por qué
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">
                Cobrar la cuota no debería costar un porcentaje de lo que el club recauda.
              </h2>
            </div>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {problemCards.map((card) => (
                <div key={card.title} className="p-6 rounded-xl border border-border bg-card">
                  <h3 className="text-lg font-heading font-bold mb-2">{card.title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{card.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="como-funciona" className="py-16 px-6 border-t border-border bg-secondary scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Cómo funciona
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">Tres pasos y empezás a cobrar</h2>
            </div>
            <div className="grid gap-8 sm:grid-cols-3">
              {steps.map((step, index) => {
                const Icon = step.icon;
                return (
                  <div key={step.title} className="relative">
                    <div className="mb-4 flex items-center gap-3">
                      <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-accent/10">
                        <Icon className="size-6 text-accent" />
                      </div>
                      <span className="font-mono text-sm text-muted-foreground">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                    </div>
                    <h3 className="text-lg font-heading font-bold mb-2">{step.title}</h3>
                    <p className="text-sm text-muted-foreground leading-relaxed">{step.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="funciones" className="py-16 px-6 border-t border-border scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Funciones
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">Lo esencial, sin letra chica</h2>
            </div>
            <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
              {features.map((feature) => {
                const Icon = feature.icon;
                return (
                  <div key={feature.title} className="p-6 rounded-xl border border-border bg-card">
                    <div className="flex size-12 items-center justify-center rounded-lg bg-accent/10 mb-4">
                      <Icon className="size-6 text-accent" />
                    </div>
                    <h3 className="text-lg font-heading font-bold mb-2">{feature.title}</h3>
                    <p className="text-sm text-muted-foreground leading-relaxed">{feature.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Eventos puntuales — new one-off events domain */}
        <section id="eventos" className="border-t border-border scroll-mt-24">
          {/* Festival photo band — cantina, merch and stage behind the pitch */}
          <div className="relative overflow-hidden px-6 py-16 text-center">
            <ParallaxBackdrop src="/img/landing-eventos.jpg" scrim="navy" />
            <div className="relative z-10 mx-auto max-w-2xl">
              <span className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/40 bg-white/10 px-4 py-1 font-mono text-xs font-medium uppercase tracking-[0.2em] text-white">
                Nuevo
              </span>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight text-white">
                Del club a la calle: festivales, cenas y torneos con entradas QR
              </h2>
              <p className="mt-4 leading-relaxed text-white/85">
                Vendé entradas, organizá sectores y mesas, atendé la cantina y cerrá la caja del
                evento — todo en un sistema aparte de las cuotas, con su propio ingreso y su
                propia liquidación.
              </p>
            </div>
          </div>
          <div className="bg-secondary px-6 py-16">
            <div className="max-w-5xl mx-auto space-y-12">
              {EVENT_PHASES.map((phase) => {
                const phaseFeatures = eventFeatures.filter((f) => f.phase === phase.id);
                return (
                  <section key={phase.id} aria-label={phase.label}>
                    <div className="mb-6 flex items-center gap-4">
                      <h3 className="text-sm font-heading font-bold text-foreground">
                        {phase.label}
                      </h3>
                      <div className="h-px flex-1 bg-border" />
                    </div>
                    <div className="grid gap-8 sm:grid-cols-2">
                      {phaseFeatures.map((feature) => {
                        const Icon = feature.icon;
                        return (
                          <div
                            key={feature.title}
                            className={`relative overflow-hidden p-6 rounded-xl border border-border ring-1 ring-accent/30${
                              feature.photo ? '' : ' bg-card'
                            }`}
                          >
                            {feature.photo && (
                              <>
                                <div
                                  aria-hidden="true"
                                  className="absolute inset-0 bg-cover bg-center"
                                  style={{ backgroundImage: `url(${feature.photo})` }}
                                />
                                <div aria-hidden="true" className="absolute inset-0 hero-scrim-navy" />
                              </>
                            )}
                            <div className="relative z-10">
                              <div
                                className={`flex size-12 items-center justify-center rounded-lg mb-4 ${
                                  feature.photo ? 'bg-white/15' : 'bg-accent/10'
                                }`}
                              >
                                <Icon
                                  className={`size-6 ${feature.photo ? 'text-white' : 'text-accent'}`}
                                />
                              </div>
                              <h3
                                className={`text-lg font-heading font-bold mb-2${feature.photo ? ' text-white' : ''}`}
                              >
                                {feature.title}
                              </h3>
                              <p
                                className={`text-sm leading-relaxed${feature.photo ? ' text-white/85' : ' text-muted-foreground'}`}
                              >
                                {feature.description}
                              </p>
                              {feature.flow && (
                                <Image
                                  src={feature.flow}
                                  alt={`Ejemplo de ${feature.title.toLowerCase()}`}
                                  width={1200}
                                  height={675}
                                  className="mt-4 w-full rounded-lg border border-border/60"
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            <p className="mt-12 text-center text-muted-foreground leading-relaxed">
              Se activa por club, cuando lo necesites —{' '}
              <Link href="/registro" className="font-medium text-primary hover:underline">
                registrá el tuyo y probalo →
              </Link>
            </p>
            </div>
          </div>
        </section>

        {/* Vista del panel */}
        {/* Social proof photo band — member showing PAGADA at the club gate */}
        <section className="relative overflow-hidden border-t border-border px-6 py-16 text-center">
          <ParallaxBackdrop src="/img/landing-socio.jpg" scrim="navy" />
          <div className="relative z-10 mx-auto max-w-2xl">
            <h2 className="mb-4 text-2xl font-heading font-extrabold tracking-tight text-white sm:text-3xl">
              La cuota al día, a la vista.
            </h2>
            <p className="leading-relaxed text-white/85">
              Tu socio ve “PAGADA” en su portal y lo muestra donde hace falta. El club sabe
              quién está al día sin perseguir a nadie.
            </p>
          </div>
        </section>

        <section id="vista-panel" className="py-16 px-6 border-t border-border bg-card scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Vista del panel
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">
                Así se ve tu club en Libres Cobros
              </h2>
              <p className="mt-4 text-muted-foreground max-w-2xl mx-auto">
                Capturas reales del panel de administración y del portal del socio.
              </p>
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              <AppScreenshot
                src="/screenshots/panel-admin.png"
                alt="Panel de administración: cuotas, pagos y reportes"
                caption="Panel admin — cuotas, pagos y reportes"
              />
              <AppScreenshot
                src="/screenshots/portal-socio.png"
                alt="Portal del socio: saldo, pago y comprobante"
                caption="Portal del socio - saldo, pago y comprobante"
              />
            </div>
          </div>
        </section>

        {/* Pricing */}
        {/* Prices are rendered from the active SaaS plan catalog (D7). Deactivated plans are hidden. */}
        <section id="precios" className="py-16 px-6 border-t border-border bg-secondary scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Precios
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">El precio que ves es el precio que pagás</h2>
            </div>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {landingPlans.map((plan) => (
                <div
                  key={plan.id}
                  className={`p-6 rounded-xl border bg-card flex flex-col ${
                    plan.highlight ? 'border-accent ring-1 ring-accent' : 'border-border'
                  }`}
                >
                  <h3 className="text-lg font-semibold">{plan.name}</h3>
                  <p className="text-sm text-muted-foreground mb-4">{plan.audience}</p>
                  <p className="text-3xl font-bold mb-1">{plan.price}</p>
                  <p className="text-sm text-muted-foreground mb-6">{plan.period}</p>
                  <Link
                    href="/registro"
                    className={`mt-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      plan.highlight
                        ? 'bg-accent text-white hover:bg-accent/90'
                        : 'border border-border hover:bg-muted'
                    }`}
                  >
                    Registrar mi club
                  </Link>
                </div>
              ))}
            </div>
            <p className="mt-8 text-center text-muted-foreground leading-relaxed">
              En todos los planes: <strong className="text-foreground">0% sobre lo que recaudás</strong> —
              ni de lo online, ni del efectivo que cargás a mano.{' '}
              <Link href="/precios" className="font-medium text-primary hover:underline">
                Ver precios completos y condiciones →
              </Link>
            </p>
          </div>
        </section>

        {/* Trust commitments */}
        {/* Payment coupon photo band — the member pays from the phone */}
        <section className="relative overflow-hidden border-t border-border px-6 py-16 text-center">
          <ParallaxBackdrop src="/img/landing-cupon.jpg" scrim="navy" />
          <div className="relative z-10 mx-auto max-w-2xl">
            <h2 className="mb-4 text-2xl font-heading font-extrabold tracking-tight text-white sm:text-3xl">
              Su cupón, en el celular.
            </h2>
            <p className="leading-relaxed text-white/85">
              Estado de la cuota, comprobante con QR y link de pago — todo desde el portal
              del socio, en cualquier momento.
            </p>
          </div>
        </section>

        <section id="compromisos" className="py-16 px-6 border-t border-border scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">
                Compromisos
              </p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">Cómo cobramos, en claro</h2>
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              {commitments.map((item) => (
                <div key={item.title} className="p-6 rounded-xl border border-border bg-card">
                  <h3 className="text-lg font-heading font-bold mb-2">{item.title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{item.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="py-16 px-6 border-t border-border bg-card scroll-mt-24">
          <div className="max-w-3xl mx-auto">
            <div className="text-center mb-12">
              <p className="text-accent font-mono text-xs tracking-[0.2em] uppercase mb-3">FAQ</p>
              <h2 className="text-3xl sm:text-4xl font-heading font-extrabold tracking-tight">Preguntas que nos hacen siempre</h2>
            </div>
            <div className="space-y-3">
              {faqs.map((faq) => (
                <details key={faq.question} className="group rounded-xl border border-border bg-card px-6 py-4">
                  <summary className="cursor-pointer font-semibold list-none flex items-center justify-between gap-4 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    {faq.question}
                    <span aria-hidden className="text-accent shrink-0 group-open:hidden">
                      +
                    </span>
                    <span aria-hidden className="text-accent shrink-0 hidden group-open:inline">
                      −
                    </span>
                  </summary>
                  <p className="mt-3 text-sm text-muted-foreground leading-relaxed">{faq.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final CTA — photo band (parallax, always navy scrim + white copy) */}
        <section className="relative overflow-hidden border-t border-border px-6 py-20 text-center">
          <ParallaxBackdrop src="/img/landing-cta.jpg" scrim="navy" />
          <div className="relative z-10 mx-auto max-w-2xl">
            <h2 className="mb-4 text-3xl font-heading font-extrabold tracking-tight text-white sm:text-4xl">
              Empezá gratis. Que la cuota se cobre sola.
            </h2>
            <p className="mb-8 leading-relaxed text-white/85">
              Si tu club tiene hasta 50 socios, no pagás nada. Activá el débito automático y dejá
              de perseguir cobros — el precio siguiente está publicado, sin sorpresas.
            </p>
            <Link
              href="/registro"
              className="inline-flex items-center justify-center gap-2 px-8 py-3 rounded-lg bg-accent text-white font-medium hover:bg-accent/90 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Registrar mi club
              <ArrowRight className="size-4" />
            </Link>
          </div>
        </section>
      </main>

      {/* Footer */}
      <Footer />
    </div>
  );
}
