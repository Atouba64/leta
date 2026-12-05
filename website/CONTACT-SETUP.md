# Contact, chat, email, phone & booking

Everything visitors use on [leta.repair](https://leta.repair) is configured in [`contact-config.js`](./contact-config.js). This doc explains how **you** finish setup (we cannot create mailboxes or passwords for you).

---

## 1. Live chat (Tawk)

The site uses **[Tawk.to](https://www.tawk.to)** for chat ([`leta-live-chat.js`](./leta-live-chat.js)). Visitors get:

- The branded **“Chat with Leta”** pill (`btn btn-primary`, bottom-right) — only launcher by default
- **Live chat** tiles/buttons on Contact and the homepage (`data-leta-open-chat`)

Tawk’s round floating bubble is hidden. Set `showTawkBubble: true` in [`contact-config.js`](./contact-config.js) only if you want both.

1. Reply in the [Tawk dashboard](https://dashboard.tawk.to) or mobile app.
2. **Chat panel colors**: Set in Tawk **Appearance** using the hex table in [`TAWK-APPEARANCE.md`](./TAWK-APPEARANCE.md) (required for full blue/white inside the chat). The site also injects matching CSS via `leta-tawk-theme.js` when Tawk allows it.
3. Config: `tawkPropertyId`, `tawkWidgetId`, `chatLabel` in [`contact-config.js`](./contact-config.js).
4. Optional: enable **Hide widget on load** in Tawk → Widget Behavior so only our button shows.

### Forms

1. **`contact`** — general inquiries ([`contact.html`](./contact.html)). Submitted to **Netlify Forms** ([`contact-form.js`](./contact-form.js) posts to `/`). Turn on [Netlify → leta-tech → Forms](https://app.netlify.com/projects/leta-tech/forms) → **Form notifications → Email**.
2. **`tech-onboarding`** — technician applications ([`tech-onboarding.html`](./tech-onboarding.html)). [`tech-onboarding-form.js`](./tech-onboarding-form.js) validates every step in the browser (the form is `novalidate`; phone needs 10 digits, or 11 starting with 1) and posts to the Cloud Function **`POST /api/tech/onboard`**, not to Netlify. Applications are stored in Firestore `technician_applications` (plus `mailing_list`) and reviewed in the staff console → **Technician vetting** (`techs.vet`). No email is sent, so a Netlify notification for this form won't fire for normal submissions — check the console (or add an email step to the function) instead.  
   Operator notes + third-party options: [`TECH-ONBOARDING-OPTIONS.md`](./TECH-ONBOARDING-OPTIONS.md)  
   Recruit playbook (Google Voice, TikTok, referrals): [`recruit/RECRUIT-PLAYBOOK.md`](./recruit/RECRUIT-PLAYBOOK.md)

On success both pages reload with `?success=1` and a fragment (`#contact-form` / `#tech-onboarding-form`) that lands on the form, and focus moves to the confirmation message.

---

## 2. `@leta.repair` email addresses (you create them)

**We do not generate passwords** — only you (or your registrar) can create accounts. Use these addresses consistently:

| Address | Purpose |
|---------|---------|
| `hello@leta.repair` | General inbox |
| `support@leta.repair` | Customer support · tickets & visits |
| `partners@leta.repair` | MSP / partner threads |
| `techs@leta.repair` | Technician onboarding |

### Option A — Free forwarding (fastest): Cloudflare Email Routing

Best if DNS for `leta.repair` is on Cloudflare.

1. [Cloudflare Dashboard](https://dash.cloudflare.com) → your domain → **Email** → **Email Routing**
2. Enable routing; add destination (your personal Gmail).
3. Create routes: `hello`, `support`, `partners`, `techs` → forward to that Gmail.
4. **Send mail as** in Gmail (optional): Settings → Accounts → “Send mail as” using Cloudflare’s SMTP docs.

You read and reply from Gmail; the public address stays `@leta.repair`.

### Option B — Real mailboxes: Zoho Mail (free tier)

1. [https://www.zoho.com/mail/zohomail-pricing.html](https://www.zoho.com/mail/zohomail-pricing.html) — free for up to 5 users on one domain.
2. Verify domain with DNS (MX records Zoho provides).
3. Create users `hello`, `support`, `partners`, `techs` — **you choose passwords** (use a password manager).
4. Use [Zoho webmail](https://mail.zoho.com) or any mail app (IMAP).

### Option C — Google Workspace

Paid (~$7/user/mo) but familiar Gmail UI for teams.

---

## 3. Phone

Configured in `contact-config.js`:

- `phone: "4702526681"`
- `phoneDisplay: "(470) 252-6681"`

Site links use `tel:+14702526681`. Update config if the number changes.

### Google Voice (text, call, voicemail in the browser)

The public line is a **Google Voice** number. Applicants tap **Text to join** (`sms:` with starter message) or **Call** (`tel:`). Your team runs the inbox at [voice.google.com](https://voice.google.com/) — WebRTC audio, no extra app.

| Config key | Purpose |
|------------|---------|
| `phone` | Same GV number for `tel:` / `sms:` |
| `recruitSmsMessage` | Pre-filled crew intro on recruit pages |
| `contactSmsMessage` | Shorter starter on Contact page |
| `googleVoiceUrl` | Team link (default `https://voice.google.com/`) |

Hub page: [`contact.html`](./contact.html) (the old `voice.html` now redirects there). Operator docs: [`recruit/google-voice-flow.md`](./recruit/google-voice-flow.md).

---

## 4. Booking calls (free: Cal.com recommended)

**Cal.com** free plan: unlimited event types, calendar sync, public booking page.  
**Calendly** free plan: 1 event type — fine for a single “15 min intro.”

### Set up Cal.com (recommended)

1. Sign up: [https://cal.com/signup](https://cal.com/signup)
2. Connect Google/Outlook calendar.
3. Create event type (e.g. **15 min intro**).
4. Copy your public link (e.g. `https://cal.com/yourname/intro`).
5. In `contact-config.js` set:

```js
bookingUrl: "https://cal.com/yourname/intro",
```

6. Redeploy. **Book a call** appears on Contact and in the assistant.

### Calendly alternative

1. [https://calendly.com/signup](https://calendly.com/signup)
2. Paste your event link into `bookingUrl` (or legacy `calendlyUrl`).

---

## 5. Quick checklist

- [ ] Netlify form email notification on (`contact`)
- [ ] Someone checks staff console → Technician vetting for new tech applications
- [ ] Cloudflare or Zoho: `hello@`, `partners@`, `techs@` working
- [ ] Tawk `tawkPropertyId` set (optional but best for live chat)
- [ ] Cal.com `bookingUrl` set
- [ ] Test: contact form, bot handoff, book link, `tel:` on mobile
