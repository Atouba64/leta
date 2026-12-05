# Leta design system — class reference

Live demo of every component: [`/styleguide.html`](./styleguide.html) (noindex).
Source: `assets/css/leta.css` (tokens + components) · `assets/js/site.js` (behaviours) · `assets/img/icons.svg` (icon sprite).
No framework, no build step beyond `node scripts/site/build.mjs` (partials).

---

## 1. Page template

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <!-- @partial:head -->
    <!-- @end:head -->
    <title>Page title · Leta</title>
    <meta name="description" content="…" />
    <link rel="canonical" href="https://leta.repair/page.html" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="…" />
    <meta property="og:description" content="…" />
    <meta property="og:url" content="https://leta.repair/page.html" />
    <meta property="og:image" content="https://leta.repair/assets/img/og-default.jpg" />
    <meta name="twitter:title" content="…" />
    <meta name="twitter:description" content="…" />
    <meta name="twitter:image" content="https://leta.repair/assets/img/og-default.jpg" />
  </head>
  <body class="site" data-page="jobs">
    <!-- @partial:header -->
    <!-- @end:header -->
    <main id="main">…</main>
    <!-- @partial:footer -->
    <!-- @end:footer -->
    <!-- page-specific scripts go after the footer partial -->
  </body>
</html>
```

Run `node scripts/site/build.mjs` to fill the partials (`scripts/site/partials/{head,header,footer}.html`).

- `head` partial: theme snippet, `color-scheme`, `theme-color`, favicon, apple-touch-icon, manifest, fonts (`display=swap`), `leta.css`, shared OG/Twitter tags.
- `header` partial: skip link, sticky header, primary nav, theme toggle, `[data-nav-auth]`, mobile drawer `<dialog id="site-drawer">`.
- `footer` partial: footer + scripts (`/contact-config.js`, `/assets/js/site.js`, `/assets/js/auth-nav.js` module, chat widgets).
- `body.site` makes the footer stick to the bottom on short pages. `data-page` marks the matching `[data-nav]` link with `aria-current="page"`. Values in use: `home jobs launchpad calculator clients government pricing technicians partners coverage about trust contact sources terms privacy get-the-app`.
- App pages that use `.app-shell` can skip the header/footer partials but should still include the `head` partial and `/assets/js/site.js`.

### Theme snippet (must run in `<head>` before CSS — the `head` partial already contains it)

```html
<script>(function(){var d=document.documentElement;d.classList.add("js");try{var t=localStorage.getItem("leta-theme");if(t==="light"||t==="dark")d.setAttribute("data-theme",t)}catch(e){}})();</script>
```

Themes: no attribute = follow the OS; `data-theme="light"` / `"dark"` = forced. Toggle cycles system → light → dark and persists in `localStorage["leta-theme"]` (removed for "system").

### Nav auth slot

`<div class="nav-auth" data-nav-auth>` in the header holds "Sign in" + "Get started". `/assets/js/auth-nav.js` replaces its contents when signed in. Use `.btn--sm` buttons or an `.avatar` inside so it fits at 360px (the ghost "Sign in" button is hidden below 375px).

---

## 2. Tokens (CSS custom properties)

| Group | Tokens |
|---|---|
| Surfaces | `--bg` page · `--surface` cards · `--surface-2` alt band/sunken · `--surface-3` hover · `--overlay` |
| Text | `--text` · `--text-soft` · `--text-muted` (all AA on bg/surface) · `--text-inverse` |
| Lines | `--border` · `--border-strong` · `--border-input` (≥3:1 for form controls) |
| Accent | `--accent` (#2563eb / #60a5fa) · `--accent-hover` · `--accent-text` · `--accent-surface` · `--accent-surface-strong` · `--accent-border` · `--accent-glow` |
| Primary buttons | `--primary` · `--primary-hover` · `--primary-active` · `--on-primary` |
| Status | `--success|warning|danger|info` + `-surface` + `-border`; `--danger-solid` |
| Type | `--font-sans` (Plus Jakarta Sans) · `--font-mono` (IBM Plex Mono) · fluid `--step--2 … --step-6` |
| Space | `--space-1` (4px) `-2 -3 -4 -5 -6 -8 -10 -12 -16 -20 -24` · `--space-section` |
| Layout | `--container` 1200px · `--container-narrow` 760px · `--container-wide` 1360px · `--gutter` · `--header-h` |
| Radius | `--radius-xs` 6 · `-sm` 10 · `-md` 14 · `-lg` 20 · `-xl` 28 · `-pill` |
| Shadow | `--shadow-xs|sm|md|lg|xl` · `--shadow-accent` · `--focus-ring` |
| Z-index | `--z-raised` 10 · `--z-sticky` 100 · `--z-header` 200 · `--z-tabbar` 210 · `--z-drawer` 1000 · `--z-modal` 1100 · `--z-toast` 1200 · `--z-tooltip` 1300 |
| Motion | `--ease-out` · `--ease-in-out` · `--ease-spring` · `--dur-fast` 120ms · `--dur` 200ms · `--dur-slow` 360ms (all ~0 under `prefers-reduced-motion`) |

Breakpoints (min-width): 640 (sm), 768 (md), 1024 (lg), 1180 (desktop nav). Forced-colors mode is handled globally.

---

## 3. Layout

| Class | Notes |
|---|---|
| `.container` (`--narrow`, `--wide`) | centered, safe-area gutters |
| `.section` (`--tight`, `--alt`, `--accent`, `--flush-top`) | vertical rhythm; `--alt` = tinted band; `--accent` = blue band (inverts tokens) |
| `.section-head` (`--center`, `--split`) | `.eyebrow` + `h2` + `.lede` |
| `.grid` | auto-fit; set `style="--grid-min: 18rem; --grid-gap: …"` |
| `.grid--2/3/4` | fixed responsive columns (1 → 2 @640 → 3/4 @1024) |
| `.stack` (`--xs --sm --lg --xl`) | vertical flex with gap (`--stack-gap`) |
| `.cluster` (`--sm --lg --between --center --end`) | wrapping row with gap |
| `.split` (`--wide-left --wide-right --reverse --top`) | 2 columns ≥900px |
| `.with-toc` + `.toc` | sticky table of contents + content (legal pages) |
| `.prose` | long-form text |
| `.flow` | owl spacing between children |

## 4. Typography helpers

`.display` `.h1`–`.h4` `.eyebrow` (`.eyebrow--pill`) `.lede` `.gradient-text` `.link-arrow` `.list-check` (`--muted`, `.list-x`) `.mono` `.numeric` `kbd`/`.kbd`.

## 5. Icons

```html
<svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-search"/></svg>
```
Sizes: `.icon--sm` (16) `.icon--lg` (24) `.icon--xl` (32). Rounded tile: `<span class="icon-tile">…</span>` (`--lg`, `--neutral`).
IDs: `search pin dollar briefcase clock check check-circle arrow-right external x menu sun moon monitor rocket calculator landmark upload download import link bookmark info alert shield lock users user headset layers sparkles route message phone mail calendar home list sliders settings bell trend plus filter chevron-down chevron-right star wrench building globe flag clipboard file smartphone share plus-square more zap eye target receipt wifi-off compass handshake log-in grid inbox` (prefix `i-`).

---

## 6. Components

### Buttons
```html
<a class="btn btn--primary" href="…">Primary</a>
<button class="btn btn--secondary btn--sm">Secondary</button>
<button class="btn btn--ghost">Ghost</button>
<button class="btn btn--danger">Delete</button>
<button class="btn btn--ghost btn--icon" aria-label="Save job"><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-bookmark"/></svg></button>
<button class="btn btn--primary btn--block" aria-busy="true">Saving…</button>   <!-- loading: aria-busy="true" or .is-loading -->
```
Sizes: `--sm` (36px) · default (44px) · `--lg` (52px). Also `--block`, `--block-mobile` (full width < 640px), `--link`, `--inverse` / `--outline-inverse` (on blue bands), `--square`. `.btn-primary`/`.btn-secondary` exist only as aliases for the chat widgets.

### Forms
```html
<form class="form">
  <div class="form-grid">
    <div class="field">
      <label class="field__label" for="title">Job title <span class="field__optional">(optional)</span></label>
      <input class="input" id="title" name="title" aria-describedby="title-help title-err" />
      <p class="field__help" id="title-help">Shown on the job card.</p>
      <p class="field__error" id="title-err">Enter a title.</p>      <!-- visible when .field.is-invalid -->
    </div>
    <div class="field"><label class="field__label" for="kind">Kind</label><select class="select" id="kind">…</select></div>
    <div class="field field--full"><label class="field__label" for="d">Details</label><textarea class="textarea" id="d"></textarea></div>
    <div class="form-actions"><button class="btn btn--primary">Post job</button></div>
  </div>
