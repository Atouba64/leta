/**
 * Leta site runtime — /assets/js/site.js (classic script, loaded with `defer` by the footer partial).
 * Zero dependencies. Behaviours are opt-in via data attributes (see /STYLEGUIDE.md):
 *
 *   Theme ............ [data-theme-toggle] cycles system → light → dark; localStorage["leta-theme"]
 *   Current nav ...... <body data-page="x"> marks [data-nav="x"] with aria-current="page"
 *   Dialogs .......... [data-open="dialogId"] opens a <dialog> (drawer / modal / sheet); [data-close] closes
 *   Tabs ............. [data-tabs] with role=tablist/tab/tabpanel (arrow keys, Home/End)
 *   Pricing .......... [data-billing-scope] + .billing-toggle radios; CTAs with data-plan-monthly / data-plan-yearly
 *   Chips ............ [data-toggle-pressed] toggles aria-pressed
 *   Drop zone ........ [data-dropzone] drag state + file names in [data-dropzone-files]
 *   Toasts ........... window.letaToast("Saved", { tone: "success" | "danger" | "warning" | "info", timeout: 5000 })
 *   Contact config ... every data-leta-* hook from contact-config.js (same behaviour as the legacy /site.js)
 *   Misc ............. header shadow on scroll, .reveal on scroll, [data-year], [data-clean-get] forms,
 *                      /sw.js registration (https or localhost only)
 */
