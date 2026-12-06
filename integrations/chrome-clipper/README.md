# Leta Work-Order Clipper (Chrome MV3 Extension)

A lightweight, strictly **user-initiated** Chrome Extension for Leta's 3-person ops team.

## Compliance & Privacy Guarantees

- **Zero background scraping / zero auto-login / zero stored partner credentials.**
- Reads text **only** from the currently focused tab at the exact moment you click the extension icon (`activeTab` + `scripting`).
- **Auto-redacts** customer/site POC phones and emails by default before creating a draft URL so sensitive partner PII never leaks publicly until a tech is hired.
- Uses the exact same `@leta/core` `parseTicketText`, `inferSkills`, and `parseLocation` library as `leta.repair` and the mobile apps (no duplicated parser logic).

## Install Unpacked in Chrome

1. Run `node integrations/chrome-clipper/sync-core.mjs` from the repo root (whenever `packages/core` changes).
2. Open Chrome and visit `chrome://extensions`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select `integrations/chrome-clipper/`.
5. Pin **Leta Work-Order Clipper** in your Chrome toolbar.

## Workflow (Email / Partner Portal -> Leta Tech Payout)

1. Open an email dispatch (Gmail/Outlook) or a partner work-order portal tab you are authorized to subcontract / dispatch as a Service Company.
2. Highlight the scope text (or click directly on the tab) -> click the **Leta Clipper** icon.
3. Enter **Client pays ($)** and verify **Leta margin (%)** (default 25% — preserves Leta's 20–30% dispatch spread).
4. Review location, skills, and confirm PII redaction is checked.
5. Click **Send to Leta Staff Console** -> Chrome opens `https://leta.repair/staff/#publish/...` prefilled so a staff member clicks **Publish to board** (or click **Copy Tech SMS Pitch** to text/call an approved tech immediately).
