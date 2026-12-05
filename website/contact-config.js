/**
 * Leta contact settings — edit here after you create inboxes, Tawk, and Cal.com.
 * Setup walkthrough: CONTACT-SETUP.md
 */
window.LETA_CONTACT = {
  companyName: "Leta",
  generalEmail: "hello@leta.repair",
  supportEmail: "support@leta.repair",
  partnersEmail: "partners@leta.repair",
  techniciansEmail: "techs@leta.repair",
  /** E.164 without + — business line; used for tel: and sms: links */
  phone: "4702526681",
  phoneDisplay: "(470) 252-6681",
  /**
   * Operator inbox URL (internal — do not link on public pages).
   * Sign in with the account linked to the number above.
   */
  googleVoiceUrl: "https://voice.google.com/",
  /** Pre-filled SMS when someone taps “Text to join” (recruit / tech pages) */
  recruitSmsMessage:
    "Hey Leta — I want to join the Tech crew. My name:  My city + state:  I have a smartphone + car (yes/no):",
  /** General SMS from Contact page (optional starter) */
  contactSmsMessage: "Hi Leta — ",
  /**
   * Public booking page (pick date/time). Recommended: Cal.com free tier.
   * After signup, paste your link, e.g. https://cal.com/yourname/15min
   * Sign up: https://cal.com/signup
   */
  bookingUrl: "https://cal.com/mabele-liango-zjkn1b/30min",
  /** Alias for bookingUrl (legacy name) */
  calendlyUrl: "https://cal.com/mabele-liango-zjkn1b/30min",
  /**
   * Live chat: Tawk dashboard → Administration → Chat Widget → embed URL
   * embed.tawk.to/YOUR_PROPERTY_ID/default — paste YOUR_PROPERTY_ID below.
   */
  tawkPropertyId: "6a098152e57a6a1c342a511e",
  tawkWidgetId: "1joqi2asv",
  responseTime: "within 1–2 business days",
  formName: "contact",
  techOnboardingFormName: "tech-onboarding",
  /** Shown on the live-chat button (replaces Tawk’s default “We are here!”) */
  chatLabel: "Chat with Leta",
  /**
   * When true, also show Tawk’s round floating bubble. Leave false — use only the branded
   * “Chat with Leta” launcher and in-page live-chat links (Contact, homepage).
   */
  showTawkBubble: false,
  /** Chat panel header (fixes truncated “customer suppor” from Tawk dashboard) */
  chatHeaderTitle: "Leta support",
  chatHeaderSubtitle: "Onsite IT help · we reply quickly",
  /** Shown on referral tiles — update when program goes live */
  referralBonusDisplay: "$50",
  referralJobsRequired: "5",
  /**
   * Primary anchors for recruit copy (subset — full list on coverage.html).
   * Regions: coverage.html (HQ Lynchburg, VA). Georgia anchors: data/georgia-coverage.json
   */
  recruitMetros:
    "Lynchburg · Roanoke · Charlottesville · Danville · Richmond · Hampton Roads · Northern Virginia · DC · Maryland · Metro Atlanta",
  /** Statewide recruiting — shown on technicians.html */
  recruitRegions:
    "Headquartered in Lynchburg, Virginia. Managed dispatch covers Central and Southwest Virginia, Richmond and Hampton Roads, Northern Virginia, DC and Maryland, plus our Georgia bench. The job feed is nationwide.",
  coveragePagePath: "coverage.html",
  coverageAnchorCount: 18,
  /** Link in bio for TikTok / Instagram / YouTube — same on all recruit social profiles */
  recruitLinkInBio: "https://leta.repair/technicians.html#join",
  /**
   * Paste profile URLs after you create accounts (see recruit/social-profiles-setup.md).
   * Leave "" to hide that link on the site until live.
   */
  socialTikTok: "",
  socialInstagram: "",
  socialFacebook: "",
  socialYouTube: "",
  /** Suggested handles when registering (update URLs above once claimed) */
  socialHandleSuggested: "@letatechga",

  /**
   * Leta AI assistant (website widget → Cloud Function → OpenClaw gateway).
   * Deploy functions with LETA_AGENT_ENABLED=true, then set firebaseProjectId or aiChatApiUrl.
   * Setup: ../openclaw/README.md · ../openclaw/CHANNELS.md
   */
  aiChatEnabled: true,
  aiChatLabel: "Ask Leta",
  aiChatWelcome:
    "Hi — I'm Leta's AI assistant. Ask about jobs near you, the Launchpad, becoming a tech, partners, or how Leta works.",
  /** Firebase project ID — widget builds api URL automatically when aiChatApiUrl is empty */
  firebaseProjectId: "leta-e7d8d",
  /** Full URL override, e.g. https://us-east1-YOUR_PROJECT.cloudfunctions.net/api/agent/chat */
  aiChatApiUrl: "",

  /**
   * OpenClaw gateway (operator + messaging channels — WhatsApp, Telegram, Discord).
   * Not called directly from the browser; see openclaw/CHANNELS.md.
   */
  openclawEnabled: true,
  openclawGatewayUrl: "http://127.0.0.1:18789",
  openclawWhatsAppPlaceholder: "+14702526681",
  openclawOpsWebhookUrl: "",
};
