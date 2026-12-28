import { TRANSLATIONS } from "/i18n.js";

const SCREENS = {
  home: document.getElementById("screen-home"),
  auth: document.getElementById("screen-auth"),
  "user-dashboard": document.getElementById("screen-user-dashboard"),
  profile: document.getElementById("screen-profile"),
  eligible: document.getElementById("screen-eligible"),
  apply: document.getElementById("screen-apply"),
  applications: document.getElementById("screen-applications"),
  notifications: document.getElementById("screen-notifications"),
  "admin-dashboard": document.getElementById("screen-admin-dashboard"),
  enter: document.getElementById("screen-enter"),
  confirm: document.getElementById("screen-confirm"),
  results: document.getElementById("screen-results"),
  next: document.getElementById("screen-next"),
  upload: document.getElementById("screen-upload"),
  review: document.getElementById("screen-review"),
  approve: document.getElementById("screen-approve"),
  schemes: document.getElementById("screen-schemes"),
  "scheme-applicants": document.getElementById("screen-scheme-applicants"),
  "admin-review-app": document.getElementById("screen-admin-review-app"),
};

const WORKER_STEPS = [
  { key: "home", label: "Home" },
  { key: "enter", label: "Enter details" },
  { key: "confirm", label: "Confirm details" },
  { key: "results", label: "Results" },
  { key: "next", label: "Next steps" },
];

const MANAGER_STEPS = [
  { key: "home", label: "Home" },
  { key: "upload", label: "Upload PDF" },
  { key: "review", label: "Review rules" },
  { key: "approve", label: "Approve" },
  { key: "schemes", label: "Schemes list" },
];

const state = {
  screen: "home",
  flow: "worker",
  fields: [],
  schemes: [],
  hasSampleSchemes: false,
  citizenName: "",
  profile: {},
  evaluations: [],
  eligibleEvaluations: [],
  userApplications: [],
  notifications: [],
  unreadNotifCount: 0,
  applyDraft: null,
  activeScheme: null,
  activeApplicantScheme: null,
  schemeApplicants: [],
  activeAdminApplication: null,
  pendingAdminDecision: null,
  schemeFilter: "all",
  schemeSearch: "",
  lastModelUsed: null,
  auth: {
    isAdmin: false,
    adminUsername: null,
    isUser: false,
    user: null,
  },
  userAuthMode: "login",
  pendingTarget: null,
  history: [],
  lang: localStorage.getItem("haqdaar_lang") || "en",
};

function t(key) {
  const dict = TRANSLATIONS[state.lang] || TRANSLATIONS.en;
  return dict[key] ?? TRANSLATIONS.en[key] ?? key;
}