</form>
```
- Error state: add `.is-invalid` on `.field` **and** `aria-invalid="true"` on the control.
- `.check` (checkbox/radio row, `.check--card` for selectable cards), `.check-group` (`--grid`), `.fieldset`.
- Switch: `<label class="switch"><input class="switch__input" type="checkbox" role="switch"><span class="switch__track" aria-hidden="true"></span>Alerts</label>`
- Range: `<input type="range" class="range">` inside `.range-field` with `.range-field__row` + `.range-field__value`.
- Drop zone: `<label class="dropzone" data-dropzone><input class="dropzone__input" type="file" accept=".csv,.json"><svg class="icon icon--xl dropzone__icon">…</svg><span class="dropzone__title">Drop a CSV or JSON file</span><span class="dropzone__hint">or click to browse</span><span class="dropzone__files" data-dropzone-files></span></label>` — site.js handles drag state and shows file names; listen for `change` on the input.
- Input group: `<div class="input-group"><span class="input-group__icon"><svg class="icon">…</svg></span><input class="input"></div>`; addons: `.input-group__addon` (e.g. `$`, `/hr`), or a trailing `.btn`.
- Sizes: `.input--sm`, `.input--lg`, `.input--mono`. `.honeypot` for spam traps.

### Chips / filter pills
```html
<div class="chip-group" role="group" aria-label="Job kind">
  <button class="chip" type="button" aria-pressed="true" data-toggle-pressed>Work orders</button>
  <button class="chip" type="button" aria-pressed="false" data-toggle-pressed>Bids / RFPs <span class="chip__count">12</span></button>
