(function () {
  var cfg = window.LETA_CONTACT || {};
  var form = document.getElementById("leta-tech-onboarding-form");
  if (!form) return;

  var statusEl = document.getElementById("tech-form-status");
  var submitBtn = document.getElementById("onboard-submit");
  var nextBtn = document.getElementById("onboard-next");
  var backBtn = document.getElementById("onboard-back");
  var fineEl = document.getElementById("onboard-fine");
  var progressText = document.getElementById("onboard-progress-text");
  var progressList = document.getElementById("onboard-steps");
  var wizardNav = document.getElementById("onboard-wizard-nav");
  var fallbackEmail = cfg.techniciansEmail || cfg.generalEmail || "techs@leta.repair";

  var MIN_ESSAY = 60;
  var steps = Array.prototype.slice.call(form.querySelectorAll(".onboard-step"));
  var totalSteps = steps.length;
  var currentStep = 0;

  function setStatus(message, type) {
    if (!statusEl) return;
    statusEl.hidden = !message;
    statusEl.textContent = message;
    statusEl.className = "form-status form-status--" + (type || "info");
  }

  // Bring the status message on screen and announce it (it sits above the form, far from the submit button).
  function focusStatus() {
    if (!statusEl || statusEl.hidden) return;
    statusEl.setAttribute("tabindex", "-1");
    var doFocus = function () {
      try {
        statusEl.focus();
      } catch (e) {}
    };
    // During page load, wait until after the load event: Chrome clears focus when it scrolls to the
    // URL fragment (#…-form) we redirect to, which would undo an earlier focus().
    if (document.readyState === "complete") {
      doFocus();
    } else {
      window.addEventListener("load", function () {
        setTimeout(doFocus, 0);
      });
    }
  }

  function togglePriorGigDetail() {
    var prior = form.querySelector('[name="prior_gig_work"]');
    var wrap = document.getElementById("prior-gig-detail-wrap");
    if (!prior || !wrap) return;
    var show = prior.value === "Yes";
    wrap.hidden = !show;
    var detail = form.querySelector('[name="prior_gig_detail"]');
    if (detail) detail.required = show;
  }

  function toggleSkillsOther() {
    var otherCb = document.getElementById("skill-other-cb");
    var wrap = document.getElementById("skills-other-wrap");
    var input = form.querySelector('[name="skills_other"]');
    if (!otherCb || !wrap || !input) return;
    var show = otherCb.checked;
    wrap.hidden = !show;
    input.required = show;
    if (!show) {
      input.value = "";
      input.setCustomValidity("");
    }
  }

  // "Pick at least one" checkbox groups. Only validity is enforced here: the HTML deliberately has no
  // `required` on these boxes, because `required` on a checkbox means "this box must be ticked".
  var CHECKBOX_GROUPS = {
    availability: "Select when you are usually available.",
    skills: "Select at least one skill you are comfortable with.",
    certifications: "Select at least one certification option (including “None yet”).",
    work_preferences: "Select at least one type of work you want.",
  };
  var MUST_BE_YES = {
    vehicle_reliable: "Reliable vehicle",
    drivers_license_valid: "Valid driver’s license",
    smartphone: "Smartphone with mobile data",
  };
  var ESSAYS = ["profile_pitch", "why_leta", "enjoy_helping", "proud_job", "tough_customer"];

  function setGroupValidity(scope, name) {
    var boxes = scope.querySelectorAll('input[type="checkbox"][name="' + name + '"]');
    if (!boxes.length) return;
    var checked = Array.prototype.some.call(boxes, function (b) {
      return b.checked;
    });
    Array.prototype.forEach.call(boxes, function (b, i) {
      b.setCustomValidity(!checked && i === 0 ? CHECKBOX_GROUPS[name] : "");
    });
  }

  // US mobile numbers: 10 digits, or 11 starting with the country code 1. The `pattern` attribute only
  // limits the characters, so the digit count is checked here.
  function phoneDigitsOk(value) {
    var digits = String(value || "").replace(/\D/g, "");
    return digits.length === 10 || (digits.length === 11 && digits.charAt(0) === "1");
  }

  /**
   * Recompute every custom (JS-only) rule for a step before checking validity. Doing this first, every
   * time, means a message left over from an earlier attempt can never block an answer that is now fixed.
   */
  function applyCustomValidity(stepEl) {
    Object.keys(CHECKBOX_GROUPS).forEach(function (name) {
      setGroupValidity(stepEl, name);
    });

    var phone = stepEl.querySelector('[name="phone"]');
    if (phone) {
      phone.setCustomValidity(phone.value && !phoneDigitsOk(phone.value) ? "Enter a 10-digit US mobile number." : "");
    }

    Object.keys(MUST_BE_YES).forEach(function (name) {
      var el = stepEl.querySelector('[name="' + name + '"]');
      // An empty select is left to the native `required` message.
      if (el) el.setCustomValidity(el.value && el.value !== "Yes" ? MUST_BE_YES[name] + " must be Yes for Leta field work." : "");
    });

    if (stepEl.querySelector('[name="skills"]')) toggleSkillsOther();
    var otherInput = stepEl.querySelector('[name="skills_other"]');
    if (otherInput) {
      otherInput.setCustomValidity(otherInput.required && !(otherInput.value || "").trim() ? "Describe the other skills you selected." : "");
    }

    ESSAYS.forEach(function (name) {
      var el = stepEl.querySelector('[name="' + name + '"]');
      if (!el) return;
      var short = el.required && (el.value || "").trim().length < MIN_ESSAY;
      el.setCustomValidity(short ? "Please write at least " + MIN_ESSAY + " characters (a few real sentences)." : "");
    });
  }

  /**
   * Validate one step. Works whether or not the step is currently shown: controls inside the step are
   * checked even when the whole step is hidden, but conditional sub-fields that are collapsed (their own
   * hidden wrapper inside the step) are skipped. Reports the first problem when `report` isn't false.
   */
  function validateStep(stepEl, report) {
    applyCustomValidity(stepEl);
    var firstInvalid = null;
    var fields = stepEl.querySelectorAll("input, select, textarea");
    Array.prototype.forEach.call(fields, function (field) {
      if (firstInvalid || field.type === "hidden" || field.disabled) return;
      var hiddenAncestor = field.closest("[hidden]");
      if (hiddenAncestor && hiddenAncestor !== stepEl) return;
      if (!field.checkValidity()) firstInvalid = field;
    });
    if (firstInvalid && report !== false) firstInvalid.reportValidity();
    return !firstInvalid;
  }

  function updateProgressUi() {
    var title = steps[currentStep].getAttribute("data-step-title") || "";
    if (progressText) {
      progressText.textContent = "Step " + (currentStep + 1) + " of " + totalSteps + " · " + title.replace(/&amp;/g, "&");
    }
    if (progressList) {
      var items = progressList.querySelectorAll("li");
      Array.prototype.forEach.call(items, function (li, i) {
        li.classList.remove("is-active", "is-done");
        if (i < currentStep) li.classList.add("is-done");
        if (i === currentStep) li.classList.add("is-active");
      });
    }
    if (backBtn) backBtn.hidden = currentStep === 0;
    if (nextBtn) nextBtn.hidden = currentStep === totalSteps - 1;
    if (submitBtn) submitBtn.hidden = currentStep !== totalSteps - 1;
    if (fineEl) fineEl.hidden = currentStep !== totalSteps - 1;
  }

  /**
   * Show a step. On first page load (opts.initial) nothing is focused or scrolled, so visitors land on the
   * page heading and intro. When moving between steps, the top of the wizard card is brought into view and
   * focus moves to the step's first field without a second scroll jump.
   */
  function showStep(index, opts) {
    if (index < 0 || index >= totalSteps) return;
    var initial = Boolean(opts && opts.initial);
    currentStep = index;
    steps.forEach(function (step, i) {
      var active = i === currentStep;
      step.hidden = !active;
      step.classList.toggle("is-active", active);
    });
    updateProgressUi();
    setStatus("", "info");
    if (initial) return;
    var scrollTarget = document.getElementById("onboard-wizard-card") || progressText;
    if (scrollTarget && scrollTarget.scrollIntoView) {
      var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      scrollTarget.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }
    var first = steps[currentStep].querySelector("input:not([type=hidden]), select, textarea");
    if (first && typeof first.focus === "function") {
      try {
        first.focus({ preventScroll: true });
      } catch (e) {}
    }
  }

  function ensureHidden(name, value) {
    if (!value) return;
    var el = form.querySelector('[name="' + name + '"]');
    if (!el) {
      el = document.createElement("input");
      el.type = "hidden";
      el.name = name;
      form.appendChild(el);
    }
    el.value = value;
  }

  function prefillFromApp() {
    var params = new URLSearchParams(window.location.search);
    var email = (params.get("email") || "").trim();
    var uid = (params.get("uid") || "").trim();
    var name = (params.get("name") || "").trim();

    if (email) {
      var emailEl = form.querySelector('[name="email"]');
      if (emailEl) emailEl.value = email;
    }
    if (name) {
      var parts = name.split(/\s+/);
      var first = form.querySelector('[name="legal_first_name"]');
      var last = form.querySelector('[name="legal_last_name"]');
      if (first && parts[0]) first.value = parts[0];
      if (last && parts.length > 1) last.value = parts.slice(1).join(" ");
      var preferred = form.querySelector('[name="preferred_name"]');
      if (preferred) preferred.value = name;
    }
    ensureHidden("app_uid", uid);
    ensureHidden("app_source", params.get("source") || "web");
  }

  function prefillFromQuery() {
    prefillFromApp();
    if (new URLSearchParams(window.location.search).get("success") === "1") {
      setStatus(
        "Application received. We review every submission and reply " +
          (cfg.responseTime || "within a few business days") +
          ". Watch your inbox (and spam) for next steps.",
        "success"
      );
      form.reset();
      togglePriorGigDetail();
      toggleSkillsOther();
      if (wizardNav) wizardNav.hidden = true;
      if (fineEl) fineEl.hidden = true;
      if (progressText) progressText.hidden = true;
      if (progressList) progressList.hidden = true;
      steps.forEach(function (s) {
        s.hidden = true;
      });
      focusStatus();
    }
  }

  var priorSelect = form.querySelector('[name="prior_gig_work"]');
  if (priorSelect) {
    priorSelect.addEventListener("change", togglePriorGigDetail);
    togglePriorGigDetail();
  }

  var skillOtherCb = document.getElementById("skill-other-cb");
  if (skillOtherCb) {
    skillOtherCb.addEventListener("change", toggleSkillsOther);
    toggleSkillsOther();
  }

  if (nextBtn) {
    nextBtn.addEventListener("click", function () {
      if (!validateStep(steps[currentStep])) return;
      showStep(currentStep + 1);
    });
  }

  if (backBtn) {
    backBtn.addEventListener("click", function () {
      showStep(currentStep - 1);
    });
  }

  // Ticking any box in a "pick at least one" group clears that group's error straight away.
  form.addEventListener("change", function (e) {
    var t = e.target;
    if (t && t.type === "checkbox" && Object.prototype.hasOwnProperty.call(CHECKBOX_GROUPS, t.name)) {
      setGroupValidity(form, t.name);
    }
  });

  prefillFromQuery();
  if (!new URLSearchParams(window.location.search).get("success")) {
    showStep(0, { initial: true });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitBtn && submitBtn.disabled) return; // already submitting
    for (var i = 0; i < steps.length; i++) {
      if (!validateStep(steps[i], false)) {
        // Reveal the failing step first; a validation bubble can't be shown on a hidden control.
        showStep(i);
        validateStep(steps[i]);
        return;
      }
    }

    var originalLabel = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Submitting…";
    }
    if (nextBtn) nextBtn.disabled = true;
    setStatus("Submitting your application…", "info");

    var params = new URLSearchParams(window.location.search);
    ensureHidden("app_uid", (params.get("uid") || "").trim());
    ensureHidden("app_source", params.get("source") || "web");

    var formData = new FormData(form);
    var bodyObj = {};
    formData.forEach(function (value, key) {
      if (bodyObj[key]) {
        if (!Array.isArray(bodyObj[key])) bodyObj[key] = [bodyObj[key]];
        bodyObj[key].push(value);
      } else {
        bodyObj[key] = value;
      }
    });

    var apiUrl = cfg.aiChatApiUrl 
      ? cfg.aiChatApiUrl.replace('/agent/chat', '/tech/onboard')
      : "https://us-east1-" + (cfg.firebaseProjectId || "leta-e7d8d") + ".cloudfunctions.net/api/tech/onboard";

    fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Network error");
        // The fragment lands the reloaded page on the form section, where the confirmation is shown.
        window.location.href = "tech-onboarding.html?success=1#tech-onboarding-form";
      })
      .catch(function () {
        setStatus(
          "Something went wrong. Email your answers to " + fallbackEmail + " and we’ll pick it up manually.",
          "error"
        );
        focusStatus();
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalLabel;
        }
        if (nextBtn) nextBtn.disabled = false;
      });
  });
})();