function applyTranslations() {
  if (!["en", "te", "hi"].includes(state.lang)) {
    state.lang = "en";
  }
  document.documentElement.lang = state.lang;

  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  }
  for (const el of document.querySelectorAll("[data-i18n-html]")) {
    const key = el.dataset.i18nHtml;
    if (key) el.innerHTML = t(key);
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key);
  }

  for (const id of ["langSelect", "innerLangSelect"]) {
    const sel = document.getElementById(id);
    if (sel && sel.value !== state.lang) {
      sel.value = state.lang;
    }
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatLabel(value) {
  return String(value)
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function showScreen(name, flow, options = {}) {
  const prevScreen = state.screen;
  const prevFlow = state.flow;
  if (!options.skipHistory && prevScreen && prevScreen !== name) {
    if (name === "home") {
      state.history = [];
    } else {
      state.history.push({ screen: prevScreen, flow: prevFlow });
    }
  } else if (name === "home") {
    state.history = [];
  }

  state.screen = name;
  if (flow) state.flow = flow;
  const isHome = name === "home";
  document.getElementById("innerTopbar")?.classList.toggle("hidden", isHome);
  document.getElementById("innerMain")?.classList.toggle("hidden", isHome);

  for (const [key, el] of Object.entries(SCREENS)) {
    el.classList.toggle("hidden", key !== name);
  }
  renderBreadcrumbs();
  if (name === "admin-dashboard" && typeof refreshAdminGmailStatus === "function") {
    refreshAdminGmailStatus();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function goBackScreen() {
  while (state.history.length > 0) {
    const prev = state.history.pop();
    if (prev && prev.screen !== state.screen && SCREENS[prev.screen]) {
      showScreen(prev.screen, prev.flow, { skipHistory: true });
      return;
    }
  }
  if (state.screen === "apply") {
    showScreen("eligible", "worker", { skipHistory: true });
  } else if (state.screen === "admin-review-app") {
    showScreen("scheme-applicants", "manager", { skipHistory: true });
  } else if (state.screen === "scheme-applicants") {
    showScreen("schemes", "manager", { skipHistory: true });
  } else if (state.screen === "eligible" || state.screen === "applications" || state.screen === "notifications" || state.screen === "profile") {
    showScreen("user-dashboard", "worker", { skipHistory: true });
  } else if (state.flow === "manager" && state.screen !== "admin-dashboard" && state.auth.isAdmin) {
    showScreen("admin-dashboard", "manager", { skipHistory: true });
  } else {
    showScreen("home", "worker", { skipHistory: true });
  }
}

function renderBreadcrumbs() {
  const bar = document.getElementById("breadcrumbBar");
  if (
    state.screen === "home" ||
    state.screen === "auth" ||
    state.screen === "user-dashboard" ||
    state.screen === "profile" ||
    state.screen === "eligible" ||
    state.screen === "apply" ||
    state.screen === "applications" ||
    state.screen === "notifications" ||
    state.screen === "admin-dashboard" ||
    state.screen === "scheme-applicants" ||
    state.screen === "admin-review-app"
  ) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  const steps = state.flow === "manager" ? MANAGER_STEPS : WORKER_STEPS;
  const activeIdx = steps.findIndex((s) => s.key === state.screen);
  bar.innerHTML = steps
    .map((step, idx) => {
      const cls = idx < activeIdx ? "crumb done" : idx === activeIdx ? "crumb active" : "crumb";
      return `<span class="${cls}">${escapeHtml(step.label)}</span>`;
    })
    .join("");
}

// ---------- WORKER FLOW ----------

const CORE_CITIZEN_FIELD_ORDER = [
  "age",
  "gender",
  "occupation",
  "annual_household_income",
  "state",
  "district",
  "category",
  "is_student",
  "has_disability",
  "land_acres",
  "is_income_tax_payer",
  "has_bpl_card",
  "has_antyodaya_card",
];

const CORE_CITIZEN_FIELDS = new Set(CORE_CITIZEN_FIELD_ORDER);

function renderFieldInput(spec) {
  const currentVal = state.profile[spec.field];
  const unitHtml = spec.unit ? ` <span class="field-unit">(${escapeHtml(spec.unit)})</span>` : "";
  const id = `field_${spec.field}`;

  if (spec.inputType === "boolean") {
    const strVal = currentVal === true ? "true" : currentVal === false ? "false" : "";
    return `
      <div class="field-group">
        <label for="${escapeHtml(id)}">${escapeHtml(spec.label)}${unitHtml}</label>
        <select id="${escapeHtml(id)}" data-field="${escapeHtml(spec.field)}" data-type="boolean">
          <option value="" ${strVal === "" ? "selected" : ""}>${escapeHtml(t("skip"))}</option>
          <option value="true" ${strVal === "true" ? "selected" : ""}>${escapeHtml(t("yes"))}</option>
          <option value="false" ${strVal === "false" ? "selected" : ""}>${escapeHtml(t("no"))}</option>
        </select>
      </div>
    `;
  }

  if (spec.inputType === "select") {
    const strVal = currentVal !== undefined && currentVal !== null ? String(currentVal) : "";
    const mergedOptions =
      spec.field === "occupation"
        ? Array.from(
            new Set(["student", "worker", "farmer", "self_employed", "unemployed", "retired", ...spec.options])
          )
        : spec.field === "gender"
          ? Array.from(new Set(["female", "male", "other", ...spec.options]))
          : spec.options;

    const optionsHtml = mergedOptions
      .map(
        (opt) =>
          `<option value="${escapeHtml(opt)}" ${strVal === opt ? "selected" : ""}>${escapeHtml(formatLabel(opt))}</option>`
      )
      .join("");
    return `
      <div class="field-group">
        <label for="${escapeHtml(id)}">${escapeHtml(spec.label)}${unitHtml}</label>
        <select id="${escapeHtml(id)}" data-field="${escapeHtml(spec.field)}" data-type="select">
          <option value="" ${strVal === "" ? "selected" : ""}>${escapeHtml(t("skip"))}</option>
          ${optionsHtml}
          <option value="other" ${strVal === "other" ? "selected" : ""}>Others / Not listed</option>
        </select>
      </div>
    `;
  }

  const inputType = spec.inputType === "number" ? "number" : "text";
  const stepAttr = spec.inputType === "number" ? 'step="any" min="0"' : "";
  const valAttr =
    currentVal !== undefined && currentVal !== null ? `value="${escapeHtml(currentVal)}"` : "";
  return `
    <div class="field-group">
      <label for="${escapeHtml(id)}">${escapeHtml(spec.label)}${unitHtml}</label>
      <input id="${escapeHtml(id)}" data-field="${escapeHtml(spec.field)}" data-type="${inputType}" type="${inputType}" ${stepAttr} ${valAttr} placeholder="Leave blank if unknown" autocomplete="off" />
    </div>
  `;
}

function renderDynamicFields() {
  const container = document.getElementById("dynamicFieldsContainer");
  if (state.fields.length === 0) {
    container.innerHTML = `<p class="muted">No approved schemes found yet. Ask an Admin to approve at least one scheme.</p>`;
    return;
  }

  const coreSpecs = state.fields
    .filter((s) => CORE_CITIZEN_FIELDS.has(s.field))
    .sort(
      (a, b) =>
        CORE_CITIZEN_FIELD_ORDER.indexOf(a.field) -
        CORE_CITIZEN_FIELD_ORDER.indexOf(b.field)
    );
  const extraSpecs = state.fields.filter((s) => !CORE_CITIZEN_FIELDS.has(s.field));

  const coreHtml = coreSpecs.map(renderFieldInput).join("");
  const extraHtml =
    extraSpecs.length > 0
      ? `
      <details class="proof-details">
        <summary>Optional scheme-specific questions (${extraSpecs.length}) — skip if not applicable</summary>
        <div class="dynamic-fields" style="margin-top: 12px;">
          ${extraSpecs.map(renderFieldInput).join("")}
        </div>
      </details>
    `
      : "";

  container.innerHTML = coreHtml + extraHtml;
}

function readFormIntoState() {
  state.citizenName = document.getElementById("citizenName").value.trim();
  const nextProfile = {};
  const inputs = document.querySelectorAll("#dynamicFieldsContainer [data-field]");

  for (const el of inputs) {
    const field = el.dataset.field;
    const type = el.dataset.type;
    const raw = el.value.trim();
    if (raw === "") {
      nextProfile[field] = null;
      continue;
    }
    if (type === "number") {
      const num = Number(raw);
      nextProfile[field] = Number.isFinite(num) ? num : null;
    } else if (type === "boolean") {
      nextProfile[field] = raw === "true";
    } else {
      nextProfile[field] = raw;
    }
  }
  if (nextProfile.occupation === "student" && (nextProfile.is_student === null || nextProfile.is_student === undefined)) {
    nextProfile.is_student = true;
  }
  state.profile = nextProfile;
}

function renderConfirmScreen() {
  const list = document.getElementById("confirmSummaryList");
  const rows = [
    `
      <div class="confirm-row">
        <dt>Name (optional)</dt>
        <dd>${state.citizenName ? escapeHtml(state.citizenName) : '<span class="confirm-missing">Not provided</span>'}</dd>
      </div>
    `,
  ];

  for (const spec of state.fields) {
    const val = state.profile[spec.field];
    let display = '<span class="confirm-missing">Not provided (will count as unknown)</span>';
    if (val === true) display = "Yes";
    else if (val === false) display = "No";
    else if (val !== null && val !== undefined && val !== "") {
      const formatted = spec.inputType === "select" ? formatLabel(val) : String(val);
      display = spec.unit ? `${escapeHtml(formatted)} ${escapeHtml(spec.unit)}` : escapeHtml(formatted);
    }

    rows.push(`
      <div class="confirm-row">
        <dt>${escapeHtml(spec.label)}</dt>
        <dd>${display}</dd>
      </div>
    `);
  }

  list.innerHTML = rows.join("");
}

function renderProofNode(proof) {
  const outcomeLabel =
    proof.result === "PASS" ? "PASS" : proof.result === "FAIL" ? "FAIL" : "UNKNOWN";
  const pageText = proof.pageNumber !== null ? `Page ${proof.pageNumber}` : "Page N/A";
  const quoteHtml = proof.sourceQuote
    ? `<blockquote class="proof-quote">"${escapeHtml(proof.sourceQuote)}" — <strong>${escapeHtml(pageText)}</strong></blockquote>`
    : "";
  const childrenHtml =
    proof.children && proof.children.length > 0
      ? `<div class="proof-children">${proof.children.map(renderProofNode).join("")}</div>`
      : "";

  return `
    <li class="proof-item">
      <div class="proof-head">
        <span>${escapeHtml(proof.ruleSummary)}</span>
        <span class="proof-outcome-${outcomeLabel}">${outcomeLabel}</span>
      </div>
      <div>${escapeHtml(proof.reason)}</div>
      ${quoteHtml}
      ${childrenHtml}
    </li>
  `;
}

function statusClassSuffix(status) {
  if (status === "Eligible") return "eligible";
  if (status === "Not eligible") return "not-eligible";
  return "need-more-info";
}

function renderEvaluationCardsHtml(evaluations, options = {}) {
  if (!evaluations || evaluations.length === 0) {
    return `<p class="muted">No approved schemes to evaluate yet.</p>`;
  }

  const allowApplyActions = Boolean(options.allowApplyActions);
  const appsBySchemeId = new Map(
    (options.applications || []).map((a) => [a.schemeId, a])
  );

  const groups = [
    {
      status: "Eligible",
      title: t("group_eligible"),
      cls: "result-group-eligible",
      items: evaluations.filter((e) => e.status === "Eligible"),
    },
    {
      status: "Need more info",
      title: t("group_need_more_info"),
      cls: "result-group-need-more-info",
      items: evaluations.filter((e) => e.status === "Need more info"),
    },
    {
      status: "Not eligible",
      title: t("group_not_eligible"),
      cls: "result-group-not-eligible",
      items: evaluations.filter((e) => e.status === "Not eligible"),
    },
  ];

  const translateStatus = (status) => {
    if (status === "Eligible") return t("status_eligible");
    if (status === "Not eligible") return t("status_not_eligible");
    return t("status_need_more_info");
  };

  const renderCard = (ev) => {
    const suffix = statusClassSuffix(ev.status);
    const sampleBadge = ev.isSample ? `<span class="badge badge-sample">SAMPLE</span>` : "";
    const reasonsHtml = ev.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    const proofsHtml = ev.proofs.map(renderProofNode).join("");

    let actionFooterHtml = "";
    if (allowApplyActions && ev.status === "Eligible") {
      const existingApp = appsBySchemeId.get(ev.schemeId);
      if (existingApp) {
        const appBadgeClass =
          existingApp.status === "Approved"
            ? "status-eligible"
            : existingApp.status === "Declined"
              ? "status-not-eligible"
              : "status-need-more-info";
        actionFooterHtml = `
          <div class="apply-card-footer">
            <span class="status-badge ${appBadgeClass}">HaqDaar pre-check: ${escapeHtml(existingApp.status)}</span>
            <button type="button" class="btn btn-light btn-sm" data-open-my-apps="1">${escapeHtml(t("applied_view_btn"))}</button>
          </div>
        `;
      } else {
        actionFooterHtml = `
          <div class="apply-card-footer">
            <span class="muted">HaqDaar pre-check</span>
            <button type="button" class="btn btn-mint btn-sm" data-apply-scheme="${escapeHtml(ev.schemeId)}">${escapeHtml(t("apply_btn"))}</button>
          </div>
        `;
      }
    }

    return `
      <article class="result-card result-${suffix}">
        <div class="result-top">
          <div class="result-title-wrap">
            <div>${sampleBadge}</div>
            <h2>${escapeHtml(ev.schemeName)}</h2>
          </div>
          <span class="status-badge status-${suffix}">${escapeHtml(translateStatus(ev.status))}</span>
        </div>
        <div class="result-benefit">${escapeHtml(ev.benefit)}</div>
        <ul class="reason-list">${reasonsHtml}</ul>
        <div class="muted">Source file: <code>${escapeHtml(ev.sourceFile)}</code></div>
        <details class="proof-details" ${ev.status === "Eligible" ? "open" : ""}>
          <summary>${escapeHtml(t("see_proof"))} (${ev.proofs.length})</summary>
          <ul class="proof-list">${proofsHtml}</ul>
        </details>
        ${actionFooterHtml}
      </article>
    `;
  };

  return groups
    .filter((g) => g.items.length > 0)
    .map(
      (g) => `
      <h2 class="result-group-heading ${g.cls}">${escapeHtml(g.title)} (${g.items.length})</h2>
      ${g.items.map(renderCard).join("")}
    `
    )
    .join("");
}

function renderResultsScreen() {
  const personTag = document.getElementById("resultsPersonTag");
  personTag.textContent = state.citizenName ? `— for ${state.citizenName}` : "";
  document.getElementById("resultsCount").textContent = String(state.evaluations.length);
  document.getElementById("resultsList").innerHTML = renderEvaluationCardsHtml(state.evaluations);
}

function renderNextStepsScreen() {
  const container = document.getElementById("nextStepsList");
  const eligible = state.evaluations.filter((e) => e.status === "Eligible");
  const needInfo = state.evaluations.filter((e) => e.status === "Need more info");

  const blocks = [];

  if (eligible.length > 0) {
    blocks.push("<h2>Eligible Schemes — Documents &amp; How to Apply</h2>");
    for (const ev of eligible) {
      const docs = ev.documents.map((d) => `<li>${escapeHtml(d)}</li>`).join("");
      blocks.push(`
        <div class="next-step-item">
          <div class="result-top">
            <h3>${escapeHtml(ev.schemeName)} ${ev.isSample ? '<span class="badge badge-sample">SAMPLE</span>' : ""}</h3>
            <span class="status-badge status-eligible">Eligible</span>
          </div>
          <p><strong>Benefit:</strong> ${escapeHtml(ev.benefit)}</p>
          <p><strong>Documents needed:</strong></p>
          <ul>${docs}</ul>
          <p><strong>How to apply:</strong> ${escapeHtml(ev.howToApply)}</p>
          <p class="muted">Source: ${escapeHtml(ev.sourceFile)}</p>
        </div>
      `);
    }
  } else {
    blocks.push(`<p class="muted">No schemes are marked <strong>Eligible</strong> yet.</p>`);
  }

  if (needInfo.length > 0) {
    blocks.push("<h2>Need More Info — What to Check Next</h2>");
    for (const ev of needInfo) {
      const items = ev.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
      blocks.push(`
        <div class="next-step-item">
          <div class="result-top">
            <h3>${escapeHtml(ev.schemeName)} ${ev.isSample ? '<span class="badge badge-sample">SAMPLE</span>' : ""}</h3>
            <span class="status-badge status-need-more-info">Need more info</span>
          </div>
          <ul>${items}</ul>
          <p><strong>How to apply once confirmed:</strong> ${escapeHtml(ev.howToApply)}</p>
        </div>
      `);
    }
  }

  container.innerHTML = blocks.join("");
}

function resetCitizenSession() {
  state.citizenName = "";
  state.profile = {};
  state.evaluations = [];
  document.getElementById("citizenName").value = "";
  renderDynamicFields();
}

// ---------- MANAGER FLOW ----------

async function refreshGeminiStatus() {
  const box = document.getElementById("geminiStatusBox");
  box.className = "status-box";
  box.textContent = "Checking Gemini API configuration...";
  try {
    const res = await fetch("/api/manager/status");
    const data = await res.json();
    if (!data.configured) {
      box.className = "status-box status-warn";
      box.innerHTML =
        "<strong>GEMINI_API_KEY is not set on the server.</strong> Add it to an untracked <code>.env</code> file or environment variable and restart the server before uploading PDFs.";
    } else if (data.error) {
      box.className = "status-box status-warn";
      box.textContent = `Gemini key is present, but model lookup returned an error: ${data.error}`;
    } else {
      box.className = "status-box status-ok";
      box.innerHTML = `<strong>Gemini ready.</strong> Selected model: <code>${escapeHtml(data.selectedModel)}</code>`;
    }
  } catch (err) {
    box.className = "status-box status-warn";
    box.textContent = `Could not check Gemini status: ${err.message}`;
  }
}

function describeConditionPlain(node) {
  const fieldLabel = node.label || formatLabel(node.field);
  const unitText = node.unit ? ` ${node.unit}` : "";
  if (node.value === true && node.operator === "==") return `${fieldLabel}: Yes`;
  if (node.value === false && node.operator === "==") return `${fieldLabel}: No`;
  if (node.value === true && node.operator === "!=") return `${fieldLabel}: Not Yes`;
  if (node.operator === ">=") return `${fieldLabel}: ${node.value}${unitText} or more`;
  if (node.operator === "<=") return `${fieldLabel}: up to ${node.value}${unitText}`;
  if (node.operator === "in" && Array.isArray(node.value)) {
    return `${fieldLabel}: any of (${node.value.map(formatLabel).join(", ")})`;
  }
  if (node.operator === "!=") return `${fieldLabel}: not ${node.value}${unitText}`;
  return `${fieldLabel}: ${node.value}${unitText}`;
}

function describeRuleNode(node) {
  if (node.kind === "manual_check") {
    return `Manual check: ${node.description}`;
  }
  if (node.kind === "group") {
    const modeText = node.logic === "OR" ? "Any one of" : "All of";
    return `${modeText} (${node.items.length})${node.label ? ` — ${node.label}` : ""}`;
  }
  return describeConditionPlain(node);
}

function ruleTagHtml(node) {
  if (node.kind === "manual_check") {
    return '<span class="rule-tag rule-tag-manual">Manual Check</span>';
  }
  if (node.kind === "group") {
    return `<span class="rule-tag rule-tag-group">${escapeHtml(node.logic)} Group</span>`;
  }
  return '<span class="rule-tag">Auto Rule</span>';
}

function renderReviewRuleCard(node, listKey, index) {
  const childrenHtml =
    node.kind === "group" && Array.isArray(node.items)
      ? `<div class="proof-children">${node.items
          .map(
            (child) => `
          <div class="proof-item">
            <div>${ruleTagHtml(child)}<strong>${escapeHtml(describeRuleNode(child))}</strong></div>
            <blockquote class="proof-quote">"${escapeHtml(child.sourceQuote || "")}" — <strong>Page ${escapeHtml(child.pageNumber ?? "?")}</strong></blockquote>
          </div>`
          )
          .join("")}</div>`
      : "";

  const quoteText = node.sourceQuote
    ? `<blockquote class="proof-quote">"${escapeHtml(node.sourceQuote)}" — <strong>Page ${escapeHtml(node.pageNumber ?? "?")}</strong></blockquote>`
    : "";

  const manualBtn =
    node.kind === "condition"
      ? `<button type="button" class="btn btn-light btn-sm" data-action="to-manual" data-list="${listKey}" data-index="${index}">Mark manual check</button>`
      : "";

  return `
    <div class="proof-item">
      <div class="proof-head">
        <span>${ruleTagHtml(node)}${escapeHtml(describeRuleNode(node))}</span>
        <div class="role-actions">
          ${manualBtn}
          <button type="button" class="btn btn-danger btn-sm" data-action="remove-node" data-list="${listKey}" data-index="${index}">Remove</button>
        </div>
      </div>
      ${quoteText}
      ${childrenHtml}
    </div>
  `;
}

function renderReviewScreen() {
  const scheme = state.activeScheme;
  if (!scheme) return;

  document.getElementById("reviewErrorBox").classList.add("hidden");
  document.getElementById("reviewSuccessBox").classList.add("hidden");

  const metaParts = [`Source: ${scheme.sourceFile}`];
  if (state.lastModelUsed) metaParts.push(`Extracted with ${state.lastModelUsed}`);
  document.getElementById("reviewMetaLine").textContent = metaParts.join(" • ");

  const badges = [];
  if (scheme.approved) {
    badges.push('<span class="status-badge status-eligible">Approved</span>');
  } else {
    badges.push('<span class="status-badge status-need-more-info">Draft (Not live)</span>');
  }
  if (scheme.isSample) {
    badges.push('<span class="badge badge-sample">SAMPLE</span>');
  }
  document.getElementById("reviewBadges").innerHTML = badges.join(" ");

  document.getElementById("reviewSchemeName").value = scheme.schemeName;
  document.getElementById("reviewBenefit").value = scheme.benefit;
  document.getElementById("reviewHowToApply").value = scheme.howToApply;
  document.getElementById("reviewDocuments").value = (scheme.documents || []).join("\n");

  const rulesEl = document.getElementById("reviewRulesList");
  rulesEl.innerHTML =
    scheme.rules.length > 0
      ? scheme.rules.map((r, i) => renderReviewRuleCard(r, "rules", i)).join("")
      : '<p class="muted">No rules extracted.</p>';

  const exclEl = document.getElementById("reviewExclusionsList");
  exclEl.innerHTML =
    scheme.exclusions.length > 0
      ? scheme.exclusions.map((r, i) => renderReviewRuleCard(r, "exclusions", i)).join("")
      : '<p class="muted">No exclusions extracted.</p>';

  document.getElementById("reviewRulesJson").value = JSON.stringify(scheme.rules, null, 2);
  document.getElementById("reviewExclusionsJson").value = JSON.stringify(scheme.exclusions, null, 2);
}

function collectReviewEdits() {
  const scheme = state.activeScheme;
  if (!scheme) return null;
  scheme.schemeName = document.getElementById("reviewSchemeName").value.trim();
  scheme.benefit = document.getElementById("reviewBenefit").value.trim();
  scheme.howToApply = document.getElementById("reviewHowToApply").value.trim();
  scheme.documents = document
    .getElementById("reviewDocuments")
    .value.split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return scheme;
}

async function saveActiveSchemeDraft() {
  const errBox = document.getElementById("reviewErrorBox");
  const okBox = document.getElementById("reviewSuccessBox");
  errBox.classList.add("hidden");
  okBox.classList.add("hidden");

  const edited = collectReviewEdits();
  if (!edited) return false;

  const res = await fetch(`/api/manager/schemes/${encodeURIComponent(edited.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      schemeName: edited.schemeName,
      benefit: edited.benefit,
      howToApply: edited.howToApply,
      documents: edited.documents,
      rules: edited.rules,
      exclusions: edited.exclusions,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    errBox.textContent = data.error || "Could not save draft.";
    errBox.classList.remove("hidden");
    return false;
  }
  state.activeScheme = data.scheme;
  await refreshSharedData();
  okBox.textContent = "Draft saved.";
  okBox.classList.remove("hidden");
  return true;
}

function renderApproveScreen() {
  const scheme = state.activeScheme;
  if (!scheme) return;
  document.getElementById("approveConfirmCheckbox").checked = false;
  document.getElementById("approveErrorBox").classList.add("hidden");

  const renderReadOnlyList = (items, emptyText) =>
    items.length === 0
      ? `<p class="muted">${emptyText}</p>`
      : items
          .map(
            (item) => `
          <div class="proof-item">
            <div><strong>${escapeHtml(describeRuleNode(item))}</strong></div>
            ${
              item.sourceQuote
                ? `<blockquote class="proof-quote">"${escapeHtml(item.sourceQuote)}" — <strong>Page ${escapeHtml(item.pageNumber ?? "?")}</strong></blockquote>`
                : ""
            }
          </div>`
          )
          .join("");

  document.getElementById("approveSummary").innerHTML = `
    <div class="scheme-summary-item">
      <div class="result-top">
        <h2>${escapeHtml(scheme.schemeName)}</h2>
        ${scheme.isSample ? '<span class="badge badge-sample">SAMPLE</span>' : ""}
      </div>
      <p><strong>Benefit:</strong> ${escapeHtml(scheme.benefit)}</p>
      <p><strong>Source PDF:</strong> <code>${escapeHtml(scheme.sourceFile)}</code></p>
      <p><strong>How to apply:</strong> ${escapeHtml(scheme.howToApply)}</p>
      <p><strong>Documents (${scheme.documents.length}):</strong> ${escapeHtml(scheme.documents.join("; ") || "None listed")}</p>
    </div>
    <div>
      <h3>Rules (${scheme.rules.length})</h3>
      <div class="review-rule-list">${renderReadOnlyList(scheme.rules, "No rules")}</div>
    </div>
    <div>
      <h3>Exclusions (${scheme.exclusions.length})</h3>
      <div class="review-rule-list">${renderReadOnlyList(scheme.exclusions, "No exclusions")}</div>
    </div>
  `;
}

function renderSchemesListScreen() {
  const container = document.getElementById("schemesListContainer");
  const totalAll = state.schemes.length;
  const totalApproved = state.schemes.filter((s) => s.approved).length;
  const totalDraft = totalAll - totalApproved;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt("filterCountAll", totalAll);
  setTxt("filterCountApproved", totalApproved);
  setTxt("filterCountDraft", totalDraft);

  const approveAllBtn = document.getElementById("approveAllDraftsBtn");
  if (approveAllBtn) {
    approveAllBtn.classList.toggle("hidden", totalDraft === 0);
    approveAllBtn.textContent = `Approve All Drafts (${totalDraft})`;
  }

  if (state.schemes.length === 0) {
    container.innerHTML = `<p class="muted">No schemes stored yet. Upload a PDF or fetch live schemes above.</p>`;
    return;
  }

  const query = (state.schemeSearch || "").toLowerCase().trim();
  const filtered = state.schemes.filter((s) => {
    if (state.schemeFilter === "approved" && !s.approved) return false;
    if (state.schemeFilter === "draft" && s.approved) return false;
    if (
      query &&
      !s.schemeName.toLowerCase().includes(query) &&
      !s.benefit.toLowerCase().includes(query) &&
      !s.sourceFile.toLowerCase().includes(query)
    ) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p class="muted">No schemes match the current filter.</p>`;
    return;
  }

  container.innerHTML = filtered
    .map((s) => {
      const statusBadge = s.approved
        ? '<span class="status-badge status-eligible">Approved</span>'
        : '<span class="status-badge status-need-more-info">Draft</span>';
      const sampleBadge = s.isSample ? '<span class="badge badge-sample">SAMPLE</span>' : "";
      const toggleBtn = s.approved
        ? `<button type="button" class="btn btn-light btn-sm" data-scheme-action="unapprove" data-id="${escapeHtml(s.id)}">Unapprove</button>`
        : `<button type="button" class="btn btn-mint btn-sm" data-scheme-action="approve-flow" data-id="${escapeHtml(s.id)}">Approve</button>`;

      const autoCount = s.rules.filter((r) => r.kind !== "manual_check").length;
      const manualCount = s.rules.filter((r) => r.kind === "manual_check").length;
      const countParts = [`${autoCount} rule${autoCount === 1 ? "" : "s"}`];
      if (manualCount > 0) countParts.push(`${manualCount} manual check${manualCount === 1 ? "" : "s"}`);
      countParts.push(`${s.exclusions.length} exclusion${s.exclusions.length === 1 ? "" : "s"}`);

      const counts = s.applicantCounts || { pending: 0, approved: 0, declined: 0, total: 0 };

      return `
        <div class="scheme-summary-item">
          <div class="result-top">
            <div>
              <strong>${escapeHtml(s.schemeName)}</strong>
              <div>${sampleBadge}</div>
            </div>
            ${statusBadge}
          </div>
          <div class="benefit-summary benefit-clamp">${escapeHtml(s.benefit)}</div>
          <div class="muted">${countParts.join(" • ")} • Source: <code>${escapeHtml(s.sourceFile)}</code></div>
          <div class="applicant-counts-row">
            <span class="count-pill count-pill-pending">Pending: ${counts.pending}</span>
            <span class="count-pill count-pill-approved">Approved: ${counts.approved}</span>
            <span class="count-pill count-pill-declined">Declined: ${counts.declined}</span>
          </div>
          <div class="role-actions" style="margin-top: 10px;">
            <button type="button" class="btn btn-mint btn-sm" data-scheme-action="applicants" data-id="${escapeHtml(s.id)}">Applicants (${counts.total})</button>
            <button type="button" class="btn btn-light btn-sm" data-scheme-action="review" data-id="${escapeHtml(s.id)}">Review / Edit</button>
            ${toggleBtn}
            <button type="button" class="btn btn-danger btn-sm" data-scheme-action="delete" data-id="${escapeHtml(s.id)}">Delete</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderAuthStatus() {
  let html = "";
  if (state.auth.isAdmin) {
    html = `<button type="button" class="nav-link" data-logout="1">${escapeHtml(t("nav_signout"))}</button>`;
  }

  const homeEl = document.getElementById("homeAuthStatus");
  const innerEl = document.getElementById("innerAuthStatus");
  if (homeEl) homeEl.innerHTML = html;
  if (innerEl) innerEl.innerHTML = html;

  const navSignIn = document.getElementById("navSignInBtn");
  if (navSignIn) navSignIn.classList.toggle("hidden", state.auth.isAdmin);

  const uName = document.getElementById("userDashName");
  const uEmail = document.getElementById("userDashEmail");
  const uHeading = document.getElementById("userAccountHeading");
  const uSub = document.getElementById("userAccountSub");
  const toggleAuthBtn = document.getElementById("toggleUserAuthPanelBtn");
  const userSignOutBtn = document.getElementById("userSignOutBtn");
  const userAuthPanel = document.getElementById("userAuthPanel");

  if (state.auth.isUser && state.auth.user) {
    if (uName) uName.textContent = state.auth.user.displayName || state.auth.user.username;
    if (uEmail) {
      uEmail.textContent = `Signed in as @${state.auth.user.username}${state.auth.user.email ? ` • ${state.auth.user.email}` : ""}`;
    }
    if (uHeading) uHeading.textContent = `Signed in: ${state.auth.user.displayName || state.auth.user.username}`;
    if (uSub) {
      uSub.textContent =
        "Your past applications and notifications stay saved under this account; profile form inputs are discarded after each application.";
    }
    toggleAuthBtn?.classList.add("hidden");
    userSignOutBtn?.classList.remove("hidden");
    userAuthPanel?.classList.add("hidden");
  } else {
    if (uName) uName.textContent = "Guest User";
    if (uEmail) uEmail.textContent = "Guest mode — profile inputs are discarded once you apply";
    if (uHeading) uHeading.textContent = "Guest Mode (No login required)";
    if (uSub) {
      uSub.textContent =
        "Sign in or create a free account if you want to come back later and see your past applications & history.";
    }
    toggleAuthBtn?.classList.remove("hidden");
    userSignOutBtn?.classList.add("hidden");
  }

  const aName = document.getElementById("adminDashName");
  const aEmail = document.getElementById("adminDashEmail");
  if (aName) aName.textContent = state.auth.adminUsername || "Admin";
  if (aEmail) aEmail.textContent = `Signed in as Admin (${state.auth.adminUsername || "admin"})`;
}

function showAuthError(msg) {
  const el = document.getElementById("authErrorBox");
  el.textContent = msg;
  el.classList.remove("hidden");
}

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `Server returned non-JSON response (${res.status}). Restart 'npm run dev' and refresh.`
    );
  }
}

async function refreshAuthSession() {
  const res = await fetch("/api/auth/session");
  if (!res.ok) return;
  const data = await res.json();
  state.auth = {
    isAdmin: Boolean(data.isAdmin),
    adminUsername: data.adminUsername || null,
    isUser: Boolean(data.isUser),
    user: data.user || null,
  };
  renderAuthStatus();
}

async function refreshSharedData() {
  await refreshAuthSession();

  const [summaryRes, fieldsRes] = await Promise.all([
    fetch("/api/public/summary"),
    fetch("/api/worker/fields"),
  ]);
  const summaryData = await summaryRes.json();
  const fieldsData = fieldsRes.ok ? await fieldsRes.json() : { fields: [] };

  state.fields = fieldsData.fields || [];
  state.hasSampleSchemes = Boolean(
    fieldsData.hasSampleSchemes ?? summaryData.hasSampleSchemes
  );
  const totalCount = summaryData.totalSchemeCount ?? 0;
  const approvedCount = summaryData.approvedSchemeCount ?? 0;

  if (state.auth.isAdmin) {
    const managerSchemesRes = await fetch("/api/manager/schemes");
    if (managerSchemesRes.ok) {
      const schemesData = await managerSchemesRes.json();
      state.schemes = schemesData.schemes || [];
    }
  } else {
    state.schemes = [];
  }

  const displayTotal = state.schemes.length > 0 ? state.schemes.length : totalCount;
  const displayApproved =
    state.schemes.length > 0
      ? state.schemes.filter((s) => s.approved).length
      : approvedCount;

  document.getElementById("homeSchemeCount").textContent = String(displayTotal);
  const adminDashCount = document.getElementById("adminDashSchemeCount");
  if (adminDashCount) adminDashCount.textContent = String(displayTotal);
  const heroApprovedEl = document.getElementById("heroApprovedCount");
  if (heroApprovedEl) {
    heroApprovedEl.textContent = `${displayApproved}+`;
  }

  renderSchemesListScreen();
}

// ---------- EVENT LISTENERS ----------

function openAdminAuthScreen(targetAfterLogin) {
  state.pendingTarget = targetAfterLogin ?? "admin-dashboard";
  document.getElementById("authErrorBox").classList.add("hidden");
  renderAuthStatus();
  showScreen("auth", "manager");
}

function updateUnreadNotifPill() {
  const pill = document.getElementById("userUnreadNotifPill");
  if (!pill) return;
  if (state.unreadNotifCount > 0) {
    pill.textContent = `${state.unreadNotifCount} unread`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
}

async function refreshUserNotificationsCount() {
  try {
    const res = await fetch("/api/user/notifications");
    if (!res.ok) return;
    const data = await readJsonSafe(res);
    state.notifications = data.notifications || [];
    state.unreadNotifCount = Number(data.unreadCount || 0);
    updateUnreadNotifPill();
  } catch {
    // Non-blocking
  }
}

function openUserDashboard() {
  renderAuthStatus();
  showScreen("user-dashboard", "worker");
  refreshUserNotificationsCount();
}

function populateProfileForm(p) {
  document.getElementById("profName").value = p.name || "";
  document.getElementById("profGender").value = p.gender || "";
  document.getElementById("profDob").value = p.dateOfBirth || "";
  document.getElementById("profAge").value = p.age !== null && p.age !== undefined ? String(p.age) : "";
  document.getElementById("profState").value = p.state || "";
  document.getElementById("profDistrict").value = p.district || "";
  document.getElementById("profEmail").value = p.email || "";
  document.getElementById("profPhone").value = p.phone || "";
  document.getElementById("profOccupation").value = p.occupation || "";
  document.getElementById("profIncome").value =
    p.annualIncome !== null && p.annualIncome !== undefined ? String(p.annualIncome) : "";
  document.getElementById("profCategory").value = p.category || "";
  document.getElementById("profLand").value =
    p.landOwned !== null && p.landOwned !== undefined ? String(p.landOwned) : "";
  document.getElementById("profStudent").value =
    p.student === true ? "true" : p.student === false ? "false" : "";
  document.getElementById("profDisability").value =
    p.disability === true ? "true" : p.disability === false ? "false" : "";
  document.getElementById("profTaxpayer").value =
    p.taxpayer === true ? "true" : p.taxpayer === false ? "false" : "";
  document.getElementById("profAadhaarLast4").value = p.aadhaarLast4 || "";
  document.getElementById("profPanLast4").value = p.panLast4 || "";
  document.getElementById("profRationLast4").value = p.rationCardLast4 || "";
  document.getElementById("profAbhaLast4").value = p.abhaLast4 || "";
}

function readProfileFormPayload() {
  const numOrNull = (id) => {
    const raw = document.getElementById(id).value.trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const boolOrNull = (id) => {
    const raw = document.getElementById(id).value;
    if (raw === "true") return true;
    if (raw === "false") return false;
    return null;
  };
  return {
    name: document.getElementById("profName").value.trim(),
    gender: document.getElementById("profGender").value,
    dateOfBirth: document.getElementById("profDob").value,
    age: numOrNull("profAge"),
    state: document.getElementById("profState").value.trim(),
    district: document.getElementById("profDistrict").value.trim(),
    email: document.getElementById("profEmail").value.trim(),
    phone: document.getElementById("profPhone").value.trim(),
    occupation: document.getElementById("profOccupation").value,
    annualIncome: numOrNull("profIncome"),
    category: document.getElementById("profCategory").value,
    landOwned: numOrNull("profLand"),
    student: boolOrNull("profStudent"),
    disability: boolOrNull("profDisability"),
    taxpayer: boolOrNull("profTaxpayer"),
    aadhaarLast4: document.getElementById("profAadhaarLast4").value.trim(),
    panLast4: document.getElementById("profPanLast4").value.trim(),
    rationCardLast4: document.getElementById("profRationLast4").value.trim(),
    abhaLast4: document.getElementById("profAbhaLast4").value.trim(),
  };
}

async function openUserProfile() {
  document.getElementById("profileErrorBox").classList.add("hidden");
  document.getElementById("profileSuccessBox").classList.add("hidden");
  const res = await fetch("/api/user/profile");
  const data = await readJsonSafe(res);
  if (data.profile) {
    populateProfileForm(data.profile);
  }
  showScreen("profile", "worker");
}

async function openEligibleSchemesFromProfile() {
  const res = await fetch("/api/user/eligible-schemes");
  const data = await readJsonSafe(res);
  const evals = data.evaluations || [];
  const profile = data.profile || {};
  const applications = data.applications || [];
  state.eligibleEvaluations = evals;
  state.userApplications = applications;

  const eligibleCount = evals.filter((e) => e.status === "Eligible").length;
  const needInfoCount = evals.filter((e) => e.status === "Need more info").length;
  const notEligCount = evals.filter((e) => e.status === "Not eligible").length;

  document.getElementById("eligiblePersonTag").textContent = profile.name
    ? `— for ${profile.name}`
    : "";
  document.getElementById("eligibleSummaryText").textContent =
    `${eligibleCount} Eligible • ${needInfoCount} Need more info • ${notEligCount} Not eligible across ${evals.length} approved schemes. Expand any proof to see the exact rule, quote, and page.`;
  document.getElementById("eligibleResultsList").innerHTML = renderEvaluationCardsHtml(evals, {
    allowApplyActions: true,
    applications,
  });
  showScreen("eligible", "worker");
}

function isOptionalDocument(docName) {
  return /\(\s*if applicable\s*\)|\(\s*optional\s*\)/i.test(docName);
}

function renderApplyDocumentsChecklist() {
  const draft = state.applyDraft;
  if (!draft) return;

  const docs = draft.requiredDocuments || [];
  const docState = draft.docStates || {};
  const checklistEl = document.getElementById("applyDocsChecklist");

  if (docs.length === 0) {
    checklistEl.innerHTML = `<p class="muted">No specific documents listed for this scheme.</p>`;
  } else {
    checklistEl.innerHTML = docs
      .map((doc, idx) => {
        const entry = docState[doc] || { status: "idle" };
        const optional = isOptionalDocument(doc);
        const isOk = entry.status === "verified";
        const isFail = entry.status === "failed";
        const isChecking = entry.status === "checking";

        const rowCls = isOk ? "doc-row-ok" : isFail ? "doc-row-fail" : "";
        const badgeHtml = isOk
          ? `<span class="status-badge status-eligible">${escapeHtml(t("doc_verified_badge"))}</span>`
          : isFail
            ? `<span class="status-badge status-not-eligible">${escapeHtml(t("doc_failed_badge"))}</span>`
            : "";

        let statusHtml = `<span class="muted">${escapeHtml(t("doc_not_uploaded"))}</span>`;
        if (isChecking) {
          statusHtml = `<div class="doc-verify-status checking">${escapeHtml(t("doc_checking"))}</div>`;
        } else if (isOk && entry.verification) {
          const v = entry.verification;
          statusHtml = `
            <div class="doc-verify-status ok">
              <strong>✓ ${escapeHtml(v.fileName)}</strong> — Detected: <em>${escapeHtml(v.detectedType)}</em>. ${escapeHtml(v.reason)}
              ${v.ocrSummary ? `<div class="muted" style="margin-top:3px;">OCR snippet: "${escapeHtml(v.ocrSummary)}"</div>` : ""}
            </div>
          `;
        } else if (isFail) {
          statusHtml = `<div class="doc-verify-status fail">${escapeHtml(entry.error || "Upload failed. Please upload a correct document.")}</div>`;
        } else {
          statusHtml = `<div class="doc-verify-status">${statusHtml}</div>`;
        }

        const btnText = isOk || isFail ? t("doc_reupload_btn") : t("doc_upload_btn");

        return `
          <div class="doc-verify-row ${rowCls}">
            <div class="doc-verify-top">
              <label class="doc-verify-label" for="applyDocCheck_${idx}">
                <input id="applyDocCheck_${idx}" type="checkbox" data-doc-item="${escapeHtml(doc)}" ${isOk ? "checked" : ""} disabled />
                <span>${escapeHtml(doc)}</span>
                <span class="doc-req-tag">${optional ? "Optional" : "Required"}</span>
              </label>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${badgeHtml}
                <label class="btn ${isFail ? "btn-danger" : "btn-light"} btn-sm doc-upload-btn" for="applyDocFile_${idx}">
                  ${isChecking ? "..." : escapeHtml(btnText)}
                  <input id="applyDocFile_${idx}" type="file" accept=".pdf,image/png,image/jpeg,image/webp" data-doc-upload-idx="${idx}" class="hidden-file-input" ${isChecking ? "disabled" : ""} />
                </label>
              </div>
            </div>
            ${statusHtml}
          </div>
        `;
      })
      .join("");
  }

  updateApplyReadiness();
}

function updateApplyReadiness() {
  const draft = state.applyDraft;
  if (!draft) return;
  const docs = draft.requiredDocuments || [];
  const docState = draft.docStates || {};
  const mandatoryDocs = docs.filter((d) => !isOptionalDocument(d));
  const verifiedMandatory = mandatoryDocs.filter((d) => docState[d]?.status === "verified");
  const anyFailed = docs.some((d) => docState[d]?.status === "failed");
  const anyChecking = docs.some((d) => docState[d]?.status === "checking");
  const consentChecked = document.getElementById("applyConsentCheckbox").checked;

  const progressEl = document.getElementById("applyDocsProgressText");
  if (progressEl) {
    progressEl.textContent = `${verifiedMandatory.length} of ${mandatoryDocs.length} required document(s) passed OCR verification.`;
  }

  const allMandatoryVerified = verifiedMandatory.length === mandatoryDocs.length;
  const readyToApply = allMandatoryVerified && !anyFailed && !anyChecking && consentChecked;

  const readinessBox = document.getElementById("applyReadinessBox");
  const submitBtn = document.getElementById("applySubmitBtn");
  if (submitBtn) submitBtn.disabled = !readyToApply;

  if (readinessBox) {
    readinessBox.className = "status-box " + (readyToApply ? "status-ok" : "status-warn");
    if (anyChecking) {
      readinessBox.textContent = "Checking uploaded document with OCR...";
    } else if (anyFailed) {
      readinessBox.textContent =
        "One or more uploaded documents failed OCR verification. Replace the mismatched document above before applying.";
    } else if (!allMandatoryVerified) {
      const remaining = mandatoryDocs.filter((d) => docState[d]?.status !== "verified");
      readinessBox.textContent = `Upload & pass OCR for remaining required document(s): ${remaining.join(", ")}.`;
    } else if (!consentChecked) {
      readinessBox.textContent =
        "All required documents passed OCR! Tick the confirmation checkbox above to apply.";
    } else {
      readinessBox.textContent =
        "All required documents verified with OCR and consent confirmed. Ready to submit your HaqDaar pre-check application.";
    }
  }
}

async function openApplyScreen({ mode, schemeId, schemeName, benefit, howToApply, sourceFile, requiredDocuments, checkedDocuments, verifiedDocuments, applicationId }) {
  const docs = requiredDocuments || [];
  const docStates = {};
  for (const rec of verifiedDocuments || []) {
    if (rec && rec.verified && rec.documentName) {
      docStates[rec.documentName] = { status: "verified", verification: rec };
    }
  }

  state.applyDraft = {
    mode,
    schemeId,
    applicationId: applicationId || null,
    requiredDocuments: docs,
    docStates,
  };

  document.getElementById("applyErrorBox").classList.add("hidden");
  document.getElementById("applyScreenTitle").textContent =
    mode === "reapply" ? t("reapply_title") : t("apply_title");
  document.getElementById("applySchemeSubtitle").textContent = `${schemeName} • ${sourceFile || ""}`;
  document.getElementById("applySubmitBtn").textContent =
    mode === "reapply" ? t("reapply_submit_btn") : t("apply_submit_btn");
  document.getElementById("applyConsentCheckbox").checked = false;

  document.getElementById("applySchemeSummary").innerHTML = `
    <div><strong>${escapeHtml(schemeName)}</strong></div>
    <div>${escapeHtml(benefit || "")}</div>
    ${howToApply ? `<div class="muted" style="margin-top:6px;">${escapeHtml(howToApply)}</div>` : ""}
  `;

  renderApplyDocumentsChecklist();
  showScreen("apply", "worker");

  // Also restore any prior OCR verifications from the current session for this scheme
  try {
    const res = await fetch(
      `/api/user/document-verifications?schemeId=${encodeURIComponent(schemeId)}`
    );
    if (res.ok && state.applyDraft?.schemeId === schemeId) {
      const data = await readJsonSafe(res);
      for (const rec of data.verifiedDocuments || []) {
        if (rec.verified && !state.applyDraft.docStates[rec.documentName]) {
          state.applyDraft.docStates[rec.documentName] = {
            status: "verified",
            verification: rec,
          };
        }
      }
      renderApplyDocumentsChecklist();
    }
  } catch {
    // Keep UI functional even if session lookup fails
  }
}

function appStatusLabel(status) {
  if (status === "Approved") return t("app_status_approved");
  if (status === "Declined") return t("app_status_declined");
  return t("app_status_pending");
}

function renderMyApplicationsList(applications) {
  const container = document.getElementById("myApplicationsList");
  if (!applications || applications.length === 0) {
    container.innerHTML = `
      <div class="card">
        <p class="muted">No HaqDaar pre-check applications yet. Check Eligible Schemes to apply for an eligible scheme.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = applications
    .map((app) => {
      const badgeCls =
        app.status === "Approved"
          ? "status-eligible"
          : app.status === "Declined"
            ? "status-not-eligible"
            : "status-need-more-info";
      const checkedSet = new Set(app.checkedDocuments || []);
      const docsHtml = (app.requiredDocuments || [])
        .map((doc) => {
          const has = checkedSet.has(doc);
          return `<span class="${has ? "doc-pill-have" : "doc-pill-missing"}">${has ? "✓" : "○"} ${escapeHtml(doc)}</span>`;
        })
        .join("");

      let reviewNoteHtml = "";
      if (app.decisionReason || (app.missingDocuments && app.missingDocuments.length > 0)) {
        const missingHtml =
          app.missingDocuments && app.missingDocuments.length > 0
            ? `<div><strong>Missing documents:</strong> ${app.missingDocuments.map(escapeHtml).join(", ")}</div>`
            : "";
        reviewNoteHtml = `
          <div class="app-review-note ${app.status === "Approved" ? "app-review-ok" : ""}">
            ${app.decisionReason ? `<div><strong>Decision reason:</strong> ${escapeHtml(app.decisionReason)}</div>` : ""}
            ${missingHtml}
          </div>
        `;
      }

      const reapplyActions =
        app.status === "Declined"
          ? `
            <div class="apply-card-footer">
              <button type="button" class="btn btn-light btn-sm" data-app-fix-profile="1">Edit Profile</button>
              <button type="button" class="btn btn-mint btn-sm" data-reapply-id="${escapeHtml(app.id)}">Fix &amp; Reapply</button>
            </div>
          `
          : "";

      const prof = app.profileSnapshot || {};
      const snapshotSummary = [
        prof.name ? `Name: ${prof.name}` : "",
        prof.age !== null && prof.age !== undefined ? `Age: ${prof.age}` : "",
        prof.gender ? `Gender: ${formatLabel(prof.gender)}` : "",
        prof.occupation ? `Occupation: ${formatLabel(prof.occupation)}` : "",
        prof.annualIncome !== null && prof.annualIncome !== undefined
          ? `Income: INR ${prof.annualIncome}`
          : "",
        [prof.district, prof.state].filter(Boolean).join(", "),
      ]
        .filter(Boolean)
        .join(" • ");

      return `
        <article class="result-card">
          <div class="result-top">
            <div class="result-title-wrap">
              <span class="role-pill">HaqDaar pre-check</span>
              <h2>${escapeHtml(app.schemeName)}</h2>
            </div>
            <span class="status-badge ${badgeCls}">${escapeHtml(appStatusLabel(app.status))}</span>
          </div>
          <div class="muted">Submitted: ${escapeHtml(new Date(app.updatedAt).toLocaleString())}</div>
          ${snapshotSummary ? `<div class="muted" style="margin-top:6px;">Submitted details: ${escapeHtml(snapshotSummary)}</div>` : ""}
          <div class="doc-pill-list">${docsHtml || '<span class="muted">No required documents listed.</span>'}</div>
          ${reviewNoteHtml}
          ${reapplyActions}
        </article>
      `;
    })
    .join("");
}

async function openMyApplications(successMessage = "") {
  const errBox = document.getElementById("myAppsErrorBox");
  const okBox = document.getElementById("myAppsSuccessBox");
  errBox.classList.add("hidden");
  if (successMessage) {
    okBox.textContent = successMessage;
    okBox.classList.remove("hidden");
  } else {
    okBox.classList.add("hidden");
  }

  const res = await fetch("/api/user/applications");
  const data = await readJsonSafe(res);
  state.userApplications = data.applications || [];
  renderMyApplicationsList(state.userApplications);
  showScreen("applications", "worker");
}

function renderNotificationsList(notifications) {
  const container = document.getElementById("notificationsList");
  if (!notifications || notifications.length === 0) {
    container.innerHTML = `
      <div class="card">
        <p class="muted">No notifications yet. You will receive updates here when an admin reviews your HaqDaar pre-check application.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = notifications
    .map((n) => {
      const badgeCls =
        n.decision === "Approved" ? "status-eligible" : "status-not-eligible";
      const missingHtml =
        n.missingDocuments && n.missingDocuments.length > 0
          ? `<div class="app-review-note"><strong>Missing documents:</strong> ${n.missingDocuments.map(escapeHtml).join(", ")}</div>`
          : "";
      const unreadPill = n.read
        ? ""
        : `<span class="count-pill count-pill-pending">New</span>`;
      const markReadBtn = n.read
        ? ""
        : `<button type="button" class="btn btn-light btn-sm" data-mark-notif-read="${escapeHtml(n.id)}">Mark as read</button>`;

      return `
        <article class="result-card ${n.read ? "" : "notif-card-unread"}">
          <div class="result-top">
            <div class="result-title-wrap">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="role-pill">HaqDaar pre-check</span>
                ${unreadPill}
              </div>
              <h2>${escapeHtml(n.schemeName)}</h2>
            </div>
            <span class="status-badge ${badgeCls}">${escapeHtml(appStatusLabel(n.decision))}</span>
          </div>
          <div class="muted">${escapeHtml(new Date(n.createdAt).toLocaleString())}</div>
          ${n.reason ? `<p style="margin:8px 0 0;"><strong>Reason:</strong> ${escapeHtml(n.reason)}</p>` : ""}
          ${missingHtml}
          <div class="notif-next-step"><strong>Next step:</strong> ${escapeHtml(n.nextStep)}</div>
          <div class="apply-card-footer">
            <div>${markReadBtn}</div>
            <button type="button" class="btn btn-mint btn-sm" data-notif-open-apps="1">Open My Applications</button>
          </div>
        </article>
      `;
    })
    .join("");
}

async function openUserNotifications() {
  const res = await fetch("/api/user/notifications");
  const data = await readJsonSafe(res);
  state.notifications = data.notifications || [];
  state.unreadNotifCount = Number(data.unreadCount || 0);
  updateUnreadNotifPill();
  renderNotificationsList(state.notifications);
  showScreen("notifications", "worker");
}

async function openWorkerEnter() {
  await refreshSharedData();
  renderDynamicFields();
  showScreen("enter", "worker");
}

async function openManagerUpload() {
  if (!state.auth.isAdmin) {
    openAdminAuthScreen("manager-upload");
    return;
  }
  document.getElementById("uploadErrorBox").classList.add("hidden");
  showScreen("upload", "manager");
  refreshGeminiStatus();
}

async function openManagerSchemes() {
  if (!state.auth.isAdmin) {
    openAdminAuthScreen("manager-schemes");
    return;
  }
  await refreshSharedData();
  showScreen("schemes", "manager");
}

async function logoutAdmin() {
  await fetch("/api/auth/admin/logout", { method: "POST" });
  state.activeScheme = null;
  await refreshSharedData();
  showScreen("home", "worker");
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-logout]");
  if (!btn) return;
  logoutAdmin();
});

document.getElementById("authBackHomeBtn").addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("innerBackBtn")?.addEventListener("click", goBackScreen);
document.getElementById("navSignInBtn")?.addEventListener("click", () => {
  if (state.auth.isAdmin) {
    showScreen("admin-dashboard", "manager");
  } else {
    openAdminAuthScreen("admin-dashboard");
  }
});
document.getElementById("navDashboardBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("innerDashboardBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("dashGoProfileBtn")?.addEventListener("click", openUserProfile);
document.getElementById("dashGoEligibleBtn")?.addEventListener("click", openEligibleSchemesFromProfile);
document.getElementById("dashGoQuickCheckBtn")?.addEventListener("click", openWorkerEnter);
document.getElementById("profileBackDashBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("profileBackDashBtn2")?.addEventListener("click", openUserDashboard);
async function saveUserProfileFromForm() {
  const errBox = document.getElementById("profileErrorBox");
  const okBox = document.getElementById("profileSuccessBox");
  errBox.classList.add("hidden");
  okBox.classList.add("hidden");
  const payload = readProfileFormPayload();
  const res = await fetch("/api/user/profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await readJsonSafe(res);
  if (!res.ok) {
    errBox.textContent = data.error || "Could not save profile.";
    errBox.classList.remove("hidden");
    return false;
  }
  populateProfileForm(data.profile);
  okBox.textContent = "Profile saved! Click 'Check Eligible Schemes' to see matching schemes and proof.";
  okBox.classList.remove("hidden");
  return true;
}

document.getElementById("profileToEligibleBtn")?.addEventListener("click", async () => {
  const btn = document.getElementById("profileToEligibleBtn");
  btn.disabled = true;
  try {
    const saved = await saveUserProfileFromForm();
    if (!saved) return;
    await openEligibleSchemesFromProfile();
  } catch (err) {
    const errBox = document.getElementById("profileErrorBox");
    errBox.textContent = err.message || "Could not save profile.";
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
  }
});
document.getElementById("eligibleEditProfileBtn")?.addEventListener("click", openUserProfile);
document.getElementById("eligibleMyAppsBtn")?.addEventListener("click", () => openMyApplications());
document.getElementById("eligibleBackDashBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("dashGoAppsBtn")?.addEventListener("click", () => openMyApplications());
document.getElementById("dashGoNotifsBtn")?.addEventListener("click", openUserNotifications);
document.getElementById("notifsToAppsBtn")?.addEventListener("click", () => openMyApplications());
document.getElementById("notifsBackDashBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("markAllNotifsReadBtn")?.addEventListener("click", async () => {
  await fetch("/api/user/notifications/read-all", { method: "POST" });
  state.unreadNotifCount = 0;
  state.notifications = state.notifications.map((n) => ({ ...n, read: true }));
  updateUnreadNotifPill();
  renderNotificationsList(state.notifications);
});
document.getElementById("notificationsList")?.addEventListener("click", async (e) => {
  const openApps = e.target.closest("button[data-notif-open-apps]");
  if (openApps) {
    openMyApplications();
    return;
  }
  const readBtn = e.target.closest("button[data-mark-notif-read]");
  if (!readBtn) return;
  const id = readBtn.dataset.markNotifRead;
  const res = await fetch(`/api/user/notifications/${encodeURIComponent(id)}/read`, {
    method: "POST",
  });
  if (res.ok) {
    state.notifications = state.notifications.map((n) =>
      n.id === id ? { ...n, read: true } : n
    );
    state.unreadNotifCount = state.notifications.filter((n) => !n.read).length;
    updateUnreadNotifPill();
    renderNotificationsList(state.notifications);
  }
});
document.getElementById("appsEligibleBtn")?.addEventListener("click", openEligibleSchemesFromProfile);
document.getElementById("appsBackDashBtn")?.addEventListener("click", openUserDashboard);
document.getElementById("applyBackBtn")?.addEventListener("click", openEligibleSchemesFromProfile);
document.getElementById("applyCancelBtn")?.addEventListener("click", openEligibleSchemesFromProfile);

document.getElementById("eligibleResultsList")?.addEventListener("click", (e) => {
  const openAppsBtn = e.target.closest("button[data-open-my-apps]");
  if (openAppsBtn) {
    openMyApplications();
    return;
  }
  const applyBtn = e.target.closest("button[data-apply-scheme]");
  if (!applyBtn) return;
  const schemeId = applyBtn.dataset.applyScheme;
  const ev = state.eligibleEvaluations.find((item) => item.schemeId === schemeId);
  if (!ev) return;
  openApplyScreen({
    mode: "apply",
    schemeId: ev.schemeId,
    schemeName: ev.schemeName,
    benefit: ev.benefit,
    howToApply: ev.howToApply,
    sourceFile: ev.sourceFile,
    requiredDocuments: ev.documents || [],
    checkedDocuments: [],
  });
});

document.getElementById("myApplicationsList")?.addEventListener("click", (e) => {
  const fixProfileBtn = e.target.closest("button[data-app-fix-profile]");
  if (fixProfileBtn) {
    openUserProfile();
    return;
  }
  const reapplyBtn = e.target.closest("button[data-reapply-id]");
  if (!reapplyBtn) return;
  const appId = reapplyBtn.dataset.reapplyId;
  const app = state.userApplications.find((a) => a.id === appId);
  if (!app) return;
  openApplyScreen({
    mode: "reapply",
    applicationId: app.id,
    schemeId: app.schemeId,
    schemeName: app.schemeName,
    benefit: app.evaluationSnapshot?.benefit || "",
    howToApply: app.evaluationSnapshot?.howToApply || "",
    sourceFile: app.evaluationSnapshot?.sourceFile || "",
    requiredDocuments: app.requiredDocuments || [],
    checkedDocuments: app.checkedDocuments || [],
    verifiedDocuments: app.verifiedDocuments || [],
  });
});

document.getElementById("applyDocsChecklist")?.addEventListener("change", async (e) => {
  const fileInput = e.target.closest("input[data-doc-upload-idx]");
  if (!fileInput || !state.applyDraft) return;
  const idx = Number(fileInput.dataset.docUploadIdx);
  const docName = state.applyDraft.requiredDocuments[idx];
  const file = fileInput.files?.[0];
  if (!docName || !file) return;

  const errBox = document.getElementById("applyErrorBox");
  errBox.classList.add("hidden");
  state.applyDraft.docStates[docName] = { status: "checking" };
  renderApplyDocumentsChecklist();

  try {
    const formData = new FormData();
    formData.append("schemeId", state.applyDraft.schemeId);
    formData.append("documentName", docName);
    formData.append("file", file);

    const res = await fetch("/api/user/verify-document", {
      method: "POST",
      body: formData,
    });
    const data = await readJsonSafe(res);
    if (!res.ok || !data.ok) {
      const msg =
        data.error ||
        `Upload failed: "${file.name}" did not match "${docName}". Please upload the correct document.`;
      state.applyDraft.docStates[docName] = {
        status: "failed",
        error: msg,
        verification: data.verification || null,
      };
    } else {
      state.applyDraft.docStates[docName] = {
        status: "verified",
        verification: data.verification,
      };
    }
  } catch (err) {
    state.applyDraft.docStates[docName] = {
      status: "failed",
      error: err.message || "Upload failed during OCR check. Please try again.",
    };
  }
  renderApplyDocumentsChecklist();
});

document.getElementById("applyConsentCheckbox")?.addEventListener("change", () => {
  updateApplyReadiness();
});

document.getElementById("applyForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.applyDraft) return;
  const errBox = document.getElementById("applyErrorBox");
  const submitBtn = document.getElementById("applySubmitBtn");
  errBox.classList.add("hidden");

  const checkedDocuments = Array.from(
    document.querySelectorAll("#applyDocsChecklist input[type='checkbox']:checked")
  ).map((el) => el.dataset.docItem);
  const consentAccepted = document.getElementById("applyConsentCheckbox").checked;

  submitBtn.disabled = true;
  try {
    const isReapply = state.applyDraft.mode === "reapply";
    const url = isReapply
      ? `/api/user/applications/${encodeURIComponent(state.applyDraft.applicationId)}/reapply`
      : "/api/user/applications";
    const method = isReapply ? "PUT" : "POST";
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemeId: state.applyDraft.schemeId,
        checkedDocuments,
        consentAccepted,
      }),
    });
    const data = await readJsonSafe(res);
    if (!res.ok) {
      errBox.textContent = data.error || "Could not submit application.";
      errBox.classList.remove("hidden");
      return;
    }
    // Discard profile form inputs once application is submitted
    populateProfileForm({});
    resetCitizenSession();
    const profStatus = document.getElementById("profileVoiceStatus");
    if (profStatus) profStatus.classList.add("hidden");
    await openMyApplications(
      isReapply
        ? `Reapplied for ${data.application.schemeName} (HaqDaar pre-check: Pending). Your entered profile form details were discarded.`
        : `Submitted HaqDaar pre-check application for ${data.application.schemeName}. Your entered profile form details were discarded.`
    );
  } catch (err) {
    errBox.textContent = err.message || "Could not submit application.";
    errBox.classList.remove("hidden");
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById("clearProfileBtn")?.addEventListener("click", async () => {
  await fetch("/api/user/profile", { method: "DELETE" });
  populateProfileForm({});
  const voiceStatus = document.getElementById("profileVoiceStatus");
  if (voiceStatus) voiceStatus.classList.add("hidden");
  const okBox = document.getElementById("profileSuccessBox");
  if (okBox) {
    okBox.textContent = "Profile form details discarded.";
    okBox.classList.remove("hidden");
  }
});

function setUserAuthMode(mode) {
  state.userAuthMode = mode;
  const isReg = mode === "register";
  document.querySelectorAll("button[data-user-auth-tab]").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.userAuthTab === mode);
  });
  document.getElementById("userAuthDisplayNameGroup")?.classList.toggle("hidden", !isReg);
  document.getElementById("userAuthEmailGroup")?.classList.toggle("hidden", !isReg);
  const submitBtn = document.getElementById("userAuthSubmitBtn");
  if (submitBtn) submitBtn.textContent = isReg ? "Create Account & Sign In" : "Sign In";
  document.getElementById("userAuthErrorBox")?.classList.add("hidden");
}

document.getElementById("toggleUserAuthPanelBtn")?.addEventListener("click", () => {
  const panel = document.getElementById("userAuthPanel");
  panel?.classList.toggle("hidden");
  setUserAuthMode(state.userAuthMode || "login");
});

document.getElementById("cancelUserAuthBtn")?.addEventListener("click", () => {
  document.getElementById("userAuthPanel")?.classList.add("hidden");
});

document.addEventListener("click", (e) => {
  const tab = e.target.closest("button[data-user-auth-tab]");
  if (!tab) return;
  setUserAuthMode(tab.dataset.userAuthTab);
});

document.getElementById("userAuthForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errBox = document.getElementById("userAuthErrorBox");
  const btn = document.getElementById("userAuthSubmitBtn");
  errBox?.classList.add("hidden");
  btn.disabled = true;
  try {
    const isReg = state.userAuthMode === "register";
    const endpoint = isReg ? "/api/auth/user/register" : "/api/auth/user/login";
    const payload = {
      username: document.getElementById("userAuthUsername").value.trim(),
      password: document.getElementById("userAuthPassword").value,
      ...(isReg
        ? {
            displayName: document.getElementById("userAuthDisplayName").value.trim(),
            email: document.getElementById("userAuthEmail").value.trim(),
          }
        : {}),
    };
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe(res);
    if (!res.ok) {
      if (errBox) {
        errBox.textContent = data.error || "Authentication failed.";
        errBox.classList.remove("hidden");
      }
      return;
    }
    document.getElementById("userAuthPassword").value = "";
    await refreshAuthSession();
    await refreshUserNotificationsCount();
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message || "Authentication failed.";
      errBox.classList.remove("hidden");
    }
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("userSignOutBtn")?.addEventListener("click", async () => {
  await fetch("/api/auth/user/logout", { method: "POST" });
  populateProfileForm({});
  resetCitizenSession();
  state.notifications = [];
  state.unreadNotifCount = 0;
  updateUnreadNotifPill();
  await refreshAuthSession();
});

document.getElementById("profOccupation")?.addEventListener("change", (e) => {
  if (e.target.value === "student" && document.getElementById("profStudent").value === "") {
    document.getElementById("profStudent").value = "true";
  }
});

document.getElementById("profDob")?.addEventListener("change", (e) => {
  const dob = e.target.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return;
  const [y, m, d] = dob.split("-").map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) {
    age -= 1;
  }
  if (age >= 0 && age <= 130) {
    document.getElementById("profAge").value = String(age);
  }
});

document.getElementById("userProfileForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("saveProfileBtn");
  btn.disabled = true;
  try {
    await saveUserProfileFromForm();
  } catch (err) {
    const errBox = document.getElementById("profileErrorBox");
    errBox.textContent = err.message || "Could not save profile.";
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("adminDashUploadBtn")?.addEventListener("click", openManagerUpload);
document.getElementById("adminDashSchemesBtn")?.addEventListener("click", openManagerSchemes);
document.getElementById("adminDashApplicantsBtn")?.addEventListener("click", openManagerSchemes);
document.getElementById("adminDashWorkerBtn")?.addEventListener("click", openWorkerEnter);

async function openSchemeApplicants(schemeId) {
  if (!state.auth.isAdmin) {
    openAdminAuthScreen("manager-schemes");
    return;
  }
  const res = await fetch(`/api/manager/schemes/${encodeURIComponent(schemeId)}/applicants`);
  const data = await readJsonSafe(res);
  if (!res.ok) return;

  state.activeApplicantScheme = data.scheme;
  state.schemeApplicants = data.applicants || [];

  const pending = state.schemeApplicants.filter((a) => a.status === "Pending").length;
  const approved = state.schemeApplicants.filter((a) => a.status === "Approved").length;
  const declined = state.schemeApplicants.filter((a) => a.status === "Declined").length;

  document.getElementById("schemeApplicantsTitle").textContent = data.scheme.schemeName;
  document.getElementById("schemeApplicantsSummary").textContent =
    `${pending} Pending • ${approved} Approved • ${declined} Declined (${state.schemeApplicants.length} total applications)`;

  const listEl = document.getElementById("schemeApplicantsList");
  if (state.schemeApplicants.length === 0) {
    listEl.innerHTML = `<div class="card"><p class="muted">No applicants have applied for this scheme yet.</p></div>`;
  } else {
    listEl.innerHTML = state.schemeApplicants
      .map((app) => {
        const prof = app.profileSnapshot || {};
        const badgeCls =
          app.status === "Approved"
            ? "status-eligible"
            : app.status === "Declined"
              ? "status-not-eligible"
              : "status-need-more-info";
        const verifiedCount = (app.verifiedDocuments || []).filter((d) => d.verified).length;
        const reqCount = (app.requiredDocuments || []).length;

        return `
          <article class="result-card">
            <div class="result-top">
              <div>
                <h2 style="margin:0;">${escapeHtml(prof.name || app.userId)}</h2>
                <div class="muted">
                  ${prof.age !== null && prof.age !== undefined ? `Age ${escapeHtml(prof.age)} • ` : ""}
                  ${prof.occupation ? `${escapeHtml(formatLabel(prof.occupation))} • ` : ""}
                  ${[prof.district, prof.state].filter(Boolean).map(escapeHtml).join(", ")}
                </div>
              </div>
              <span class="status-badge ${badgeCls}">${escapeHtml(app.status)}</span>
            </div>
            <div class="muted" style="margin-top:8px;">
              Documents OCR-verified: ${verifiedCount} / ${reqCount} • Updated: ${escapeHtml(new Date(app.updatedAt).toLocaleString())}
            </div>
            <div class="apply-card-footer">
              <span class="muted">Applicant ID: <code>${escapeHtml(app.userId)}</code></span>
              <button type="button" class="btn btn-mint btn-sm" data-review-app-id="${escapeHtml(app.id)}">Review Application</button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  showScreen("scheme-applicants", "manager");
}

function renderAdminRecheckEvaluation(ev) {
  if (!ev) {
    document.getElementById("adminRecheckSummary").textContent = "No evaluation snapshot yet.";
    document.getElementById("adminRecheckProofContainer").innerHTML = "";
    return;
  }
  const suffix = statusClassSuffix(ev.status);
  document.getElementById("adminRecheckSummary").innerHTML =
    `Deterministic solver result: <span class="status-badge status-${suffix}">${escapeHtml(ev.status)}</span>`;
  const proofsHtml = (ev.proofs || []).map(renderProofNode).join("");
  document.getElementById("adminRecheckProofContainer").innerHTML =
    `<ul class="proof-list">${proofsHtml}</ul>`;
}

function renderAdminApplicationReview(app) {
  state.activeAdminApplication = app;
  state.pendingAdminDecision = null;
  document.getElementById("adminReviewErrorBox").classList.add("hidden");
  document.getElementById("adminReviewSuccessBox").classList.add("hidden");
  document.getElementById("adminDecisionConfirmBox").classList.add("hidden");

  const prof = app.profileSnapshot || {};
  document.getElementById("adminReviewAppTitle").textContent =
    `Review: ${prof.name || app.userId}`;
  document.getElementById("adminReviewAppSubtitle").textContent =
    `${app.schemeName} • Submitted ${new Date(app.updatedAt).toLocaleString()}`;

  const badge = document.getElementById("adminReviewStatusBadge");
  badge.textContent = app.status;
  badge.className =
    "status-badge " +
    (app.status === "Approved"
      ? "status-eligible"
      : app.status === "Declined"
        ? "status-not-eligible"
        : "status-need-more-info");

  const profileRows = [
    ["Name", prof.name],
    ["Age", prof.age !== null && prof.age !== undefined ? `${prof.age} years` : null],
    ["Date of Birth", prof.dateOfBirth],
    ["Gender", prof.gender ? formatLabel(prof.gender) : null],
    ["State", prof.state],
    ["District", prof.district],
    ["Email", prof.email],
    ["Phone", prof.phone],
    ["Occupation", prof.occupation ? formatLabel(prof.occupation) : null],
    ["Annual Income", prof.annualIncome !== null && prof.annualIncome !== undefined ? `INR ${prof.annualIncome}` : null],
    ["Category", prof.category],
    ["Student", prof.student === true ? "Yes" : prof.student === false ? "No" : null],
    ["Disability", prof.disability === true ? "Yes" : prof.disability === false ? "No" : null],
    ["Land Owned", prof.landOwned !== null && prof.landOwned !== undefined ? `${prof.landOwned} acres` : null],
    ["Taxpayer", prof.taxpayer === true ? "Yes" : prof.taxpayer === false ? "No" : null],
    ["Aadhaar (last 4)", prof.aadhaarLast4],
    ["PAN (last 4)", prof.panLast4],
    ["Ration Card (last 4)", prof.rationCardLast4],
    ["ABHA (last 4)", prof.abhaLast4],
  ];

  document.getElementById("adminReviewProfileList").innerHTML = profileRows
    .map(
      ([label, val]) => `
      <div class="confirm-row">
        <dt>${escapeHtml(label)}</dt>
        <dd>${val !== null && val !== undefined && val !== "" ? escapeHtml(String(val)) : '<span class="confirm-missing">Not provided</span>'}</dd>
      </div>
    `
    )
    .join("");

  const checkedSet = new Set(app.checkedDocuments || []);
  const verifiedMap = new Map(
    (app.verifiedDocuments || []).map((v) => [v.documentName, v])
  );
  const reqDocs = app.requiredDocuments || [];

  document.getElementById("adminReviewDocsList").innerHTML =
    reqDocs.length === 0
      ? `<p class="muted">No required documents listed for this scheme.</p>`
      : reqDocs
          .map((doc) => {
            const ver = verifiedMap.get(doc);
            const checked = checkedSet.has(doc);
            const openDocLink =
              ver?.verified && ver.fileId
                ? `<a class="btn btn-light btn-sm" href="/api/manager/applications/${encodeURIComponent(app.id)}/documents/${encodeURIComponent(ver.fileId)}" target="_blank" rel="noopener">Open Document</a>`
                : "";
            return `
              <div class="doc-verify-row ${ver?.verified || checked ? "doc-row-ok" : "doc-row-fail"}">
                <div class="doc-verify-top">
                  <strong>${ver?.verified || checked ? "✓" : "○"} ${escapeHtml(doc)}</strong>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    ${openDocLink}
                    <span class="status-badge ${ver?.verified ? "status-eligible" : checked ? "status-need-more-info" : "status-not-eligible"}">
                      ${ver?.verified ? "OCR Verified" : checked ? "Checked" : "Missing / Not Uploaded"}
                    </span>
                  </div>
                </div>
                ${
                  ver
                    ? `<div class="doc-verify-status ok">File: <strong>${escapeHtml(ver.fileName)}</strong> — Detected: <em>${escapeHtml(ver.detectedType)}</em>${ver.ocrSummary ? ` • OCR: "${escapeHtml(ver.ocrSummary)}"` : ""}</div>`
                    : ""
                }
              </div>
            `;
          })
          .join("");

  renderAdminRecheckEvaluation(app.evaluationSnapshot);

  document.getElementById("adminDecisionReason").value = app.decisionReason || "";
  const preMissing = new Set(app.missingDocuments || []);
  document.getElementById("adminMissingDocsChecklist").innerHTML =
    reqDocs.length === 0
      ? `<p class="muted">No required documents.</p>`
      : reqDocs
          .map((doc, idx) => {
            const isMissingDefault =
              preMissing.size > 0 ? preMissing.has(doc) : !verifiedMap.has(doc) && !checkedSet.has(doc);
            return `
              <label class="checkbox-row" for="adminMissingDoc_${idx}">
                <input id="adminMissingDoc_${idx}" type="checkbox" data-missing-doc="${escapeHtml(doc)}" ${isMissingDefault ? "checked" : ""} />
                <span>${escapeHtml(doc)}</span>
              </label>
            `;
          })
          .join("");

  renderAdminEmailStatus(app);
}

function renderAdminEmailStatus(app) {
  const box = document.getElementById("adminEmailStatusBox");
  const retryRow = document.getElementById("adminEmailRetryRow");
  const emailInput = document.getElementById("adminRetryEmailInput");
  if (!box || !retryRow) return;

  const emailStatus = app.emailStatus;
  const applicantEmail = emailStatus?.recipientEmail || app.profileSnapshot?.email || "";
  if (emailInput) emailInput.value = applicantEmail;

  if (!emailStatus || (app.status === "Pending" && emailStatus.status !== "sent")) {
    box.className = "status-box";
    box.textContent = applicantEmail
      ? `Decision email will be sent to ${applicantEmail} via Admin Gmail when approved or declined.`
      : "Applicant profile has no email address yet.";
    retryRow.classList.add("hidden");
    return;
  }

  if (emailStatus.status === "sent") {
    box.className = "status-box status-ok";
    box.textContent = `Email sent via Gmail to ${emailStatus.recipientEmail}${emailStatus.senderEmail ? ` from ${emailStatus.senderEmail}` : ""} (Message ID: ${emailStatus.messageId || "ok"}).`;
    retryRow.classList.add("hidden");
  } else {
    box.className = "error-box";
    box.textContent = `Email failed (${emailStatus.attempts} attempt${emailStatus.attempts === 1 ? "" : "s"}): ${emailStatus.error || "Unknown error"}`;
    retryRow.classList.remove("hidden");
  }
}

async function refreshAdminGmailStatus() {
  if (!state.auth.isAdmin) return;
  const statusEl = document.getElementById("adminGmailStatusText");
  const connectBtn = document.getElementById("adminConnectGmailBtn");
  const disconnectBtn = document.getElementById("adminDisconnectGmailBtn");
  const hintEl = document.getElementById("adminGmailRedirectHint");
  const errBox = document.getElementById("adminGmailErrorBox");
  if (!statusEl) return;
  errBox?.classList.add("hidden");

  try {
    const res = await fetch("/api/manager/gmail/status");
    const data = await readJsonSafe(res);
    if (!res.ok) return;

    if (!data.configured) {
      statusEl.textContent =
        "Google OAuth client credentials are not set in .env yet (GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET).";
      connectBtn?.classList.add("hidden");
      disconnectBtn?.classList.add("hidden");
      if (hintEl) {
        hintEl.textContent = `Authorized redirect URI for Google Cloud Console: ${data.redirectUri}`;
        hintEl.classList.remove("hidden");
      }
      return;
    }

    if (hintEl) hintEl.classList.add("hidden");
    if (data.connected) {
      statusEl.textContent = `Connected Admin Gmail: ${data.connectedEmail || "Signed in"} (ready to send decision emails).`;
      connectBtn?.classList.add("hidden");
      disconnectBtn?.classList.remove("hidden");
    } else {
      statusEl.textContent =
        "Admin Gmail is not connected yet. Grant send permission so Approve/Decline decisions email applicants.";
      connectBtn?.classList.remove("hidden");
      disconnectBtn?.classList.add("hidden");
    }
  } catch {
    statusEl.textContent = "Could not check Gmail connection status.";
  }
}

document.getElementById("adminConnectGmailBtn")?.addEventListener("click", async () => {
  const errBox = document.getElementById("adminGmailErrorBox");
  errBox?.classList.add("hidden");
  try {
    const res = await fetch("/api/manager/gmail/connect");
    const data = await readJsonSafe(res);
    if (!res.ok || !data.authUrl) {
      if (errBox) {
        errBox.textContent = data.error || "Could not start Gmail OAuth.";
        errBox.classList.remove("hidden");
      }
      return;
    }
    window.location.href = data.authUrl;
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message || "Could not start Gmail OAuth.";
      errBox.classList.remove("hidden");
    }
  }
});

document.getElementById("adminDisconnectGmailBtn")?.addEventListener("click", async () => {
  await fetch("/api/manager/gmail/disconnect", { method: "POST" });
  await refreshAdminGmailStatus();
});

document.getElementById("adminRetryEmailBtn")?.addEventListener("click", async () => {
  if (!state.activeAdminApplication) return;
  const btn = document.getElementById("adminRetryEmailBtn");
  const errBox = document.getElementById("adminReviewErrorBox");
  const okBox = document.getElementById("adminReviewSuccessBox");
  const recipientEmail = document.getElementById("adminRetryEmailInput")?.value.trim() || "";
  errBox.classList.add("hidden");
  okBox.classList.add("hidden");
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/manager/applications/${encodeURIComponent(state.activeAdminApplication.id)}/retry-email`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientEmail }),
      }
    );
    const data = await readJsonSafe(res);
    if (!res.ok) {
      errBox.textContent = data.error || "Could not retry email.";
      errBox.classList.remove("hidden");
      return;
    }
    renderAdminApplicationReview(data.application);
    if (data.emailStatus?.status === "sent") {
      okBox.textContent = `Decision email sent to ${data.emailStatus.recipientEmail}.`;
      okBox.classList.remove("hidden");
    }
  } catch (err) {
    errBox.textContent = err.message || "Could not retry email.";
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
  }
});

async function openAdminApplicationReview(appId) {
  const res = await fetch(`/api/manager/applications/${encodeURIComponent(appId)}`);
  const data = await readJsonSafe(res);
  if (!res.ok || !data.application) return;
  renderAdminApplicationReview(data.application);
  showScreen("admin-review-app", "manager");
}

document.getElementById("applicantsBackSchemesBtn")?.addEventListener("click", openManagerSchemes);
document.getElementById("adminReviewBackBtn")?.addEventListener("click", () => {
  if (state.activeApplicantScheme) {
    openSchemeApplicants(state.activeApplicantScheme.id);
  } else {
    openManagerSchemes();
  }
});

document.getElementById("schemeApplicantsList")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-review-app-id]");
  if (!btn) return;
  openAdminApplicationReview(btn.dataset.reviewAppId);
});

document.getElementById("adminRecheckBtn")?.addEventListener("click", async () => {
  if (!state.activeAdminApplication) return;
  const btn = document.getElementById("adminRecheckBtn");
  const errBox = document.getElementById("adminReviewErrorBox");
  errBox.classList.add("hidden");
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/manager/applications/${encodeURIComponent(state.activeAdminApplication.id)}/recheck`,
      { method: "POST" }
    );
    const data = await readJsonSafe(res);
    if (!res.ok) {
      errBox.textContent = data.error || "Could not re-check eligibility.";
      errBox.classList.remove("hidden");
      return;
    }
    state.activeAdminApplication = data.application;
    renderAdminRecheckEvaluation(data.evaluation);
  } catch (err) {
    errBox.textContent = err.message || "Could not re-check eligibility.";
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
  }
});

function promptAdminDecisionConfirm(decision) {
  const errBox = document.getElementById("adminReviewErrorBox");
  const okBox = document.getElementById("adminReviewSuccessBox");
  errBox.classList.add("hidden");
  okBox.classList.add("hidden");

  const reason = document.getElementById("adminDecisionReason").value.trim();
  if (decision === "Declined" && !reason) {
    errBox.textContent = "Please enter a reason before declining this application.";
    errBox.classList.remove("hidden");
    return;
  }

  const missingDocuments =
    decision === "Declined"
      ? Array.from(
          document.querySelectorAll("#adminMissingDocsChecklist input[type='checkbox']:checked")
        ).map((el) => el.dataset.missingDoc)
      : [];

  state.pendingAdminDecision = { decision, reason, missingDocuments };

  const missingLine =
    missingDocuments.length > 0
      ? ` • Missing documents: ${missingDocuments.join(", ")}`
      : "";
  document.getElementById("adminDecisionConfirmSummary").textContent =
    `Decision: ${decision} (HaqDaar pre-check)${reason ? ` • Reason: ${reason}` : ""}${missingLine}`;
  document.getElementById("adminDecisionConfirmBox").classList.remove("hidden");
}

document.getElementById("decisionApproveBtn")?.addEventListener("click", () => {
  promptAdminDecisionConfirm("Approved");
});
document.getElementById("decisionDeclineBtn")?.addEventListener("click", () => {
  promptAdminDecisionConfirm("Declined");
});
document.getElementById("adminDecisionCancelConfirmBtn")?.addEventListener("click", () => {
  state.pendingAdminDecision = null;
  document.getElementById("adminDecisionConfirmBox").classList.add("hidden");
});

document.getElementById("adminDecisionSendBtn")?.addEventListener("click", async () => {
  if (!state.activeAdminApplication || !state.pendingAdminDecision) return;
  const sendBtn = document.getElementById("adminDecisionSendBtn");
  const errBox = document.getElementById("adminReviewErrorBox");
  errBox.classList.add("hidden");
  sendBtn.disabled = true;
  try {
    const res = await fetch(
      `/api/manager/applications/${encodeURIComponent(state.activeAdminApplication.id)}/decision`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.pendingAdminDecision),
      }
    );
    const data = await readJsonSafe(res);
    if (!res.ok) {
      errBox.textContent = data.error || "Could not save decision.";
      errBox.classList.remove("hidden");
      return;
    }
    renderAdminApplicationReview(data.application);
    const okBox = document.getElementById("adminReviewSuccessBox");
    const mailNote =
      data.emailStatus?.status === "sent"
        ? ` Email sent to ${data.emailStatus.recipientEmail}.`
        : " Email failed — see Section 5 below to retry.";
    okBox.textContent = `Decision saved: ${data.application.status} (HaqDaar pre-check).${mailNote}`;
    okBox.classList.remove("hidden");
    await refreshSharedData();
  } catch (err) {
    errBox.textContent = err.message || "Could not save decision.";
    errBox.classList.remove("hidden");
  } finally {
    sendBtn.disabled = false;
  }
});

document.getElementById("adminLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("adminLoginSubmitBtn");
  document.getElementById("authErrorBox").classList.add("hidden");
  btn.disabled = true;
  try {
    const username = document.getElementById("adminUsername").value.trim();
    const password = document.getElementById("adminPassword").value;
    const res = await fetch("/api/auth/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await readJsonSafe(res);
    if (!res.ok) {
      showAuthError(data.error || "Admin sign in failed.");
      return;
    }
    await refreshSharedData();

    const target = state.pendingTarget;
    state.pendingTarget = null;
    if (target === "manager-upload") {
      await openManagerUpload();
    } else if (target === "manager-schemes") {
      await openManagerSchemes();
    } else {
      showScreen("admin-dashboard", "manager");
      refreshAdminGmailStatus();
    }
  } catch (err) {
    showAuthError(err.message || "Admin sign in failed.");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("brandHomeBtn").addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("innerBrandHomeBtn")?.addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("innerHomeBtn")?.addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("innerSchemesBtn")?.addEventListener("click", openManagerSchemes);
document.getElementById("navHomeBtn")?.addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("navProblemBtn")?.addEventListener("click", () => {
  document.getElementById("problemSection")?.scrollIntoView({ behavior: "smooth" });
});
document.getElementById("heroLearnMoreBtn")?.addEventListener("click", () => {
  document.getElementById("problemSection")?.scrollIntoView({ behavior: "smooth" });
});
document.getElementById("footerCheckBtn")?.addEventListener("click", openWorkerEnter);
document.getElementById("navUploadBtn")?.addEventListener("click", openManagerUpload);
document.getElementById("navSchemesBtn")?.addEventListener("click", openManagerSchemes);
document.getElementById("startWorkerBtn").addEventListener("click", openWorkerEnter);
document.getElementById("heroCardWorkerBtn")?.addEventListener("click", openWorkerEnter);
document.getElementById("startManagerUploadBtn").addEventListener("click", openManagerUpload);
document.getElementById("viewSchemesBtn").addEventListener("click", openManagerSchemes);

// Worker events
document.getElementById("backToHomeBtn").addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("workerForm").addEventListener("submit", (e) => {
  e.preventDefault();
  readFormIntoState();
  renderConfirmScreen();
  showScreen("confirm", "worker");
});
document.getElementById("editDetailsBtn").addEventListener("click", () => showScreen("enter", "worker"));
document.getElementById("runCheckBtn").addEventListener("click", async () => {
  const btn = document.getElementById("runCheckBtn");
  btn.disabled = true;
  btn.textContent = "Checking...";
  try {
    const res = await fetch("/api/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: state.profile }),
    });
    const data = await res.json();
    state.evaluations = data.evaluations || [];
    renderResultsScreen();
    showScreen("results", "worker");
  } finally {
    btn.disabled = false;
    btn.textContent = "Check eligibility";
  }
});
document.getElementById("resultsAddInfoBtn").addEventListener("click", () => {
  renderDynamicFields();
  showScreen("enter", "worker");
});
document.getElementById("toNextStepsBtn").addEventListener("click", () => {
  renderNextStepsScreen();
  showScreen("next", "worker");
});
document.getElementById("backToResultsBtn").addEventListener("click", () => showScreen("results", "worker"));
document.getElementById("startNewCheckBtn").addEventListener("click", () => {
  resetCitizenSession();
  showScreen("home", "worker");
});

// Manager events
document.getElementById("uploadBackHomeBtn").addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("uploadToListBtn").addEventListener("click", openManagerSchemes);

document.getElementById("pdfUploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fileInput = document.getElementById("pdfFileInput");
  const errBox = document.getElementById("uploadErrorBox");
  const submitBtn = document.getElementById("uploadSubmitBtn");
  errBox.classList.add("hidden");

  const file = fileInput.files?.[0];
  if (!file) {
    errBox.textContent = "Please choose a PDF file.";
    errBox.classList.remove("hidden");
    return;
  }

  const formData = new FormData();
  formData.append("pdf", file);

  submitBtn.disabled = true;
  submitBtn.textContent = "Reading PDF with Gemini...";
  try {
    const res = await fetch("/api/manager/upload", {
      method: "POST",
      body: formData,
    });
    if (res.status === 401 || res.status === 403) {
      state.auth.isAdmin = false;
      openAdminAuthScreen("manager-upload");
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      errBox.textContent = data.error || "Failed to extract rules from PDF.";
      errBox.classList.remove("hidden");
      return;
    }
    state.activeScheme = data.draft;
    state.lastModelUsed = data.modelUsed;
    fileInput.value = "";
    await refreshSharedData();
    renderReviewScreen();
    showScreen("review", "manager");
  } catch (err) {
    errBox.textContent = err.message || "Network error during upload.";
    errBox.classList.remove("hidden");
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Extract rules with Gemini";
  }
});

document.getElementById("screen-review").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn || !state.activeScheme) return;

  const listKey = btn.dataset.list;
  const idx = Number(btn.dataset.index);
  const arr = state.activeScheme[listKey];
  if (!Array.isArray(arr) || !arr[idx]) return;

  if (btn.dataset.action === "remove-node") {
    arr.splice(idx, 1);
    renderReviewScreen();
  } else if (btn.dataset.action === "to-manual") {
    const node = arr[idx];
    const val = Array.isArray(node.value) ? node.value.join(", ") : String(node.value);
    arr[idx] = {
      kind: "manual_check",
      description: `Verify ${node.label || node.field} (${node.operator} ${val}${node.unit ? ` ${node.unit}` : ""})`,
      field: node.field,
      sourceQuote: node.sourceQuote,
      pageNumber: node.pageNumber,
    };
    renderReviewScreen();
  }
});