</div>
```
`data-toggle-pressed` makes site.js flip `aria-pressed` (omit it if your code manages state). `.chip--sm`, `.chip--static` (non-interactive tag), `.chip__remove`, `.chip-scroller` (single-row horizontal scroll on phones), `.chip-list` (`ul`).

### Badges
`.badge` + `--neutral|--accent|--success|--warning|--danger|--info|--solid`, `--dot`, `--lg`.

**Source-category badge** — put the category id on `data-category`:
```html
<span class="badge" data-category="state_procurement">Virginia eVA</span>
```
Ids (from `packages/core/src/registry.js`): `leta` `b2b_marketplace` `staffing_board` `freelance_marketplace` `home_services` `job_aggregator_api` `ats_public_board` `rfp_aggregator` `state_procurement` `local_procurement` `federal_procurement` `defense_prime` `small_business_support`. Any element with `data-category` gets `--cat-h`/`--cat-c` (used by `.job-card` accent border, `.source-chip`, `.cat-dot`). Text stays AA in both themes; always render the label text (color is never the only signal).

**Apply mode label**: `<span class="apply-mode" data-apply-mode="leta">Apply in Leta</span>` — values `leta` · `external_guided` ("Launchpad · guided") · `external_direct` ("Apply on source").

### Cards
`.card` (`--flat --sunken --accent --pad-sm --pad-lg --interactive`), parts `.card__header .card__title .card__text .card__body .card__footer(--divided) .card__media`. Interactive card = whole card clickable via a stretched link: put `.card__link` on the title's `<a>`; buttons/links inside stay clickable above it.
`.feature` (`.icon-tile` + `.feature__title` + `.feature__text`).

### Job card
```html
<article class="card card--interactive job-card" data-category="federal_procurement">
  <header class="job-card__head">
    <div class="job-card__source"><span class="badge" data-category="federal_procurement">SAM.gov</span><span class="badge badge--neutral">Bid / RFP</span></div>
    <time class="job-card__time" datetime="2026-12-04T09:00:00Z">2h ago</time>
  </header>
  <h3 class="job-card__title"><a class="card__link" href="/jobs.html?id=…">Network cabling refresh, 3 sites</a></h3>
  <p class="job-card__org">Agency or client name</p>
  <ul class="job-card__meta">
    <li><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-pin"/></svg>Lynchburg, VA</li>
    <li><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-dollar"/></svg><span class="job-card__pay">$55–65/hr</span></li>
    <li><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-briefcase"/></svg>Work order</li>
  </ul>
  <ul class="job-card__skills"><li class="chip chip--sm chip--static">Cabling</li></ul>
  <footer class="job-card__foot">
    <span class="apply-mode" data-apply-mode="external_guided">Launchpad · guided</span>
    <div class="job-card__actions">
      <button class="btn btn--ghost btn--icon btn--sm" type="button" aria-label="Save job"><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-bookmark"/></svg></button>
      <a class="btn btn--primary btn--sm" href="…">View steps</a>
    </div>
  </footer>