(function () {
  "use strict";

  var doc = document;
  var root = doc.documentElement;
  var THEME_KEY = "leta-theme";
  var reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  function all(selector, ctx) {
    return Array.prototype.slice.call((ctx || doc).querySelectorAll(selector));
  }

  function onReady(fn) {
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  /* ---------------------------------------------------------------- Theme */

  var MODES = ["system", "light", "dark"];
  var MODE_LABEL = { system: "System", light: "Light", dark: "Dark" };
  var THEME_COLOR = { light: "#ffffff", dark: "#0b1020" };

  function readMode() {
    try {
      var stored = localStorage.getItem(THEME_KEY);
      return stored === "light" || stored === "dark" ? stored : "system";
    } catch (e) {
      return "system";
    }
  }

  function syncThemeUi(mode) {
    var next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    all("[data-theme-toggle]").forEach(function (btn) {
      btn.setAttribute("aria-label", "Color theme: " + MODE_LABEL[mode] + ". Switch to " + MODE_LABEL[next].toLowerCase());
      btn.setAttribute("data-theme-mode", mode);
      all("[data-theme-label]", btn).forEach(function (label) {
        label.textContent = "Theme: " + MODE_LABEL[mode];
      });
    });
    all('meta[name="theme-color"]').forEach(function (meta) {
      if (!meta.hasAttribute("data-default")) meta.setAttribute("data-default", meta.getAttribute("content") || "");
      meta.setAttribute("content", mode === "system" ? meta.getAttribute("data-default") : THEME_COLOR[mode]);
    });
  }

  function setMode(mode) {
    if (mode === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", mode);
    try {
      if (mode === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, mode);
    } catch (e) {
      /* private mode: theme still applies for this page view */
    }
    syncThemeUi(mode);
  }

  function initTheme() {
    syncThemeUi(readMode());
    doc.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-theme-toggle]");
      if (!btn) return;
      var current = readMode();
      setMode(MODES[(MODES.indexOf(current) + 1) % MODES.length]);
    });
    // Keep tabs in sync if the theme changes in another tab.
    window.addEventListener("storage", function (event) {
      if (event.key !== THEME_KEY) return;
      var mode = readMode();
      if (mode === "system") root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", mode);
      syncThemeUi(mode);
    });
  }

  /* ---------------------------------------------------------- Current nav */

  function markCurrentNav() {
    var page = doc.body && doc.body.getAttribute("data-page");
    if (!page) return;
    all("[data-nav]").forEach(function (link) {
      if (link.getAttribute("data-nav") === page) link.setAttribute("aria-current", "page");
      else if (link.getAttribute("aria-current") === "page") link.removeAttribute("aria-current");
    });
  }

  /* -------------------------------------------- Dialogs: drawer/modal/sheet */

  var FOCUSABLE =
    'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';
  var triggers = new WeakMap();

  function focusables(container) {
    return all(FOCUSABLE, container).filter(function (el) {
      return el.offsetParent !== null || el === doc.activeElement;
    });
  }

  function anyDialogOpen() {
    return all("dialog[open]").some(function (d) {
      try {
        return d.matches(":modal");
      } catch (e) {
        return true;
      }
    });
  }

  function setExpanded(dialog, expanded) {
    if (!dialog.id) return;
    all('[aria-controls="' + dialog.id + '"]').forEach(function (btn) {
      btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    });
  }

  function openDialog(dialog, trigger) {
    if (!dialog || dialog.open) return;
    triggers.set(dialog, trigger || doc.activeElement);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    root.classList.add("has-dialog-open");
    setExpanded(dialog, true);
  }

  function closeDialog(dialog) {
    if (!dialog || !dialog.open) return;
    if (typeof dialog.close === "function") dialog.close();
    else {
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    }
  }

  function wireDialog(dialog) {
    if (dialog.__letaWired) return;
    dialog.__letaWired = true;

    dialog.addEventListener("close", function () {
      setExpanded(dialog, false);
      if (!anyDialogOpen()) root.classList.remove("has-dialog-open");
      var trigger = triggers.get(dialog);
      if (trigger && typeof trigger.focus === "function" && doc.contains(trigger)) {
        window.requestAnimationFrame(function () {
          trigger.focus();
        });
      }
    });

    // Click on the backdrop (outside the dialog box) closes it.
    dialog.addEventListener("click", function (event) {
      if (event.target !== dialog) return;
      var rect = dialog.getBoundingClientRect();
      var inside =
        event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!inside || dialog.classList.contains("drawer")) closeDialog(dialog);
    });

    // Explicit focus loop (showModal already makes the page inert; this keeps Tab inside the dialog).
    dialog.addEventListener("keydown", function (event) {
      if (event.key !== "Tab") return;
      var items = focusables(dialog);
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    // Navigating from the drawer closes it (also covers same-page #anchors).
    if (dialog.classList.contains("drawer")) {
      dialog.addEventListener("click", function (event) {
        if (event.target.closest("a[href]")) closeDialog(dialog);
      });
    }
  }

  function initDialogs() {
    all("dialog").forEach(wireDialog);

    doc.addEventListener("click", function (event) {
      var opener = event.target.closest("[data-open]");
      if (opener) {
        var target = doc.getElementById(opener.getAttribute("data-open"));
        if (target && target.tagName === "DIALOG") {
          event.preventDefault();
          wireDialog(target);
          openDialog(target, opener);
        }
        return;
      }
      var closer = event.target.closest("[data-close]");
      if (closer) {
        var dialog = closer.closest("dialog");
        if (dialog) {
          event.preventDefault();
          closeDialog(dialog);
        }
      }
    });

    // Close the site drawer if the viewport grows past the desktop-nav breakpoint.
    var drawer = doc.getElementById("site-drawer");
    if (drawer && window.matchMedia) {
      var desktop = window.matchMedia("(min-width: 1180px)");
      var onChange = function () {
        if (desktop.matches) closeDialog(drawer);
      };
      if (desktop.addEventListener) desktop.addEventListener("change", onChange);
      else if (desktop.addListener) desktop.addListener(onChange);
    }

    // Restore from bfcache with a stale open drawer.
    window.addEventListener("pageshow", function (event) {
      if (event.persisted) all("dialog.drawer[open]").forEach(closeDialog);
    });

    window.LetaDialog = { open: openDialog, close: closeDialog };
  }

  /* ------------------------------------------------------- Header & reveal */

  function initHeaderShadow() {
    var header = doc.querySelector("[data-site-header]");
    if (!header) return;
    var ticking = false;
    function update() {
      header.classList.toggle("is-scrolled", (window.scrollY || window.pageYOffset) > 4);
      ticking = false;
    }
    window.addEventListener(
      "scroll",
      function () {
        if (!ticking) {
          ticking = true;
          window.requestAnimationFrame(update);
        }
      },
      { passive: true }
    );
    update();
  }

  function initReveal() {
    var items = all(".reveal");
    if (!items.length || reduceMotion.matches || !("IntersectionObserver" in window)) {
      items.forEach(function (el) {
        el.classList.add("is-visible");
      });
      return;
    }
    // Anything already on screen is shown immediately (no flash, no shift).
    var viewH = window.innerHeight || root.clientHeight;
    var pending = items.filter(function (el) {
      if (el.getBoundingClientRect().top < viewH * 0.92) {
        el.classList.add("is-visible");
        return false;
      }
      return true;
    });
    if (!pending.length) return;
    root.classList.add("reveal-ready");
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            io.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 }
    );
    pending.forEach(function (el) {
      io.observe(el);
    });
  }

  /* ------------------------------------------------------------ Components */

  function initTabs() {
    all("[data-tabs]").forEach(function (tabsRoot) {
      var tabs = all('[role="tab"]', tabsRoot).filter(function (tab) {
        return tab.closest("[data-tabs]") === tabsRoot;
      });
      if (!tabs.length) return;

      function select(tab, focus) {
        tabs.forEach(function (t) {
          var selected = t === tab;
          t.setAttribute("aria-selected", selected ? "true" : "false");
          t.tabIndex = selected ? 0 : -1;
          var panel = doc.getElementById(t.getAttribute("aria-controls"));
          if (panel) panel.hidden = !selected;
        });
        if (focus) tab.focus();
        tabsRoot.dispatchEvent(new CustomEvent("leta:tabchange", { detail: { tab: tab } }));
      }

      tabs.forEach(function (tab) {
        tab.addEventListener("click", function () {
          select(tab, false);
        });
        tab.addEventListener("keydown", function (event) {
          var index = tabs.indexOf(tab);
          var next = null;
          if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
          else if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
          else if (event.key === "Home") next = tabs[0];
          else if (event.key === "End") next = tabs[tabs.length - 1];
          if (next) {
            event.preventDefault();
            select(next, true);
          }
        });
      });

      var initial =
        tabs.filter(function (t) {
          return t.getAttribute("aria-selected") === "true";
        })[0] || tabs[0];
      select(initial, false);
    });
  }

  function initBilling() {
    all("[data-billing-scope]").forEach(function (scope) {
      function apply(period) {
        scope.setAttribute("data-billing", period);
        all("[data-plan-monthly][data-plan-yearly]", scope).forEach(function (cta) {
          var plan = cta.getAttribute(period === "yearly" ? "data-plan-yearly" : "data-plan-monthly");
          cta.setAttribute("data-checkout-plan", plan);
          var href = cta.getAttribute("href");
          if (href && href.indexOf("/auth/signup.html") === 0) {
            cta.setAttribute("href", "/auth/signup.html?plan=" + encodeURIComponent(plan));
          }
        });
      }
      var inputs = all(".billing-toggle input[type='radio']", scope);
      inputs.forEach(function (input) {
        input.addEventListener("change", function () {
          if (input.checked) apply(input.value);
        });
      });
      var checked = inputs.filter(function (i) {
        return i.checked;
      })[0];
      apply(checked ? checked.value : scope.getAttribute("data-billing") || "monthly");
    });
  }

  function initPressedToggles() {
    doc.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-toggle-pressed]");
      if (!btn) return;
      btn.setAttribute("aria-pressed", btn.getAttribute("aria-pressed") === "true" ? "false" : "true");
    });
  }

  function initDropzones() {
    all("[data-dropzone]").forEach(function (zone) {
      var input = zone.querySelector('input[type="file"]');
      var out = zone.querySelector("[data-dropzone-files]");
      function show(files) {
        if (!out) return;
        out.textContent = files && files.length
          ? Array.prototype.map.call(files, function (f) {
              return f.name;
            }).join(", ")
          : "";
      }
      ["dragenter", "dragover"].forEach(function (type) {
        zone.addEventListener(type, function (event) {
          event.preventDefault();
          zone.classList.add("is-dragover");
        });
      });
      ["dragleave", "dragend", "drop"].forEach(function (type) {
        zone.addEventListener(type, function () {
          zone.classList.remove("is-dragover");
        });
      });
      zone.addEventListener("drop", function (event) {
        event.preventDefault();
        if (!input || !event.dataTransfer || !event.dataTransfer.files.length) return;
        try {
          input.files = event.dataTransfer.files;
        } catch (e) {
          /* older engines: files stay on the event only */
        }
        show(event.dataTransfer.files);
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      if (input) {
        input.addEventListener("change", function () {
          show(input.files);
        });
      }
    });
  }

  function initTooltips() {
    // WCAG 1.4.13: Esc dismisses a visible tooltip without moving focus.
    doc.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      all(".tooltip").forEach(function (tip) {
        if (tip.matches(":hover, :focus-within")) tip.classList.add("is-dismissed");
      });
    });
    ["mouseleave", "focusout"].forEach(function (type) {
      doc.addEventListener(
        type,
        function (event) {
          var tip = event.target && event.target.closest && event.target.closest(".tooltip");
          if (tip) tip.classList.remove("is-dismissed");
        },
        true
      );
    });
  }

  function initCleanGetForms() {
    // Drop empty fields from GET forms so URLs stay clean: /jobs.html?q=cabling
    doc.addEventListener("submit", function (event) {
      var form = event.target;
      if (!form.matches || !form.matches("form[data-clean-get]")) return;
      all("input[name], select[name]", form).forEach(function (field) {
        if (!String(field.value || "").trim()) field.disabled = true;
      });
      window.setTimeout(function () {
        all("input[name], select[name]", form).forEach(function (field) {
          field.disabled = false;
        });
      }, 0);
    });
  }

  function toast(message, options) {
    var opts = options || {};
    var region = doc.querySelector("[data-toast-region]");
    if (!region) {
      region = doc.createElement("div");
      region.className = "toast-region";
      region.setAttribute("data-toast-region", "");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-relevant", "additions");
      doc.body.appendChild(region);
    }
    var tone = opts.tone || "info";
    var el = doc.createElement("div");
    el.className = "toast toast--" + tone;
    el.setAttribute("role", tone === "danger" ? "alert" : "status");
    var body = doc.createElement("div");
    body.className = "toast__body";
    body.textContent = String(message);
    var close = doc.createElement("button");
    close.type = "button";
    close.className = "toast__close";
    close.setAttribute("aria-label", "Dismiss notification");
    close.innerHTML = '<svg class="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    el.appendChild(body);
    el.appendChild(close);
    region.appendChild(el);

    var timer = null;
    function dismiss() {
      if (timer) window.clearTimeout(timer);
      el.classList.add("is-leaving");
      window.setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, reduceMotion.matches ? 0 : 220);
    }
    close.addEventListener("click", dismiss);
    var timeout = opts.timeout === 0 ? 0 : opts.timeout || 5000;
    if (timeout) {
      timer = window.setTimeout(dismiss, timeout);
      el.addEventListener("mouseenter", function () {
        window.clearTimeout(timer);
      });
      el.addEventListener("mouseleave", function () {
        timer = window.setTimeout(dismiss, 2000);
      });
    }
    return { dismiss: dismiss, element: el };
  }
  window.letaToast = toast;

  /* -------------------------------------------- Contact config (data-leta-*) */
  // Ported 1:1 from the legacy /site.js so every page shares the same hooks.

  function applyContactConfig() {
    var cfg = window.LETA_CONTACT || {};

    function eachSet(selector, fn) {
      all(selector).forEach(fn);
    }

    eachSet("[data-leta-email-general]", function (node) {
      if (cfg.generalEmail) node.textContent = cfg.generalEmail;
    });
    eachSet("[data-leta-email-partners]", function (node) {
      if (cfg.partnersEmail) node.textContent = cfg.partnersEmail;
    });
    eachSet("[data-leta-email-support]", function (node) {
      if (cfg.supportEmail) node.textContent = cfg.supportEmail;
    });
    eachSet("[data-leta-email-techs]", function (node) {
      if (cfg.techniciansEmail) node.textContent = cfg.techniciansEmail;
    });
    eachSet("[data-leta-mailto-general]", function (node) {
      if (cfg.generalEmail) node.setAttribute("href", "mailto:" + cfg.generalEmail);
    });
    eachSet("[data-leta-mailto-partners]", function (node) {
      if (cfg.partnersEmail) node.setAttribute("href", "mailto:" + cfg.partnersEmail);
    });
    eachSet("[data-leta-mailto-support]", function (node) {
      if (cfg.supportEmail) node.setAttribute("href", "mailto:" + cfg.supportEmail);
    });
    eachSet("[data-leta-mailto-techs]", function (node) {
      if (cfg.techniciansEmail) node.setAttribute("href", "mailto:" + cfg.techniciansEmail);
    });
    eachSet("[data-leta-response-time]", function (node) {
      if (cfg.responseTime) node.textContent = cfg.responseTime;
    });

    var bookingUrl = String(cfg.bookingUrl || cfg.calendlyUrl || "").trim();
    eachSet("[data-leta-booking], [data-leta-calendly]", function (node) {
      if (bookingUrl) {
        node.hidden = false;
        node.href = bookingUrl;
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      } else {
        node.hidden = true;
        node.removeAttribute("href");
      }
    });

    var phone = String(cfg.phone || "").replace(/\D/g, "");
    var phoneDisplay = cfg.phoneDisplay || cfg.phone || "";
    if (phone) {
      eachSet("[data-leta-tel]", function (node) {
        node.setAttribute("href", "tel:+1" + phone);
      });
      eachSet("[data-leta-phone-display]", function (node) {
        node.textContent = phoneDisplay;
      });
    }

    var recruitSmsBody = String(cfg.recruitSmsMessage || "").trim();
    var contactSmsBody = String(cfg.contactSmsMessage || "").trim();
    var googleVoiceUrl = String(cfg.googleVoiceUrl || "https://voice.google.com/").trim();

    function smsHref(body) {
      var href = "sms:+1" + phone;
      if (body) href += "?body=" + encodeURIComponent(body);
      return href;
    }
    function wireSms(selector, body) {
      eachSet(selector, function (node) {
        if (!phone) {
          node.hidden = true;
          return;
        }
        node.href = smsHref(body);
        node.hidden = false;
      });
    }
    wireSms("[data-leta-recruit-sms]", recruitSmsBody);
    wireSms("[data-leta-whatsapp]", recruitSmsBody);
    wireSms("[data-leta-contact-sms]", contactSmsBody);

    eachSet("[data-leta-recruit-call], [data-leta-voice-call]", function (node) {
      if (!phone) {
        node.hidden = true;
        return;
      }
      node.href = "tel:+1" + phone;
      node.hidden = false;
    });

    eachSet("[data-leta-google-voice]", function (node) {
      if (!googleVoiceUrl) {
        node.hidden = true;
        return;
      }
      node.href = googleVoiceUrl;
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
      node.hidden = false;
    });

    eachSet("[data-leta-copy-recruit-sms]", function (btn) {
      if (!recruitSmsBody) {
        btn.hidden = true;
        return;
      }
      if (btn.__letaCopyWired) return;
      btn.__letaCopyWired = true;
      btn.addEventListener("click", function () {
        var done = function () {
          btn.textContent = btn.getAttribute("data-leta-copy-label") || "Copied intro text";
          window.setTimeout(function () {
            btn.textContent = btn.getAttribute("data-leta-copy-default") || "Copy text to send";
          }, 2000);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(recruitSmsBody).then(done).catch(function () {
            window.prompt("Copy this message and paste into your texting app:", recruitSmsBody);
          });
        } else {
          window.prompt("Copy this message:", recruitSmsBody);
        }
      });
    });

    eachSet("[data-leta-referral-bonus]", function (node) {
      if (cfg.referralBonusDisplay) node.textContent = cfg.referralBonusDisplay;
    });
    eachSet("[data-leta-referral-jobs]", function (node) {
      if (cfg.referralJobsRequired) node.textContent = cfg.referralJobsRequired;
    });
    eachSet("[data-leta-recruit-metros]", function (node) {
      if (cfg.recruitMetros) node.textContent = cfg.recruitMetros;
    });
    eachSet("[data-leta-recruit-regions]", function (node) {
      if (cfg.recruitRegions) node.textContent = cfg.recruitRegions;
    });

    var linkInBio = String(cfg.recruitLinkInBio || "").trim();
    eachSet("[data-leta-link-in-bio]", function (node) {
      if (linkInBio) {
        node.href = linkInBio;
        node.textContent = linkInBio.replace(/^https?:\/\//, "");
      }
    });

    var socialMap = [
      { key: "socialTikTok", attr: "data-leta-social-tiktok", label: "TikTok" },
      { key: "socialInstagram", attr: "data-leta-social-instagram", label: "Instagram" },
      { key: "socialFacebook", attr: "data-leta-social-facebook", label: "Facebook" },
      { key: "socialYouTube", attr: "data-leta-social-youtube", label: "YouTube" },
    ];
    socialMap.forEach(function (item) {
      var url = String(cfg[item.key] || "").trim();
      eachSet("[" + item.attr + "]", function (node) {
        if (!url) {
          node.hidden = true;
          return;
        }
        node.hidden = false;
        node.href = url;
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
        if (!node.textContent.trim()) node.textContent = item.label;
      });
    });
    eachSet("[data-leta-social-follow]", function (wrap) {
      wrap.hidden = !socialMap.some(function (item) {
        return String(cfg[item.key] || "").trim();
      });
    });

    // Chat labels + triggers (widgets: /leta-ai-chat.js, /leta-chat-hub.js, optional /leta-live-chat.js)
    eachSet("[data-leta-ai-label]", function (node) {
      if (cfg.aiChatLabel) node.textContent = cfg.aiChatLabel;
    });
    eachSet("[data-leta-chat-label]", function (node) {
      if (cfg.chatLabel) node.textContent = cfg.chatLabel;
    });
  }

  function initChatTriggers() {
    doc.addEventListener("click", function (event) {
      var ai = event.target.closest("[data-leta-open-ai]");
      if (ai) {
        event.preventDefault();
        if (typeof window.LetaOpenAiChat === "function") window.LetaOpenAiChat();
        else window.location.href = "/contact.html";
        return;
      }
      var live = event.target.closest("[data-leta-open-chat]");
      if (!live || live.getAttribute("data-leta-chat-bound") === "1") return; // legacy live-chat script owns it
      event.preventDefault();
      if (typeof window.LetaOpenLiveChat === "function") window.LetaOpenLiveChat();
      else if (typeof window.LetaOpenHumanChat === "function") window.LetaOpenHumanChat();
      else window.location.href = "/contact.html#contact-form";
    });
  }

  function initContactIntent() {
    // contact-form.js maps partner/customer/technician/general; this adds the newer intents.
    var form = doc.getElementById("leta-contact-form");
    if (!form) return;
    var intent = new URLSearchParams(window.location.search).get("intent");
    var map = {
      partner: "Partner / fulfillment",
      customer: "Customer",
      client: "Customer",
      tech: "Field technician",
      technician: "Field technician",
      government: "Government / public sector",
      press: "Press / media",
      general: "General inquiry",
    };
    var select = form.querySelector('[name="inquiry_type"]');
    if (intent && select && map[intent] && !select.value) select.value = map[intent];
    all("[data-intent-link]").forEach(function (link) {
      if (link.getAttribute("data-intent-link") === intent) link.setAttribute("aria-current", "true");
    });
  }

  function initYear() {
    var year = String(new Date().getFullYear());
    all("[data-year]").forEach(function (node) {
      node.textContent = year;
    });
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    var host = window.location.hostname;
    var secure = window.location.protocol === "https:" || host === "localhost" || host === "127.0.0.1";
    if (!secure) return;
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/sw.js").catch(function () {
        /* offline support is a progressive enhancement */
      });
    });
  }

  /* ------------------------------------------------------------------ Boot */

  initTheme();
  onReady(function () {
    markCurrentNav();
    initDialogs();
    initHeaderShadow();
    initReveal();
    initTabs();
    initBilling();
    initPressedToggles();
    initDropzones();
    initTooltips();
    initCleanGetForms();
    applyContactConfig();
    initChatTriggers();
    initContactIntent();
    initYear();
  });
  registerServiceWorker();
})();