document.getElementById("applyJsonBtn").addEventListener("click", () => {
  const errBox = document.getElementById("reviewErrorBox");
  errBox.classList.add("hidden");
  try {
    const parsedRules = JSON.parse(document.getElementById("reviewRulesJson").value);
    const parsedExclusions = JSON.parse(document.getElementById("reviewExclusionsJson").value);
    if (!Array.isArray(parsedRules) || !Array.isArray(parsedExclusions)) {
      throw new Error("Rules and exclusions must both be JSON arrays.");
    }
    state.activeScheme.rules = parsedRules;
    state.activeScheme.exclusions = parsedExclusions;
    renderReviewScreen();
  } catch (err) {
    errBox.textContent = `Invalid JSON: ${err.message}`;
    errBox.classList.remove("hidden");
  }
});

document.getElementById("saveDraftBtn").addEventListener("click", async () => {
  await saveActiveSchemeDraft();
});

document.getElementById("goToApproveBtn").addEventListener("click", async () => {
  const ok = await saveActiveSchemeDraft();
  if (!ok) return;
  renderApproveScreen();
  showScreen("approve", "manager");
});

document.getElementById("deleteDraftBtn").addEventListener("click", async () => {
  if (!state.activeScheme) return;
  await fetch(`/api/manager/schemes/${encodeURIComponent(state.activeScheme.id)}`, {
    method: "DELETE",
  });
  state.activeScheme = null;
  await refreshSharedData();
  showScreen("schemes", "manager");
});