</article>
```
Lists: `<ul class="job-list">` of `<li>` cards. `.job-card--compact` for dense lists.

### Stat tile
`<div class="stat"><p class="stat__label">Net profit</p><p class="stat__value">$182</p><p class="stat__meta stat__meta--up">…</p></div>` · `.stat--accent` · wrap in `.stat-row`.

### Bento grid
`.bento` > `.bento__tile` (`--wide` 4/6 cols, `--half` 3/6, `--full`, `--tall`, `--accent` blue, `--tinted`) with `.bento__title .bento__text .bento__visual`. 6 cols ≥1024, 2 cols ≥768, 1 col on phones.

### Tabs
```html
<div class="tabs" data-tabs>
  <div class="tabs__list" role="tablist" aria-label="Audience">
    <button class="tabs__tab" role="tab" id="t-tech" aria-controls="p-tech" aria-selected="true">Technicians</button>
    <button class="tabs__tab" role="tab" id="t-client" aria-controls="p-client" aria-selected="false" tabindex="-1">Clients</button>
  </div>
  <div class="tabs__panel" role="tabpanel" id="p-tech" aria-labelledby="t-tech" tabindex="0">…</div>
  <div class="tabs__panel" role="tabpanel" id="p-client" aria-labelledby="t-client" tabindex="0" hidden>…</div>
</div>
```
Arrow keys / Home / End handled by site.js; fires `leta:tabchange` on the `[data-tabs]` element. Variant: `.tabs--underline`.

### Accordion
`<div class="accordion"><details class="accordion__item" name="faq"><summary class="accordion__summary">Question</summary><div class="accordion__body"><p>…</p></div></details></div>` (`name` makes it exclusive in supporting browsers).

### Stepper (vertical, for Launchpad / onboarding tracker)
```html
<ol class="stepper">
  <li class="stepper__step" data-state="done"><span class="stepper__marker" aria-hidden="true"></span>
    <div class="stepper__content"><p class="stepper__title"><span class="visually-hidden">Completed: </span>Create account</p><p class="stepper__desc">…</p></div></li>
  <li class="stepper__step" data-state="active" aria-current="step"><span class="stepper__marker" aria-hidden="true"></span>
    <div class="stepper__content"><p class="stepper__title">Upload insurance</p><p class="stepper__desc">…</p>
      <div class="stepper__actions"><a class="btn btn--primary btn--sm" href="…">Open platform</a><button class="btn btn--secondary btn--sm">Mark done</button></div></div></li>
  <li class="stepper__step" data-state="todo"><span class="stepper__marker" aria-hidden="true"></span>…</li>
</ol>
```
Empty markers auto-number (done = check mark). `.stepper--compact`.

### Wizard steps (horizontal, for multi-step forms)
```html
<p id="wizard-progress" aria-live="polite">Step 2 of 4 · Skills</p>
<ol class="wizard-steps" aria-label="Application progress">
  <li class="is-done">Contact</li>
  <li class="is-active">Skills</li>
  <li>Profile</li>
  <li>Review</li>
</ol>
```
State via `.is-active` / `.is-done` or `data-state="active|done"`. Steps auto-number; done shows a check. From 768px the pills wrap; below 768px they show numbers only, so always pair the list with an `aria-live` text line that names the current step (as on `/tech-onboarding.html`).

### Progress
`<progress class="progress" value="3" max="7">3 of 7</progress>` or `<div class="progress" role="progressbar" aria-valuenow="40" aria-valuemin="0" aria-valuemax="100" aria-label="Onboarding"><span class="progress__bar" style="--value:40%"></span></div>`. `.progress--lg`, `.progress--success`, label row `.progress-label`.

### Modal & sheet (native `<dialog>`)
```html
<button class="btn btn--primary" data-open="import-dialog" aria-controls="import-dialog" aria-expanded="false">Import</button>
<dialog class="modal" id="import-dialog" aria-labelledby="import-title">
  <div class="modal__head"><h2 class="modal__title" id="import-title">Import jobs</h2>
    <button class="btn btn--ghost btn--icon" data-close aria-label="Close">…x icon…</button></div>
  <div class="modal__body">…</div>
  <div class="modal__foot"><button class="btn btn--secondary" data-close>Cancel</button><button class="btn btn--primary">Import</button></div>
