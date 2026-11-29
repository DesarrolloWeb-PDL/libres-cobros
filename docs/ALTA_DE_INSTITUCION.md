# Alta de una institución — checklist operativo

Proceso estándar para dar de alta un club/institución nuevo. La plataforma es
multi-institución: todo el proceso se hace desde el panel, sin tocar código.
El único paso técnico (publicar la landing) lo realiza DesarrolloWeb al final.

**Requisito:** sesión de super admin en el panel de la plataforma.

---

##1. Crear la institución

- [ ] `Instituciones → Nueva`
- [ ] Nombre, **Slug** (minúsculas y guiones, es el identificador de la landing
      y del portal: `ej: club-ejemplo`), comisión (porcentaje o fijo) y estado `Activa`
- [ ] CUIT / condición IVA solo si va a emitir comprobantes (ARCA)

##2. Habilitar la landing (gate del super admin)

- [ ] `Instituciones → Editar → ☑ Habilitar la landing de esta institución → Guardar`

> Las instituciones nuevas **nacen con la landing deshabilitada**: hasta marcar
> este check, el administrador del club no ve `Panel → Landing` (ni desde el
> menú ni por URL directa). Las instituciones creadas antes de este gate quedaron
> habilitadas.

##3. Apariencia (marca del club)

- [ ] Seleccionar la institución desde el selector del panel (arriba del sidebar)
- [ ] `Apariencia → Logo / Escudo`: subir el escudo y elegir **Forma** (cuadrado / redondo)
- [ ] Colores de la institución: preset o personalizados (se aplican a la landing y al portal)

##4. Usuario administrador del club

- [ ] `Usuarios → Nuevo`, rol **Admin**, institución asignada = el club
- [ ] Compartirle el acceso (primer login con clave temporal)

##5. Cargar el contenido de la landing

`Panel → Landing` (visible recién ahora por el paso2). La landing nace **vacía**:

- [ ] **Portada principal**: imagen, titular, bajada, botón
      (o `☑ Solo imagen` si se quiere la foto sin texto encima)
- [ ] **Secciones**: orden (flechas), mostrar/ocultar (ojo) y secciones nuevas
- [ ] **Eventos** (carteles, máx 8) · **Autoridades** (máx 12) · **Contactos** (máx 10)
- [ ] **Historia** de la institución
- [ ] **Redes sociales**: elegir la red y escribir **solo el usuario** (el link se arma solo)
- [ ] Fondos por sección (imagen con parallax) y `Apariencia` de la landing:
      tema, `Mostrar el nombre del club junto al logo` y estilo de la portada

##6. Elegir el diseño (plantilla)

- [ ] En `Panel → Landing → Diseños de landing`, hacer click en la opción elegida:
      abre la demo **con el contenido de este club** (`?slug=`) y queda marcada
      con `Seleccionado ✓` — la elección queda guardada en la institución

> Opciones actuales: **Salgueiro** (enérgico), **Editorial** (clásico),
> **Impacto** (oscuro).

##7. Publicar el sitio estático *(paso a cargo de DesarrolloWeb)*

- [ ] Copiar `landing-template/variants/<diseño>/` + `landing-template/engine/app.js`
      a `landing-<slug>/` con su `config.js` (slug del club)
- [ ] Crear el repo `DesarrolloWeb-PDL/<slug>` y publicar (mismo flujo que
      `zumzum` y `club-libres`)

##8. Publicar la URL

- [ ] Pegar la URL del sitio publicado en `Panel → Landing → URL del sitio web`
      (se muestra como tarjeta en `/institucion/<slug>`)

##9. Verificación final

- [ ] La landing carga con el contenido y el diseño elegidos, sin errores en consola
- [ ] Header: solo el escudo (o con nombre, según la opción elegida) · footer con redes
- [ ] Links del footer: `Portal de socios`, `Administración` y `DesarrolloWeb-pdl`
- [ ] `/institucion/<slug>` muestra la tarjeta del sitio y el portal de pagos funciona con el logo

---

## Reglas del proceso

- **Nunca editar una landing copiada directamente.** Los cambios de plantilla se
  hacen en `landing-template/` primero y se propagan a todas las landings
  (ver `landing-template/README.md`).
- `config.js` es el único archivo distinto entre landings (lleva el slug).
- Mantener archivos **UTF-8 sin BOM**: no roundtrip de PowerShell en los
  archivos de la plantilla.
- El motor (`engine/app.js`) es único y compartido: toda mejora llega a todas
  las landings al propagarla.

## Roadmap

- Publicación de la landing como **servicio adicional por institución** (botón
  desde el panel, sin intervención técnica) — pendiente de acordar, gate por plan.