document.getElementById("reviewBackBtn").addEventListener("click", async () => {
  await refreshSharedData();
  showScreen("schemes", "manager");
});

document.getElementById("approveBackReviewBtn").addEventListener("click", () => {
  renderReviewScreen();
  showScreen("review", "manager");
});

document.getElementById("confirmApproveBtn").addEventListener("click", async () => {
  const errBox = document.getElementById("approveErrorBox");
  errBox.classList.add("hidden");
  if (!document.getElementById("approveConfirmCheckbox").checked) {
    errBox.textContent = "Please tick the confirmation checkbox before approving.";
    errBox.classList.remove("hidden");
    return;
  }
  if (!state.activeScheme) return;

  const res = await fetch(
    `/api/manager/schemes/${encodeURIComponent(state.activeScheme.id)}/approve`,
    { method: "POST" }
  );
  const data = await res.json();
  if (!res.ok) {
    errBox.textContent = data.error || "Could not approve scheme.";
    errBox.classList.remove("hidden");
    return;
  }
  state.activeScheme = data.scheme;
  await refreshSharedData();
  showScreen("schemes", "manager");
});

document.getElementById("schemesBackHomeBtn").addEventListener("click", () => showScreen("home", "worker"));
document.getElementById("schemesUploadBtn").addEventListener("click", () => {
  document.getElementById("uploadErrorBox").classList.add("hidden");
  showScreen("upload", "manager");
  refreshGeminiStatus();
});