</dialog>
```
- `.sheet` (same parts: `.sheet__head .sheet__title .sheet__body .sheet__foot`, `--wide`): bottom sheet on phones, right panel ≥768px. Good for job detail / filters.
- `.modal--lg`. Programmatic: `LetaDialog.open(el, triggerEl)` / `LetaDialog.close(el)`. Esc, backdrop click, focus trap, scroll lock and focus return are automatic.

### Toasts
`letaToast("Job saved", { tone: "success" })` — tones `info` (default) · `success` · `warning` · `danger`; `timeout` ms (0 = sticky). Region is created on demand (`.toast-region[data-toast-region]`, `aria-live="polite"`).

### Table (collapses to cards < 768px)
```html
<div class="table-wrap"><table class="table table--stack">
  <thead><tr><th scope="col">Platform</th><th scope="col">Status</th><th scope="col" class="num">Net</th></tr></thead>
  <tbody><tr><th scope="row" data-label="Platform">Field Nation</th><td data-label="Status"><span class="badge badge--warning">In review</span></td><td data-label="Net" class="num">$182.40</td></tr></tbody>
</table></div>
```

### Empty state · skeleton · avatar · callout · kbd · tooltip
- `.empty` > `.empty__icon` `.empty__title` `.empty__text` `.empty__actions`.
- Skeleton: `.skeleton` + `--text` (`style="--w:60%"`) `--title` `--avatar` `--pill` `--block` (`--h`), container `.skeleton-card`; set `aria-busy="true"` on the region being loaded.
- `.avatar` (`--sm --lg --xl --square`) with initials or `<img>`; `.avatar-group`.
- `.callout` + `--info|--success|--warning|--danger|--accent`, children `svg.icon` + `.callout__body` > `.callout__title`. Use `role="status"`/`role="alert"` only for live messages.
- `<kbd>` or `.kbd`.
- Tooltip (supplementary text only; never the only label): `<span class="tooltip"><button class="btn btn--ghost btn--icon" aria-describedby="tip-1" aria-label="Fee info">i</button><span class="tooltip__bubble" role="tooltip" id="tip-1">Platform fee is deducted before payout.</span></span>` (`.tooltip--bottom`). Esc dismisses.

### Pricing
```html
<div data-billing-scope data-billing="monthly">
  <fieldset class="billing-toggle"><legend class="visually-hidden">Billing period</legend>
    <label class="billing-toggle__option"><input type="radio" name="billing" value="monthly" checked><span>Monthly</span></label>
    <label class="billing-toggle__option"><input type="radio" name="billing" value="yearly"><span>Yearly <span class="billing-toggle__save">save 31%</span></span></label>
  </fieldset>
  <div class="pricing">
    <article class="price-card price-card--featured"><span class="price-card__ribbon">Most popular</span>
      <h3 class="price-card__name">Pro</h3>
      <p class="price-card__price"><span class="price-card__amount when-monthly">$12</span><span class="price-card__amount when-yearly">$99</span>
        <span class="price-card__period when-monthly">/month</span><span class="price-card__period when-yearly">/year</span></p>
      <ul class="price-card__features"><li>…</li></ul>
      <div class="price-card__cta"><a class="btn btn--primary" href="/auth/signup.html?plan=tech_pro_monthly"
         data-checkout-plan="tech_pro_monthly" data-plan-monthly="tech_pro_monthly" data-plan-yearly="tech_pro_yearly">Go Pro</a></div>
    </article>
  </div>
