/**
 * Landing de la institución — consume la API pública de Libres Cobros
 * (GET /api/public/landing/<slug>) y renderiza: portada publicitaria,
 * eventos (carteles), historia, autoridades, contactos y apariencia.
 */
(function () {
  const config = window.LC_CONFIG || {};
  const apiBase = (config.apiBase || '').replace(/\/$/, '');
  const slug = config.slug;
  const appRoot = apiBase; // app de Libres Cobros (mismo origen que la API por defecto)

  const $ = (id) => document.getElementById(id);

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value || '';
  }

  function setLogo(id, src, name, shape) {
    const img = $(id);
    const fallback = $(id.replace('logo', 'fallback'));
    if (src) {
      img.src = src;
      img.alt = name;
      img.hidden = false;
      img.style.borderRadius = shape === 'round' ? '50%' : '';
      if (fallback) fallback.hidden = true;
    } else if (name) {
      fallback.textContent = name.charAt(0).toUpperCase();
      fallback.hidden = false;
      if (img) img.hidden = true;
    } else {
      // No logo and no name: hide both (design preview with no institution).
      if (img) img.hidden = true;
      if (fallback) fallback.hidden = true;
    }
  }

  const reduceMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Parallax (hero + fondos de sección): la imagen va60px más lenta ----
  const parallaxItems = [];
  function registerParallax(layer) {
    const parent = layer.parentElement;
    if (parent) parallaxItems.push({ layer, parent });
  }
  let parallaxRaf = 0;
  function updateParallax() {
    parallaxRaf = 0;
    for (const item of parallaxItems) {
      const rect = item.parent.getBoundingClientRect();
      if (rect.bottom < -80 || rect.top > window.innerHeight + 80) continue;
      const p = Math.min(1, Math.max(0, -rect.top / Math.max(1, rect.height)));
      item.layer.style.transform = `translate3d(0, ${Math.round(-60 + p * 120)}px, 0)`;
    }
  }
  function requestParallax() {
    if (reduceMotion || parallaxRaf) return;
    parallaxRaf = requestAnimationFrame(updateParallax);
  }
  window.addEventListener('scroll', requestParallax, { passive: true });
  window.addEventListener('resize', requestParallax, { passive: true });

  // ---- Header sticky: shrink0.4s al hacer scroll (estilo salgueiro) ----
  const siteHeader = document.querySelector('.site-header');
  function updateHeader() {
    if (siteHeader) siteHeader.classList.toggle('scrolled', window.scrollY > 16);
  }
  window.addEventListener('scroll', updateHeader, { passive: true });

  // ---- Reveal on scroll (entrada suave; sin JS nada queda oculto) ----
  function setupReveal() {
    if (reduceMotion || !('IntersectionObserver' in window)) return;
    const targets = document.querySelectorAll(
      '.section:not([hidden]) .section-head, .event-card, .team-card, .contact-card, .prose'
    );
    if (!targets.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    targets.forEach((el) => {
      el.classList.add('reveal');
      io.observe(el);
    });
  }

  // ---- Ticker de novedades en el hero (titulares rotativos) ----
  let stopTicker = null;
  function startTicker(events) {
    const ticker = $('hero-ticker');
    const item = $('ticker-item');
    if (!ticker || !item) return null;
    const items = events.filter((e) => e.title);
    if (!items.length) return null;

    let index = 0;
    const show = () => {
      const ev = items[index % items.length];
      item.textContent = '';
      if (ev.date) {
        const date = document.createElement('span');
        date.className = 'ticker-date';
        date.textContent = `${ev.date} ·`;
        item.appendChild(date);
      }
      item.appendChild(document.createTextNode(ev.title));
      if (ev.link) {
        item.href = ev.link;
        item.target = '_blank';
        item.rel = 'noopener';
        item.classList.remove('plain');
      } else {
        item.removeAttribute('href');
        item.classList.add('plain');
      }
      ticker.hidden = false;
    };
    show();

    if (items.length < 2 || reduceMotion) return () => { ticker.hidden = true; };

    const interval = window.setInterval(() => {
      item.classList.add('fading');
      window.setTimeout(() => {
        index += 1;
        show();
        item.classList.remove('fading');
      }, 400);
    }, 4500);
    return () => {
      window.clearInterval(interval);
      ticker.hidden = true;
    };
  }

  // ---- Fondos de sección con parallax (cover) ----
  function setSectionCover(section, image) {
    let layer = section.querySelector('.cover-layer');
    if (image) {
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'cover-layer';
        section.insertBefore(layer, section.firstChild);
        const scrim = document.createElement('div');
        scrim.className = 'cover-scrim';
        section.insertBefore(scrim, layer.nextSibling);
        registerParallax(layer);
      }
      layer.style.backgroundImage = `url("${image}")`;
      section.classList.add('has-cover');
    } else if (layer) {
      layer.remove();
      const scrim = section.querySelector('.cover-scrim');
      if (scrim) scrim.remove();
      section.classList.remove('has-cover');
    }
  }

  const SECTION_BG = { events: 'eventos', history: 'historia', authorities: 'autoridades', contacts: 'contacto' };
  function applySectionBackgrounds(backgrounds) {
    Object.keys(SECTION_BG).forEach((key) => {
      const section = $(SECTION_BG[key]);
      if (!section) return;
      setSectionCover(section, backgrounds && backgrounds[key]);
    });
    requestParallax();
  }

  // ---- Secciones: orden, visibilidad, customs, nav y marca de agua ----
  const BUILTIN_SECTION = {
    events: 'eventos',
    history: 'historia',
    authorities: 'autoridades',
    contacts: 'contacto',
  };
  const BUILTIN_LABEL = {
    events: 'Eventos',
    history: 'Historia',
    authorities: 'Autoridades',
    contacts: 'Contacto',
  };

  let currentLanding = null;

  function sectionHasContent(sec) {
    const landing = currentLanding || {};
    switch (sec.kind) {
      case 'events':
        return (landing.events || []).length > 0;
      case 'history':
        return !!(landing.history || '').trim();
      case 'authorities':
        return (landing.authorities || []).length > 0;
      case 'contacts':
        return (landing.contacts || []).length > 0;
      default:
        // Customs: at least a title, a body or an image.
        return !!(sec.title || (sec.body || '').trim() || sec.image);
    }
  }

  function ensureSectionName(section, name) {
    let wm = section.querySelector('.section-name');
    if (!name) {
      if (wm) wm.remove();
      return;
    }
    if (!wm) {
      wm = document.createElement('div');
      wm.className = 'section-name';
      wm.setAttribute('aria-hidden', 'true');
      section.insertBefore(wm, section.firstChild);
    }
    wm.textContent = name;
  }

  function buildCustomSection(sec) {
    const section = document.createElement('section');
    section.id = 'sec-' + sec.id;
    section.className = 'section';
    const container = document.createElement('div');
    container.className = 'container';
    const head = document.createElement('header');
    head.className = 'section-head';
    const title = document.createElement('h2');
    head.appendChild(title);
    const prose = document.createElement('div');
    prose.className = 'prose';
    container.appendChild(head);
    container.appendChild(prose);
    section.appendChild(container);
    return section;
  }

  function updateCustomSection(section, sec) {
    const title = section.querySelector('.section-head h2');
    if (title) title.textContent = sec.title || '';
    const prose = section.querySelector('.prose');
    prose.innerHTML = '';
    (sec.body || '').split(/\n{2,}/).forEach((chunk) => {
      if (!chunk.trim()) return;
      const p = document.createElement('p');
      p.textContent = chunk.trim();
      prose.appendChild(p);
    });
    setSectionCover(section, sec.image || null);
  }

  function rebuildNav(list) {
    const nav = $('nav');
    if (!nav) return;
    nav.innerHTML = '';
    const inicio = document.createElement('a');
    inicio.href = '#inicio';
    inicio.textContent = 'Inicio';
    nav.appendChild(inicio);
    list.forEach((sec) => {
      const show = sec.visible !== false && sectionHasContent(sec);
      if (!show) return;
      const link = document.createElement('a');
      link.href = sec.kind === 'custom' ? '#sec-' + sec.id : '#' + BUILTIN_SECTION[sec.kind];
      link.textContent =
        sec.kind === 'custom' ? sec.title || 'Sección' : BUILTIN_LABEL[sec.kind];
      if (sec.kind !== 'custom') link.setAttribute('data-nav-section', sec.kind);
      nav.appendChild(link);
    });
  }

  function applySections(list) {
    const main = document.querySelector('main');
    if (!main || !Array.isArray(list) || !list.length) return;
    let visibleIndex = 0;
    list.forEach((sec) => {
      let section = null;
      if (sec.kind === 'custom') {
        section = document.getElementById('sec-' + sec.id);
        const isNew = !section;
        if (isNew) section = buildCustomSection(sec);
        updateCustomSection(section, sec);
      } else {
        section = $(BUILTIN_SECTION[sec.kind]);
      }
      if (!section) return;

      const show = sec.visible !== false && sectionHasContent(sec);
      section.hidden = !show;
      ensureSectionName(
        section,
        sec.kind === 'custom' ? sec.title || '' : BUILTIN_LABEL[sec.kind]
      );
      if (show) {
        section.classList.toggle('section-alt', visibleIndex % 2 === 1);
        visibleIndex += 1;
      }
      // Reorder inside <main>: hero (first child) never moves.
      main.appendChild(section);

      // Footer links follow visibility for built-ins.
      document.querySelectorAll(`[data-nav-section="${sec.kind}"]`).forEach((link) => {
        if (link.closest('#nav')) return; // nav is rebuilt below
        link.hidden = !show;
      });
    });
    rebuildNav(list);
  }

  // ---- Redes sociales (iconos en el footer) ----
  const SOCIAL_ICONS = {
    instagram:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M6.5 2H17.5A4.5 4.5 0 0 1 22 6.5V17.5A4.5 4.5 0 0 1 17.5 22H6.5A4.5 4.5 0 0 1 2 17.5V6.5A4.5 4.5 0 0 1 6.5 2ZM12 6.5A5.5 5.5 0 1 0 12 17.5A5.5 5.5 0 0 0 12 6.5Z"/><path d="M17.2 5.4A1.4 1.4 0 1 0 17.2 8.2A1.4 1.4 0 0 0 17.2 5.4Z"/></svg>',
    facebook:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21.5V13.5H16.2L16.6 10.4H13.5V8.4C13.5 7.5 13.75 6.9 15 6.9H16.7V4.15C16.4 4.1 15.4 4 14.25 4C11.85 4 10.2 5.45 10.2 8.15V10.4H7.5V13.5H10.2V21.5H13.5Z"/></svg>',
    youtube:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.6 6.2A2.6 2.6 0 0 0 19.8 4.4C18.2 4 12 4 12 4S5.8 4 4.2 4.4A2.6 2.6 0 0 0 2.4 6.2C2 7.85 2 11 2 11S2 14.15 2.4 15.8A2.6 2.6 0 0 0 4.2 17.6C5.8 18 12 18 12 18S18.2 18 19.8 17.6A2.6 2.6 0 0 0 21.6 15.8C22 14.15 22 11 22 11S22 7.85 21.6 6.2ZM10 14.5V7.5L16 11L10 14.5Z"/></svg>',
    x:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.7 3H20.6L14.2 10.3L21.7 21H15.8L11.2 14.7L5.9 21H3L9.8 13.2L2.6 3H8.6L12.8 8.7L17.7 3ZM16.7 19.3H18.3L7.8 4.6H6.1L16.7 19.3Z"/></svg>',
    tiktok:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M15.6 2.5c.4 1.7 1.6 3 3.3 3.2v2.7c-1.2 0-2.5-.4-3.5-1v6.4a5.4 5.4 0 1 1-5.4-5.4c.3 0 .6 0 .9.1v2.8a2.6 2.6 0 1 0 1.8 2.5V2.5h2.9z"/></svg>',
    whatsapp:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.7c-5.1 0-9.3 4.2-9.3 9.3 0 1.6.4 3.1 1.2 4.5L2.6 21.4l4.9-1.3c1.3.7 2.8 1.1 4.5 1.1 5.1 0 9.3-4.2 9.3-9.3S17.1 2.7 12 2.7Zm0 17c-1.4 0-2.7-.4-3.9-1l-.3-.2-2.9.8.8-2.8-.2-.3c-.8-1.2-1.2-2.6-1.2-4 0-4.2 3.4-7.5 7.5-7.5s7.5 3.4 7.5 7.5-3.4 7.8-7.5 7.8Zm4.1-5.6c-.2-.1-1.3-.7-1.5-.7-.2-.1-.4-.1-.5.1l-.6.8c-.1.1-.3.1-.4.1-.2 0-.6-.2-1.1-.7-.4-.5-.7-1.1-.8-1.3-.1-.2 0-.4.1-.5l.4-.5c.1-.1.1-.3.2-.4 0-.1 0-.3-.1-.4l-.6-1.4c-.2-.4-.4-.3-.5-.3h-.4c-.2 0-.4.1-.6.3-.2.2-.7.7-.7 1.7s.8 2 1 2.1c.1.1 1.5 2.4 3.7 3.2 1.4.5 2 .6 2.7.5.4-.1 1.3-.5 1.4-1.1.1-.6.1-1 .1-1.1-.1-.1-.2-.2-.4-.3Z"/></svg>',
  };

  function renderSocial(social) {
    const wrap = $('footer-social');
    if (!wrap) return;
    wrap.innerHTML = '';
    const items = (social || []).filter((s) => s && s.url && SOCIAL_ICONS[s.platform]);
    if (!items.length) {
      wrap.hidden = true;
      return;
    }
    items.forEach((s) => {
      const link = document.createElement('a');
      link.href = s.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = s.platform;
      link.setAttribute('aria-label', s.platform);
      link.innerHTML = SOCIAL_ICONS[s.platform];
      wrap.appendChild(link);
    });
    wrap.hidden = false;
  }

  function applyAppearance(appearance) {
    document.documentElement.dataset.theme = appearance.dark ? 'dark' : 'light';
    document.body.dataset.heroStyle =
      appearance.heroStyle === 'brand' || appearance.heroStyle === 'image'
        ? appearance.heroStyle
        : 'overlay';

    // Header: club name next to the logo only when the option is enabled.
    const brandName = $('brand-name');
    if (brandName) brandName.hidden = appearance.showBrandName !== true;

    // Landing logo size: sm (default) / md / lg, applied to header + footer.
    document.body.dataset.logoSize =
      appearance.logoSize === 'md' || appearance.logoSize === 'lg'
        ? appearance.logoSize
        : 'sm';

  // Footer settings.
  const footer = (appearance && appearance.footer) || {};
  const footerTag = $('footer-tag');
  if (footerTag) {
    if (footer.showTagline === false) footerTag.hidden = true;
    else { footerTag.hidden = false; if (footer.tagline) footerTag.textContent = footer.tagline; }
  }
  const footerSocial = $('footer-social');
  if (footerSocial && footer.showSocial === false) footerSocial.hidden = true;
  const footerLinks = document.querySelector('.footer-links');
  if (footerLinks) footerLinks.hidden = footer.showNavLinks === false;
  const footerPortal = $('footer-portal');
  if (footerPortal) footerPortal.hidden = footer.showPortalLink === false;
  const footerAdmin = $('footer-admin');
  if (footerAdmin) footerAdmin.hidden = footer.showAdminLink === false;
  const footerApp = $('footer-app');
  if (footerApp) footerApp.hidden = footer.showLibresBadge === false;
  const footerDev = document.querySelector('.footer-dev');
  if (footerDev) footerDev.hidden = footer.showDevCredit === false;
  const footerBottom = document.querySelector('.footer-bottom');
  if (footerBottom && footer.showCopyright === false) footerBottom.hidden = true;


    // Hide disabled sections (and their nav links).
    const map = { events: 'eventos', history: 'historia', authorities: 'autoridades', contacts: 'contacto' };
    Object.keys(map).forEach((key) => {
      const enabled = appearance.sections[key] !== false;
      const section = $(map[key]);
      if (section) section.hidden = !enabled;
      document.querySelectorAll(`[data-nav-section="${key}"]`).forEach((link) => {
        link.hidden = !enabled;
      });
    });
  }

  function renderCover(cover, club) {
    const title = $('hero-title');
    const kicker = $('hero-kicker');
    const subtitle = $('hero-subtitle');
    const cta = $('hero-cta');
    const bg = $('hero-bg');

    if (cover && cover.image) {
      bg.style.backgroundImage = `url("${cover.image}")`;
      document.body.dataset.heroImage = 'true';
    } else {
      document.body.dataset.heroImage = 'false';
    }

    // The institution name never appears in the hero: only the content the
    // admin writes (title/subtitle), otherwise the background image alone.
    const hasCustom = cover && (cover.title || cover.subtitle);
    kicker.hidden = true;
    if (hasCustom) {
      title.textContent = cover.title || '';
      title.hidden = !cover.title;
      subtitle.hidden = !cover.subtitle;
      subtitle.textContent = cover.subtitle || '';
    } else {
      title.textContent = '';
      title.hidden = true;
      subtitle.hidden = false;
      subtitle.textContent = 'Bienvenido/a — encontrá toda la información del club.';
    }

    if (cover && cover.ctaLabel && cover.ctaHref) {
      cta.hidden = false;
      cta.textContent = cover.ctaLabel;
      cta.href = cover.ctaHref;
    } else {
      cta.hidden = true;
    }
  }

  function renderEvents(events) {
    const grid = $('events-grid');
    grid.innerHTML = '';
    if (!events.length) return;

    events.forEach((event) => {
      const card = document.createElement(event.link ? 'a' : 'article');
      card.className = 'event-card';
      if (event.link) {
        card.href = event.link;
        card.target = '_blank';
        card.rel = 'noopener';
      }

      const media = document.createElement('div');
      media.className = 'event-media';
      if (event.image) {
        const img = document.createElement('img');
        img.src = event.image;
        img.alt = event.title || 'Flyer del evento';
        img.loading = 'lazy';
        media.appendChild(img);
      } else {
        media.classList.add('event-media-placeholder');
        media.textContent = (event.title || 'Evento').charAt(0).toUpperCase();
      }
      card.appendChild(media);

      const body = document.createElement('div');
      body.className = 'event-body';
      if (event.date) {
        const date = document.createElement('p');
        date.className = 'event-date';
        date.textContent = event.date;
        body.appendChild(date);
      }
      const title = document.createElement('h3');
      title.textContent = event.title || 'Evento';
      body.appendChild(title);
      if (event.link) {
        const more = document.createElement('span');
        more.className = 'event-more';
        more.textContent = 'Ver más →';
        body.appendChild(more);
      }
      card.appendChild(body);
      grid.appendChild(card);
    });
  }

  function renderHistory(history) {
    const body = $('history-body');
    body.innerHTML = '';
    if (!history || !history.trim()) return;
    history.split(/\n{2,}/).forEach((paragraph) => {
      const p = document.createElement('p');
      p.textContent = paragraph.trim();
      body.appendChild(p);
    });
  }

  function renderAuthorities(authorities) {
    const grid = $('team-grid');
    grid.innerHTML = '';
    if (!authorities.length) return;

    authorities.forEach((authority) => {
      const card = document.createElement('article');
      card.className = 'team-card';
      const avatar = document.createElement('div');
      avatar.className = 'team-avatar';
      avatar.textContent = (authority.name || '?').charAt(0).toUpperCase();
      const name = document.createElement('h3');
      name.textContent = authority.name;
      const role = document.createElement('p');
      role.textContent = authority.role || '';
      card.appendChild(avatar);
      card.appendChild(name);
      card.appendChild(role);
      grid.appendChild(card);
    });
  }

  function renderContacts(contacts) {
    const grid = $('contacts-grid');
    grid.innerHTML = '';
    if (!contacts.length) return;

    contacts.forEach((contact) => {
      const card = document.createElement('article');
      card.className = 'contact-card';

      const area = document.createElement('p');
      area.className = 'contact-area';
      area.textContent = contact.area;
      card.appendChild(area);

      if (contact.phone) {
        const phone = document.createElement('a');
        phone.className = 'contact-phone';
        phone.href = `tel:${contact.phone.replace(/[^\d+]/g, '')}`;
        phone.textContent = contact.phone;
        card.appendChild(phone);
      }
      if (contact.email) {
        const email = document.createElement('a');
        email.className = 'contact-email';
        email.href = `mailto:${contact.email}`;
        email.textContent = contact.email;
        card.appendChild(email);
      }
      if (contact.note) {
        const note = document.createElement('p');
        note.className = 'contact-note';
        note.textContent = contact.note;
        card.appendChild(note);
      }
      grid.appendChild(card);
    });
  }

  function applyLinks(club, landingUrl) {
    const portalHref = `${appRoot}/pagos/${club.slug}`;
    $('header-cta').href = portalHref;
    $('header-cta').hidden = false;
    $('footer-portal').href = portalHref;
    $('footer-admin').href = `${appRoot}/login`;
    $('footer-app').href = `${appRoot}/`;
    void landingUrl;
  }

  function render(data) {
    const club = data.club;
    const landing = data.landing || {};

    document.title = `${club.name || 'Vista previa del diseño'}`;
    setText('meta-description', `${club.name} — información, eventos y contacto del club.`);
    setText('brand-name', club.name);
    setText('footer-name', club.name);
    setText('footer-legal', club.name);
    setText('footer-watermark', club.siglas || club.slug);
    setText('year', String(new Date().getFullYear()));

    setLogo('brand-logo', club.logoUrl, club.name, club.logoShape);
    setLogo('footer-logo', club.logoUrl, club.name, club.logoShape);

    // Brand colors from the institution config.
    const root = document.documentElement.style;
    root.setProperty('--primary', club.primaryColor || '#16a34a');
    root.setProperty('--secondary', club.secondaryColor || '#4ade80');
    root.setProperty('--accent', club.accentColor || '#15803d');

    applyLinks(club, landing.url);
    applyAppearance(landing.appearance || { dark: false, sections: {}, heroStyle: 'overlay' });
    renderCover(landing.cover, club);
    renderEvents(landing.events || []);
    renderHistory(landing.history);
    renderAuthorities(landing.authorities || []);
    renderContacts(landing.contacts || []);

    // Sections with no content stay hidden even when enabled.
    if (!(landing.events || []).length) $('eventos').hidden = true;
    if (!(landing.history || '').trim()) $('historia').hidden = true;
    if (!(landing.authorities || []).length) $('autoridades').hidden = true;
    if (!(landing.contacts || []).length) $('contacto').hidden = true;

    // Salgueiro-style extras: section parallax covers, hero ticker, reveals.
    currentLanding = landing;
    applySectionBackgrounds(landing.backgrounds || {});
    renderSocial(landing.social || []);
    // Effective list: from the API, or the legacy default (appearance visibility)
    // so ordering/watermarks/nav also work before the API carries `sections`.
    const sectionList =
      Array.isArray(landing.sections) && landing.sections.length
        ? landing.sections
        : ['events', 'history', 'authorities', 'contacts'].map((kind) => {
            const legacy = (landing.appearance && landing.appearance.sections) || {};
            return {
              id: kind,
              kind,
              visible: legacy[kind] !== false,
              title: '',
              body: '',
              image: null,
            };
          });
    applySections(sectionList);
    if (stopTicker) stopTicker();
    stopTicker = null;
    const sections = (landing.appearance && landing.appearance.sections) || {};
    if (sections.events !== false) stopTicker = startTicker(landing.events || []);
    setupReveal();
    requestParallax();

    document.body.classList.add('ready');
  }

  async function load() {
    $('load-error').hidden = true;
    if (!slug) {
      // No institution selected: render the empty state (design preview only,
      // no club content) so templates never show another club's data.
      render({ club: { name: '', slug: '', siglas: '', logoUrl: null, logoShape: 'square', primaryColor: null, secondaryColor: null, accentColor: null, bgColor: null }, landing: { appearance: { dark: false, sections: {}, heroStyle: 'image', showBrandName: false } } });
      return;
    }
    try {
      const response = await fetch(`${apiBase}/api/public/landing/${encodeURIComponent(slug)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      render(data);
    } catch (error) {
      console.error('Landing load failed:', error);
      $('load-error').hidden = false;
    }
  }

  // Mobile menu (delegated: nav links are rebuilt per section list).
  $('menu-toggle').addEventListener('click', () => {
    const nav = $('nav');
    const open = nav.classList.toggle('open');
    $('menu-toggle').setAttribute('aria-expanded', String(open));
    $('menu-toggle').textContent = open ? '✕' : '☰';
  });
  $('nav').addEventListener('click', (event) => {
    if (event.target.closest('a')) {
      $('nav').classList.remove('open');
      $('menu-toggle').setAttribute('aria-expanded', 'false');
      $('menu-toggle').textContent = '☰';
    }
  });

  $('retry').addEventListener('click', load);
  updateHeader();
  const heroBg = $('hero-bg');
  if (heroBg) registerParallax(heroBg);
  requestParallax();
  load();
})();