document.getElementById("fetchLiveSchemesBtn")?.addEventListener("click", async () => {
  const btn = document.getElementById("fetchLiveSchemesBtn");
  const statusEl = document.getElementById("liveFetchStatus");
  const errBox = document.getElementById("liveFetchErrorBox");
  const category = document.getElementById("liveFetchCategory").value;

  errBox.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "Searching official portals...";
  statusEl.textContent = "Running real-time Google Search grounding with Gemini...";
  try {
    const res = await fetch("/api/manager/fetch-live-schemes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, count: 8 }),
    });
    const data = await readJsonSafe(res);
    if (!res.ok) {
      errBox.textContent = data.error || "Could not fetch live schemes.";
      errBox.classList.remove("hidden");
      return;
    }
    statusEl.textContent = `Added ${data.added.length} new real scheme draft(s) via ${data.modelUsed} (${data.skippedDuplicates} duplicates skipped). Review and approve below.`;
    state.schemeFilter = "draft";
    document.querySelectorAll("button[data-scheme-filter]").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.schemeFilter === "draft");
    });
    await refreshSharedData();
  } catch (err) {
    errBox.textContent = err.message || "Could not fetch live schemes.";
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Fetch 8 Live Schemes";
  }
});

document.getElementById("approveAllDraftsBtn")?.addEventListener("click", async () => {
  const btn = document.getElementById("approveAllDraftsBtn");
  btn.disabled = true;
  try {
    const res = await fetch("/api/manager/schemes/approve-all-drafts", {
      method: "POST",
    });
    const data = await readJsonSafe(res);
    if (res.ok) {
      document.getElementById("liveFetchStatus").textContent =
        `Approved ${data.approvedCount} draft scheme(s). Total live approved schemes: ${data.totalApproved}.`;
      state.schemeFilter = "all";
      document.querySelectorAll("button[data-scheme-filter]").forEach((tab) => {
        tab.classList.toggle("active", tab.dataset.schemeFilter === "all");
      });
      await refreshSharedData();
    }
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("schemesSearchInput")?.addEventListener("input", (e) => {
  state.schemeSearch = e.target.value;
  renderSchemesListScreen();
});

document.addEventListener("click", (e) => {
  const tab = e.target.closest("button[data-scheme-filter]");
  if (!tab) return;
  state.schemeFilter = tab.dataset.schemeFilter;
  document.querySelectorAll("button[data-scheme-filter]").forEach((el) => {
    el.classList.toggle("active", el === tab);
  });
  renderSchemesListScreen();
});

document.getElementById("schemesListContainer").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-scheme-action]");
  if (!btn) return;
  const action = btn.dataset.schemeAction;
  const id = btn.dataset.id;
  const target = state.schemes.find((s) => s.id === id);
  if (!target) return;

  if (action === "applicants") {
    await openSchemeApplicants(id);
  } else if (action === "review") {
    state.activeScheme = structuredClone(target);
    state.lastModelUsed = null;
    renderReviewScreen();
    showScreen("review", "manager");
  } else if (action === "approve-flow") {
    state.activeScheme = structuredClone(target);
    renderApproveScreen();
    showScreen("approve", "manager");
  } else if (action === "unapprove") {
    await fetch(`/api/manager/schemes/${encodeURIComponent(id)}/unapprove`, { method: "POST" });
    await refreshSharedData();
  } else if (action === "delete") {
    await fetch(`/api/manager/schemes/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshSharedData();
  }
});

function setLanguage(lang) {
  if (!TRANSLATIONS[lang]) return;
  state.lang = lang;
  localStorage.setItem("haqdaar_lang", lang);
  applyTranslations();
  renderAuthStatus();
  renderDynamicFields();
  if (state.screen === "results") {
    document.getElementById("resultsList").innerHTML = renderEvaluationCardsHtml(state.evaluations);
  }
  if (state.screen === "eligible") {
    openEligibleSchemesFromProfile().catch(() => {});
  }
  if (state.screen === "applications") {
    renderMyApplicationsList(state.userApplications);
  }
  if (state.screen === "apply") {
    renderApplyDocumentsChecklist();
  }
  if (state.screen === "notifications") {
    renderNotificationsList(state.notifications);
  }
}

for (const id of ["langSelect", "innerLangSelect"]) {
  document.getElementById(id)?.addEventListener("change", (e) => {
    setLanguage(e.target.value);
  });
}

function applyVoiceFieldsToUserProfile(fields) {
  const setVal = (id, val) => {
    if (val === undefined || val === null || val === "") return;
    const el = document.getElementById(id);
    if (el) el.value = String(val);
  };
  const setBool = (id, val) => {
    if (typeof val !== "boolean") return;
    const el = document.getElementById(id);
    if (el) el.value = val ? "true" : "false";
  };

  setVal("profName", fields.name);
  setVal("profGender", fields.gender);
  setVal("profDob", fields.dateOfBirth);
  setVal("profAge", fields.age);
  setVal("profState", fields.state);
  setVal("profDistrict", fields.district);
  setVal("profOccupation", fields.occupation);
  setVal("profIncome", fields.annualIncome);
  setVal("profCategory", fields.category);
  setVal("profLand", fields.landOwned);
  setBool("profStudent", fields.student);
  setBool("profDisability", fields.disability);
  setBool("profTaxpayer", fields.taxpayer);
}

function applyVoiceFieldsToWorkerForm(fields) {
  if (fields.name) {
    state.citizenName = fields.name;
    const nameInput = document.getElementById("citizenName");
    if (nameInput) nameInput.value = fields.name;
  }
  const map = {
    age: fields.age,
    gender: fields.gender,
    state: fields.state,
    district: fields.district,
    occupation: fields.occupation,
    annual_household_income: fields.annualIncome,
    category: fields.category,
    is_student: fields.student,
    has_disability: fields.disability,
    land_acres: fields.landOwned,
    is_income_tax_payer: fields.taxpayer,
    has_bpl_card: fields.hasBplCard,
    has_antyodaya_card: fields.hasAntyodayaCard,
  };
  for (const [k, v] of Object.entries(map)) {
    if (v !== undefined && v !== null && v !== "") {
      state.profile[k] = v;
    }
  }
  renderDynamicFields();
}

function wireVoiceAssistant({ prefix, onApplyFields }) {
  const micBtn = document.getElementById(`${prefix}VoiceBtn`);
  const textInput = document.getElementById(`${prefix}VoiceTextInput`);
  const textBtn = document.getElementById(`${prefix}VoiceTextBtn`);
  const statusEl = document.getElementById(`${prefix}VoiceStatus`);
  if (!micBtn || !statusEl) return;

  let recorder = null;
  let chunks = [];
  let activeStream = null;

  const setStatus = (msg, isError = false) => {
    statusEl.textContent = msg;
    statusEl.className = isError ? "error-box" : "status-box";
    statusEl.classList.remove("hidden");
  };

  const sendVoicePayload = async ({ audioBlob, transcriptText }) => {
    micBtn.disabled = true;
    if (textBtn) textBtn.disabled = true;
    setStatus(t("voice_processing"));
    try {
      let res;
      if (audioBlob) {
        const fd = new FormData();
        fd.append("language", state.lang);
        fd.append("audio", audioBlob, "voice.webm");
        res = await fetch("/api/voice/extract", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/voice/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transcriptText, language: state.lang }),
        });
      }
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setStatus(data.error || "Voice extraction failed.", true);
        return;
      }
      if (!data.heardSpeech) {
        setStatus(data.summaryMessage || "No clear speech detected.", true);
        return;
      }
      onApplyFields(data.fields || {});
      const transcriptPart = data.transcript ? `Heard: "${data.transcript}". ` : "";
      setStatus(`${transcriptPart}${data.summaryMessage}`);
      statusEl.className = "status-box status-ok";
    } catch (err) {
      setStatus(err.message || "Could not process voice input.", true);
    } finally {
      micBtn.disabled = false;
      if (textBtn) textBtn.disabled = false;
    }
  };

  const setMicVisual = (recording) => {
    const micSvg = micBtn.querySelector(".voice-icon-mic");
    const stopSvg = micBtn.querySelector(".voice-icon-stop");
    micBtn.classList.toggle("btn-recording", recording);
    micBtn.setAttribute("aria-pressed", recording ? "true" : "false");
    micBtn.setAttribute("aria-label", recording ? t("voice_btn_stop") : t("voice_btn_start"));
    micBtn.title = recording ? t("voice_btn_stop") : t("voice_btn_start");
    micSvg?.classList.toggle("hidden", recording);
    stopSvg?.classList.toggle("hidden", !recording);
  };

  micBtn.addEventListener("click", async () => {
    if (recorder && recorder.state === "recording") {
      recorder.stop();
      setMicVisual(false);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setStatus(
        "Microphone recording is unavailable in this browser. Type your spoken details in the box below.",
        true
      );
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      recorder = new MediaRecorder(activeStream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        activeStream?.getTracks().forEach((track) => track.stop());
        activeStream = null;
        const blob = new Blob(chunks, { type: recorder?.mimeType || "audio/webm" });
        sendVoicePayload({ audioBlob: blob });
      };
      recorder.start();
      setMicVisual(true);
      setStatus(t("voice_listening"));
    } catch (err) {
      setMicVisual(false);
      setStatus(
        `Microphone access denied or unavailable (${err.message || "check browser permissions"}). You can type your details in the box beside the mic.`,
        true
      );
    }
  });

  textInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      textBtn?.click();
    }
  });

  textBtn?.addEventListener("click", () => {
    const val = textInput?.value.trim() || "";
    if (!val) {
      setStatus("Please type or paste a spoken sentence first.", true);
      return;
    }
    sendVoicePayload({ transcriptText: val });
  });
}

wireVoiceAssistant({ prefix: "profile", onApplyFields: applyVoiceFieldsToUserProfile });
wireVoiceAssistant({ prefix: "worker", onApplyFields: applyVoiceFieldsToWorkerForm });

applyTranslations();

refreshSharedData()
  .then(() => {
    renderDynamicFields();
    const params = new URLSearchParams(window.location.search);
    const gmailState = params.get("gmail");
    const gmailErr = params.get("gmail_error");
    if ((gmailState || gmailErr) && state.auth.isAdmin) {
      showScreen("admin-dashboard", "manager");
      refreshAdminGmailStatus();
      if (gmailErr) {
        const box = document.getElementById("adminGmailErrorBox");
        if (box) {
          box.textContent = `Gmail connection error: ${gmailErr}`;
          box.classList.remove("hidden");
        }
      }
      window.history.replaceState({}, "", window.location.pathname);
    }
  })
  .catch((err) => {
    console.error("Failed to load initial data", err);
  });