</div>
```
`.when-monthly` / `.when-yearly` show per period. site.js swaps `data-checkout-plan` and the `/auth/signup.html?plan=` href on toggle. Plan ids: `tech_pro_monthly` `tech_pro_yearly` `client_boost` `client_business_monthly` `bid_desk_monthly` `verified_badge`.

### Source strip / marquee
`.source-strip` > `.source-strip__group` > `.source-strip__label` + `ul.source-strip__items` > `li.source-chip[data-category]`. Marquee: `.marquee` > `.marquee__track` with the list duplicated (`aria-hidden="true"` on the copy); static and wrapped under reduced motion.

### Marketing blocks
`.hero` (`--grid`) with `.hero__grid .hero__copy .hero__title .hero__lede .hero__note`, `.hero-visual` + `.hero-stack` (stacked job cards) · `.page-hero` + `.page-hero__inner .page-hero__title` · `.searchbar` (`.searchbar__field` + `.searchbar__input`) · `.cta-band` · `.steps` > `.steps__item` (`.steps__title .steps__text`) · `.calc-preview` · `.kv` (dl) · `.breadcrumb`.

### App shell (signed-in portals)
```html
<body>
<div class="app-shell">
  <aside class="app-shell__sidebar" aria-label="Workspace">
    <a class="brand app-shell__brand" href="/" aria-label="Leta home"><span class="brand__mark" aria-hidden="true"></span><span class="brand__word" aria-hidden="true">Leta<span class="brand__dot">.</span></span></a>
    <nav aria-label="Workspace"><ul class="app-nav">
      <li><a class="app-nav__link" href="/app/tech/" aria-current="page"><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-home"/></svg><span class="app-nav__label">Home</span></a></li>
      <li><a class="app-nav__link" href="…"><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-bookmark"/></svg><span class="app-nav__label">Saved</span><span class="badge badge--accent app-nav__badge">3</span></a></li>
    </ul></nav>
    <div class="app-shell__sidebar-foot">…</div>
  </aside>
  <header class="app-shell__topbar"><h1 class="app-shell__title">Dashboard</h1><div class="app-shell__topbar-actions">…</div></header>
  <main class="app-shell__main" id="main"><div class="app-shell__content">
    <div class="page-header"><div><h2 class="page-header__title">…</h2><p class="page-header__desc">…</p></div><div class="cluster">…</div></div>
    …
  </div></main>
  <nav class="app-shell__tabbar" aria-label="Workspace">
    <a class="app-tab" href="/app/tech/" aria-current="page"><svg class="icon" aria-hidden="true"><use href="/assets/img/icons.svg#i-home"/></svg>Home</a>
    …(max 5)
  </nav>
</div>
</body>
```
≥1024px: full sidebar · 768–1023px: icon rail (labels visually hidden) · <768px: bottom tab bar. Also `.toolbar` (+ `.toolbar__spacer`) for filter rows.

---

## 7. Utilities

`.visually-hidden` (`.sr-only`), `.visually-hidden-focusable`, `.skip-link` · text `.text-soft .text-muted .text-accent .text-success .text-warning .text-danger .text-center .text-right .text-sm .text-xs .text-lg .fw-600 .fw-700 .nowrap .truncate .measure` · spacing `.mt-0/2/4/6/8/12 .mb-0/2/4/8 .mx-auto .p-0 .gap-2/4/8 .w-full` · visibility `.hide-sm .show-sm-only .hide-md-down .hide-lg-up` · `.divider` · `.reveal` (fade-up on scroll; `style="--reveal-delay:120ms"`).

## 8. Behaviours in `/assets/js/site.js`

| Hook | Behaviour |
|---|---|
| `[data-theme-toggle]` (+ `[data-theme-label]`) | theme cycle, updates `theme-color` |
| `body[data-page]` ↔ `[data-nav]` | `aria-current="page"` |
| `[data-open="id"]`, `[data-close]` | `<dialog>` open/close, focus trap, scroll lock, focus return |
| `[data-tabs]` | ARIA tabs |
| `[data-billing-scope]` | monthly/yearly pricing |
| `[data-toggle-pressed]` | chip toggle |
| `[data-dropzone]` | drag/drop file input |
| `form[data-clean-get]` | strips empty GET params |
| `.reveal` | reveal on scroll (IntersectionObserver, reduced-motion aware) |
| `[data-year]` | current year |
| `[data-leta-*]` | contact config (emails, phone, SMS, booking, social, chat triggers `data-leta-open-chat` / `data-leta-open-ai`) |
| `window.letaToast()`, `window.LetaDialog` | toasts, dialog API |
| service worker | registers `/sw.js` on https/localhost |

## 9. Accessibility checklist

- One `h1` per page; landmarks: header (partial), `main#main`, footer (partial).
- Every icon-only button has `aria-label`; decorative SVGs have `aria-hidden="true"`.
- Don't remove focus outlines; `:focus-visible` ring is global.
- Category/status colors always come with text.
- Use the `.field__error` + `aria-invalid` + `aria-describedby` trio for form errors.
- Motion: use the tokens — they collapse under `prefers-reduced-motion`.
