import {
  evaluateApprovedSchemes,
  evaluateScheme,
  extractRequiredFields,
} from "./lib/solver.js";
import { SAMPLE_SCHEMES } from "./lib/sampleSchemes.js";
import {
  createEmptyUserProfile,
  validateUserProfileInput,
  userProfileToSolverProfile,
} from "./lib/profileValidator.js";

const STORAGE_KEY = "haqdaar_pages_state_v1";
const realFetch = window.fetch.bind(window);
const memoryDocUrls = new Map();

function uid(prefix = "id") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

let seedSchemesPromise = null;
async function loadSeedSchemes() {
  if (!seedSchemesPromise) {
    seedSchemesPromise = realFetch("./seed/real-schemes.json")
      .then((res) => (res.ok ? res.json() : []))
      .catch(() => []);
  }
  return seedSchemesPromise;
}

function createInitialState(seedSchemes) {
  const seen = new Set(SAMPLE_SCHEMES.map((s) => s.id));
  const combined = [...structuredClone(SAMPLE_SCHEMES)];
  for (const s of seedSchemes || []) {
    if (s && s.id && !seen.has(s.id)) {
      seen.add(s.id);
      combined.push(s);
    }
  }
  return {
    version: 1,
    schemes: combined,
    profiles: {},
    verifications: {},
    applications: [],
    notifications: [],
    users: [],
    session: {
      isAdmin: false,
      adminUsername: null,
      userId: "guest-browser",
      loggedInUserId: null,
    },
  };
}

let appState = null;
async function getState() {
  if (appState) return appState;
  const seed = await loadSeedSchemes();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.schemes)) {
        appState = parsed;
        if (!appState.session) {
          appState.session = {
            isAdmin: false,
            adminUsername: null,
            userId: "guest-browser",
            loggedInUserId: null,
          };
        }
        return appState;
      }
    }
  } catch {
    // Ignore corrupt localStorage and recreate clean demo state
  }
  appState = createInitialState(seed);
  saveState();
  return appState;
}

function saveState() {
  if (!appState) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  } catch {
    // Quota exceeded if large files were attached; keep state in memory
  }
}

function getEffectiveUserId(state) {
  return state.session.loggedInUserId || state.session.userId || "guest-browser";
}

function computeApplicantCounts(state) {
  const counts = {};
  for (const app of state.applications) {
    if (!counts[app.schemeId]) {
      counts[app.schemeId] = { pending: 0, approved: 0, declined: 0, total: 0 };
    }
    const c = counts[app.schemeId];
    c.total += 1;
    if (app.status === "Pending") c.pending += 1;
    else if (app.status === "Approved") c.approved += 1;
    else if (app.status === "Declined") c.declined += 1;
  }
  return counts;
}

function isOptionalDocument(docName) {
  return /\(\s*if applicable\s*\)|\(\s*optional\s*\)/i.test(String(docName || ""));
}

const MISMATCH_KEYWORDS = [
  "electricity",
  "water_bill",
  "grocery",
  "recipe",
  "selfie",
  "meme",
  "wallpaper",
  "movie",
  "song",
  "random",
  "mismatch",
  "wrong",
];

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    if (!file || file.size > 450 * 1024) {
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function parseVoiceTranscript(text) {
  const raw = String(text || "").trim();
  if (!raw) return {};
  const lower = raw.toLowerCase();
  const fields = {};

  const nameMatch =
    raw.match(/\b(?:i am|my name is|name is|this is)\s+([A-Za-z][A-Za-z\s]{1,30}?)(?=,|\.|age|from|income|\d|$)/i) ||
    raw.match(/(?:నా పేరు|मेरा नाम)\s+([^\s,।.]{2,30})/i);
  if (nameMatch?.[1]) {
    fields.name = nameMatch[1].trim();
  }

  const ageMatch =
    lower.match(/\b(?:age|aged)\s*(?:is|:)?\s*(\d{1,3})\b/) ||
    lower.match(/\b(\d{1,3})\s*(?:years old|yrs old|years|yr|సంవత్సరాలు|साल)\b/) ||
    raw.match(/,\s*(\d{1,3})\s*,/);
  if (ageMatch?.[1]) {
    const age = Number(ageMatch[1]);
    if (age >= 0 && age <= 125) fields.age = age;
  }

  if (/\b(female|woman|girl|महिला|स्त्री|మహిళ)\b/i.test(raw)) fields.gender = "female";
  else if (/\b(male|man|boy|पुरुष|పురుషుడు)\b/i.test(raw)) fields.gender = "male";

  if (/\b(student|studying|college|school|vidyarthi|విద్యార్థి|छात्र|छात्रा)\b/i.test(raw)) {
    fields.occupation = "student";
    fields.student = true;
  } else if (/\b(farmer|agriculture|kisan|రైతు|किसान)\b/i.test(raw)) {
    fields.occupation = "farmer";
  } else if (/\b(worker|labour|labor|mazdoor|కూలీ|मजदूर|artisan)\b/i.test(raw)) {
    fields.occupation = "worker";
  } else if (/\b(retired|pensioner|senior|పెన్షన్|पेंशन)\b/i.test(raw)) {
    fields.occupation = "senior_citizen";
  } else if (/\b(business|self-employed|vendor|artisan|entrepreneur)\b/i.test(raw)) {
    fields.occupation = "self_employed";
  }

  const incomeLakh = lower.match(/\b(\d+(?:\.\d+)?)\s*(?:lakh|lakhs|lac|lpa)\b/);
  const incomePlain = lower.match(/\b(?:income|earning|salary|rupees|rs|inr)\s*(?:is|of|:)?\s*(\d[\d,]{2,8})\b/);
  if (incomeLakh?.[1]) {
    fields.annualIncome = Math.round(Number(incomeLakh[1]) * 100000);
  } else if (incomePlain?.[1]) {
    fields.annualIncome = Number(incomePlain[1].replace(/,/g, ""));
  }

  const states = [
    "Telangana",
    "Andhra Pradesh",
    "Maharashtra",
    "Karnataka",
    "Tamil Nadu",
    "Kerala",
    "Uttar Pradesh",
    "Bihar",
    "Rajasthan",
    "Gujarat",
    "West Bengal",
    "Odisha",
    "Madhya Pradesh",
    "Punjab",
    "Haryana",
    "Delhi",
    "Assam",
    "Jharkhand",
  ];
  for (const st of states) {
    if (lower.includes(st.toLowerCase())) {
      fields.state = st;
      break;
    }
  }
  if (!fields.state) {
    if (/తెలంగాణ|तेलंगाना/.test(raw)) fields.state = "Telangana";
    else if (/ఆంధ్ర|आंध्र/.test(raw)) fields.state = "Andhra Pradesh";
  }

  if (/\bsc\b|scheduled caste/i.test(raw)) fields.category = "SC";
  else if (/\bst\b|scheduled tribe/i.test(raw)) fields.category = "ST";
  else if (/\bobc\b/i.test(raw)) fields.category = "OBC";
  else if (/\bews\b/i.test(raw)) fields.category = "EWS";
  else if (/\bgeneral\b/i.test(raw)) fields.category = "General";

  if (/\b(disabled|disability|divyang|handicapped|pwd)\b/i.test(raw)) fields.disability = true;
  if (/\bbpl\b|below poverty/i.test(raw)) fields.hasBplCard = true;

  return fields;
}

async function handleApi(urlPath, method, init = {}) {
  const state = await getState();
  const [pathname, queryStr = ""] = urlPath.split("?");
  const params = new URLSearchParams(queryStr);
  const readJsonBody = async () => {
    if (!init.body) return {};
    if (typeof init.body === "string") {
      return JSON.parse(init.body || "{}");
    }
    return {};
  };

  // --- AUTH ---
  if (pathname === "/api/auth/session" && method === "GET") {
    const loggedInUser = state.session.loggedInUserId
      ? state.users.find((u) => u.id === state.session.loggedInUserId) || null
      : null;
    return jsonResponse({
      isAdmin: Boolean(state.session.isAdmin),
      adminUsername: state.session.isAdmin ? state.session.adminUsername : null,
      isUser: Boolean(loggedInUser),
      user: loggedInUser
        ? {
            id: loggedInUser.id,
            username: loggedInUser.username,
            displayName: loggedInUser.displayName,
            email: loggedInUser.email,
          }
        : null,
    });
  }

  if (pathname === "/api/auth/admin/login" && method === "POST") {
    const body = await readJsonBody();
    const u = String(body.username || "").trim();
    const p = String(body.password || "");
    if (u === "admin" && p === "admin123") {
      state.session.isAdmin = true;
      state.session.adminUsername = "admin";
      saveState();
      return jsonResponse({ ok: true, isAdmin: true, adminUsername: "admin" });
    }
    return jsonResponse({ error: "Invalid admin username or password." }, 401);
  }

  if (pathname === "/api/auth/admin/logout" && method === "POST") {
    state.session.isAdmin = false;
    state.session.adminUsername = null;
    saveState();
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/auth/user/register" && method === "POST") {
    const body = await readJsonBody();
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (username.length < 3 || password.length < 4) {
      return jsonResponse({ error: "Username (3+ chars) and password (4+ chars) are required." }, 400);
    }
    if (state.users.some((u) => u.username === username)) {
      return jsonResponse({ error: "Username is already registered." }, 409);
    }
    const user = {
      id: uid("user"),
      username,
      password,
      displayName: String(body.displayName || username).trim(),
      email: String(body.email || "").trim().toLowerCase(),
    };
    state.users.push(user);
    state.session.loggedInUserId = user.id;
    saveState();
    return jsonResponse({ ok: true, user: { id: user.id, username: user.username, displayName: user.displayName, email: user.email } });
  }

  if (pathname === "/api/auth/user/login" && method === "POST") {
    const body = await readJsonBody();
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = state.users.find((u) => u.username === username && u.password === password);
    if (!user) {
      return jsonResponse({ error: "Invalid username or password." }, 401);
    }
    state.session.loggedInUserId = user.id;
    saveState();
    return jsonResponse({ ok: true, user: { id: user.id, username: user.username, displayName: user.displayName, email: user.email } });
  }

  if (pathname === "/api/auth/user/logout" && method === "POST") {
    state.session.loggedInUserId = null;
    saveState();
    return jsonResponse({ ok: true });
  }

  // --- PUBLIC SUMMARY & WORKER ---
  if (pathname === "/api/public/summary" && method === "GET") {
    const approved = state.schemes.filter((s) => s.approved);
    return jsonResponse({
      totalSchemeCount: state.schemes.length,
      approvedSchemeCount: approved.length,
      hasSampleSchemes: approved.some((s) => s.isSample),
    });
  }

  if (pathname === "/api/worker/fields" && method === "GET") {
    const approved = state.schemes.filter((s) => s.approved);
    const fields = extractRequiredFields(approved);
    return jsonResponse({
      approvedSchemeCount: approved.length,
      hasSampleSchemes: approved.some((s) => s.isSample),
      fields,
    });
  }

  if (pathname === "/api/evaluate" && method === "POST") {
    const body = await readJsonBody();
    const evaluations = evaluateApprovedSchemes(state.schemes, body.profile || {});
    return jsonResponse({ evaluations });
  }

  // --- MANAGER / ADMIN ---
  if (pathname === "/api/manager/status" && method === "GET") {
    return jsonResponse({
      configured: false,
      staticPagesMode: true,
      error: "Running in GitHub Pages static demo mode: fixed TypeScript solver, 5 approved + 60 seeded scheme drafts, citizen pre-check, document verification & admin review run live in your browser. Server-side Gemini PDF upload requires the Node.js / Cloud Run server.",
    });
  }

  if (pathname === "/api/manager/schemes" && method === "GET") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const counts = computeApplicantCounts(state);
    return jsonResponse({
      schemes: state.schemes.map((s) => ({
        ...s,
        applicantCounts: counts[s.id] || { pending: 0, approved: 0, declined: 0, total: 0 },
      })),
    });
  }

  if (pathname === "/api/manager/schemes/approve-all-drafts" && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    let approvedCount = 0;
    const now = new Date().toISOString();
    for (const s of state.schemes) {
      if (!s.approved) {
        s.approved = true;
        s.approvedAt = now;
        approvedCount += 1;
      }
    }
    saveState();
    return jsonResponse({
      approvedCount,
      totalApproved: state.schemes.filter((s) => s.approved).length,
    });
  }

  if (pathname === "/api/manager/fetch-live-schemes" && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const seed = await loadSeedSchemes();
    const existingIds = new Set(state.schemes.map((s) => s.id));
    const added = [];
    for (const s of seed) {
      if (!existingIds.has(s.id) && added.length < 8) {
        state.schemes.push(structuredClone(s));
        added.push(s);
      }
    }
    saveState();
    return jsonResponse({
      added,
      skippedDuplicates: Math.max(0, seed.length - added.length),
      modelUsed: "pre-seeded real-schemes catalog (GitHub Pages mode)",
    });
  }

  if (pathname === "/api/manager/upload" && method === "POST") {
    return jsonResponse(
      {
        error:
          "Live PDF extraction calls the server-side Gemini API (GEMINI_API_KEY), which cannot be exposed in static GitHub Pages hosting. Run the Node.js server locally (`npm start`) or deploy on Cloud Run to upload new PDFs—all 60 seeded Indian scheme drafts are ready to review & approve below.",
      },
      503
    );
  }

  let m;
  if ((m = pathname.match(/^\/api\/manager\/schemes\/([^/]+)\/approve$/)) && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const s = state.schemes.find((x) => x.id === decodeURIComponent(m[1]));
    if (!s) return jsonResponse({ error: "Scheme not found." }, 404);
    s.approved = true;
    s.approvedAt = new Date().toISOString();
    saveState();
    return jsonResponse({ scheme: s });
  }

  if ((m = pathname.match(/^\/api\/manager\/schemes\/([^/]+)\/unapprove$/)) && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const s = state.schemes.find((x) => x.id === decodeURIComponent(m[1]));
    if (!s) return jsonResponse({ error: "Scheme not found." }, 404);
    s.approved = false;
    saveState();
    return jsonResponse({ scheme: s });
  }

  if ((m = pathname.match(/^\/api\/manager\/schemes\/([^/]+)\/applicants$/)) && method === "GET") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const schemeId = decodeURIComponent(m[1]);
    const scheme = state.schemes.find((s) => s.id === schemeId);
    if (!scheme) return jsonResponse({ error: "Scheme not found." }, 404);
    const applicants = state.applications
      .filter((a) => a.schemeId === schemeId)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return jsonResponse({ scheme, applicants });
  }

  if ((m = pathname.match(/^\/api\/manager\/schemes\/([^/]+)$/)) && method === "PUT") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const id = decodeURIComponent(m[1]);
    const idx = state.schemes.findIndex((s) => s.id === id);
    if (idx === -1) return jsonResponse({ error: "Scheme not found." }, 404);
    const body = await readJsonBody();
    state.schemes[idx] = { ...state.schemes[idx], ...body, id };
    saveState();
    return jsonResponse({ scheme: state.schemes[idx] });
  }

  if ((m = pathname.match(/^\/api\/manager\/schemes\/([^/]+)$/)) && method === "DELETE") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const id = decodeURIComponent(m[1]);
    state.schemes = state.schemes.filter((s) => s.id !== id);
    saveState();
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/manager/gmail/status" && method === "GET") {
    return jsonResponse({
      configured: false,
      connected: false,
      redirectUri: `${window.location.origin}/api/manager/gmail/callback`,
    });
  }

  if (pathname === "/api/manager/gmail/connect" && method === "GET") {
    return jsonResponse({ error: "Gmail OAuth requires the Node.js / Cloud Run backend." }, 503);
  }

  if (pathname === "/api/manager/gmail/disconnect" && method === "POST") {
    return jsonResponse({ ok: true });
  }

  if ((m = pathname.match(/^\/api\/manager\/applications\/([^/]+)\/recheck$/)) && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const app = state.applications.find((a) => a.id === decodeURIComponent(m[1]));
    if (!app) return jsonResponse({ error: "Application not found." }, 404);
    const scheme = state.schemes.find((s) => s.id === app.schemeId);
    if (!scheme) return jsonResponse({ error: "Scheme not found." }, 404);
    const evaluation = evaluateScheme(scheme, userProfileToSolverProfile(app.profileSnapshot));
    app.evaluationSnapshot = evaluation;
    app.updatedAt = new Date().toISOString();
    saveState();
    return jsonResponse({ application: app, evaluation });
  }

  if ((m = pathname.match(/^\/api\/manager\/applications\/([^/]+)\/decision$/)) && method === "POST") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const app = state.applications.find((a) => a.id === decodeURIComponent(m[1]));
    if (!app) return jsonResponse({ error: "Application not found." }, 404);
    const body = await readJsonBody();
    const decision = body.decision;
    if (decision !== "Approved" && decision !== "Declined") {
      return jsonResponse({ error: "Decision must be Approved or Declined." }, 400);
    }
    const reason = String(body.reason || "").trim();
    if (decision === "Declined" && !reason) {
      return jsonResponse({ error: "Please provide a reason when declining." }, 400);
    }
    const missingDocuments = Array.isArray(body.missingDocuments) ? body.missingDocuments : [];
    const now = new Date().toISOString();
    app.status = decision;
    app.decisionReason = reason;
    app.missingDocuments = decision === "Declined" ? missingDocuments : [];
    app.updatedAt = now;
    app.decidedBy = state.session.adminUsername || "admin";
    const recipientEmail = app.profileSnapshot?.email || "";
    app.emailStatus = {
      status: "failed",
      attempts: 1,
      recipientEmail,
      error: "Gmail OAuth runs on the Node.js / Cloud Run backend (in-app notification delivered).",
    };

    const scheme = state.schemes.find((s) => s.id === app.schemeId);
    state.notifications.unshift({
      id: uid("notif"),
      userId: app.userId,
      applicationId: app.id,
      schemeId: app.schemeId,
      schemeName: app.schemeName,
      decision,
      reason,
      missingDocuments: app.missingDocuments,
      nextStep:
        decision === "Approved"
          ? scheme?.howToApply || "Proceed to the official department desk with your HaqDaar pre-check."
          : "Fix the noted issues / upload missing documents and click Reapply.",
      read: false,
      createdAt: now,
    });

    saveState();
    return jsonResponse({ application: app, emailStatus: app.emailStatus });
  }

  if ((m = pathname.match(/^\/api\/manager\/applications\/([^/]+)\/retry-email$/)) && method === "POST") {
    const app = state.applications.find((a) => a.id === decodeURIComponent(m[1]));
    if (!app) return jsonResponse({ error: "Application not found." }, 404);
    return jsonResponse(
      { error: "Gmail API email sending requires the Node.js / Cloud Run backend." },
      503
    );
  }

  if ((m = pathname.match(/^\/api\/manager\/applications\/([^/]+)$/)) && method === "GET") {
    if (!state.session.isAdmin) return jsonResponse({ error: "Admin login required." }, 401);
    const app = state.applications.find((a) => a.id === decodeURIComponent(m[1]));
    if (!app) return jsonResponse({ error: "Application not found." }, 404);
    return jsonResponse({ application: app });
  }

  // --- USER ---
  if (pathname === "/api/user/profile") {
    const userId = getEffectiveUserId(state);
    if (method === "GET") {
      const profile = state.profiles[userId] || createEmptyUserProfile(userId);
      return jsonResponse({ profile });
    }
    if (method === "PUT") {
      try {
        const body = await readJsonBody();
        const validated = validateUserProfileInput(userId, body);
        state.profiles[userId] = validated;
        saveState();
        return jsonResponse({ profile: validated });
      } catch (err) {
        return jsonResponse({ error: err.message || "Invalid profile." }, 400);
      }
    }
    if (method === "DELETE") {
      delete state.profiles[userId];
      saveState();
      return jsonResponse({ ok: true });
    }
  }

  if (pathname === "/api/user/eligible-schemes" && method === "GET") {
    const userId = getEffectiveUserId(state);
    const profile = state.profiles[userId] || createEmptyUserProfile(userId);
    const evaluations = evaluateApprovedSchemes(state.schemes, userProfileToSolverProfile(profile));
    const applications = state.applications.filter((a) => a.userId === userId);
    return jsonResponse({ profile, evaluations, applications });
  }

  if (pathname === "/api/user/document-verifications" && method === "GET") {
    const userId = getEffectiveUserId(state);
    const schemeId = params.get("schemeId") || "";
    const list = Object.values(state.verifications[userId]?.[schemeId] || {});
    return jsonResponse({ verifications: list });
  }

  if (pathname === "/api/user/verify-document" && method === "POST") {
    const userId = getEffectiveUserId(state);
    const fd = init.body;
    if (!(fd instanceof FormData)) {
      return jsonResponse({ ok: false, error: "Multipart form upload required." }, 400);
    }
    const schemeId = String(fd.get("schemeId") || "");
    const documentName = String(fd.get("documentName") || "");
    const file = fd.get("file");
    if (!schemeId || !documentName || !(file instanceof File)) {
      return jsonResponse({ ok: false, error: "Missing schemeId, documentName, or file." }, 400);
    }

    const lowerFile = file.name.toLowerCase();
    const isMismatchName = MISMATCH_KEYWORDS.some((kw) => lowerFile.includes(kw));
    if (isMismatchName) {
      return jsonResponse(
        {
          ok: false,
          error: `Upload failed: "${file.name}" appears unrelated to "${documentName}". Please upload a valid ${documentName} PDF or image.`,
        },
        422
      );
    }

    const fileId = uid("doc");
    const dataUrl = await readFileAsDataUrl(file);
    if (dataUrl) {
      memoryDocUrls.set(fileId, dataUrl);
    }

    const verification = {
      documentName,
      verified: true,
      fileId,
      fileName: file.name,
      detectedType: documentName,
      ocrSummary: `Browser document check passed (${Math.max(1, Math.round(file.size / 1024))} KB). Full Gemini Vision OCR runs on Node.js/Cloud Run.`,
      checkedAt: new Date().toISOString(),
      dataUrl: dataUrl || undefined,
    };

    if (!state.verifications[userId]) state.verifications[userId] = {};
    if (!state.verifications[userId][schemeId]) state.verifications[userId][schemeId] = {};
    state.verifications[userId][schemeId][documentName] = verification;
    saveState();
    return jsonResponse({ ok: true, verification });
  }

  if (pathname === "/api/user/applications" && method === "GET") {
    const userId = getEffectiveUserId(state);
    const applications = state.applications
      .filter((a) => a.userId === userId)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return jsonResponse({ applications });
  }

  if (pathname === "/api/user/applications" && method === "POST") {
    const userId = getEffectiveUserId(state);
    const body = await readJsonBody();
    const schemeId = String(body.schemeId || "");
    const scheme = state.schemes.find((s) => s.id === schemeId && s.approved);
    if (!scheme) return jsonResponse({ error: "Approved scheme not found." }, 404);
    if (!body.consentAccepted) {
      return jsonResponse({ error: "Please accept consent before submitting." }, 400);
    }
    if (state.applications.some((a) => a.userId === userId && a.schemeId === schemeId)) {
      return jsonResponse({ error: "You have already applied for this scheme." }, 409);
    }
    const profile = state.profiles[userId] || createEmptyUserProfile(userId);
    const evaluation = evaluateScheme(scheme, userProfileToSolverProfile(profile));
    if (evaluation.status !== "Eligible") {
      return jsonResponse({ error: `Cannot apply unless Eligible (current: ${evaluation.status}).` }, 400);
    }

    const verMap = state.verifications[userId]?.[schemeId] || {};
    const verifiedDocs = Object.values(verMap);
    const verifiedNames = new Set(verifiedDocs.filter((v) => v.verified).map((v) => v.documentName));
    for (const reqDoc of scheme.documents || []) {
      if (!isOptionalDocument(reqDoc) && !verifiedNames.has(reqDoc)) {
        return jsonResponse({ error: `Please upload and verify required document: ${reqDoc}` }, 400);
      }
    }

    const now = new Date().toISOString();
    const application = {
      id: uid("app"),
      userId,
      schemeId,
      schemeName: scheme.schemeName,
      status: "Pending",
      profileSnapshot: structuredClone(profile),
      requiredDocuments: [...(scheme.documents || [])],
      checkedDocuments: Array.isArray(body.checkedDocuments) ? body.checkedDocuments : [],
      verifiedDocuments: verifiedDocs,
      consentAccepted: true,
      evaluationSnapshot: evaluation,
      decisionReason: "",
      missingDocuments: [],
      createdAt: now,
      updatedAt: now,
    };
    state.applications.unshift(application);
    delete state.profiles[userId];
    saveState();
    return jsonResponse({ application }, 201);
  }

  if ((m = pathname.match(/^\/api\/user\/applications\/([^/]+)\/reapply$/)) && method === "PUT") {
    const userId = getEffectiveUserId(state);
    const appId = decodeURIComponent(m[1]);
    const app = state.applications.find((a) => a.id === appId && a.userId === userId);
    if (!app) return jsonResponse({ error: "Application not found." }, 404);
    const scheme = state.schemes.find((s) => s.id === app.schemeId && s.approved);
    if (!scheme) return jsonResponse({ error: "Approved scheme not found." }, 404);

    const body = await readJsonBody();
    const profile = state.profiles[userId] || app.profileSnapshot || createEmptyUserProfile(userId);
    const evaluation = evaluateScheme(scheme, userProfileToSolverProfile(profile));
    if (evaluation.status !== "Eligible") {
      return jsonResponse({ error: `Cannot reapply unless Eligible (current: ${evaluation.status}).` }, 400);
    }

    const verMap = state.verifications[userId]?.[scheme.id] || {};
    app.status = "Pending";
    app.profileSnapshot = structuredClone(profile);
    app.checkedDocuments = Array.isArray(body.checkedDocuments) ? body.checkedDocuments : [];
    app.verifiedDocuments = Object.values(verMap);
    app.evaluationSnapshot = evaluation;
    app.decisionReason = "";
    app.missingDocuments = [];
    app.updatedAt = new Date().toISOString();
    delete state.profiles[userId];
    saveState();
    return jsonResponse({ application: app });
  }

  if (pathname === "/api/user/notifications" && method === "GET") {
    const userId = getEffectiveUserId(state);
    const notifications = state.notifications.filter((n) => n.userId === userId);
    return jsonResponse({
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
    });
  }

  if (pathname === "/api/user/notifications/read-all" && method === "POST") {
    const userId = getEffectiveUserId(state);
    for (const n of state.notifications) {
      if (n.userId === userId) n.read = true;
    }
    saveState();
    return jsonResponse({ ok: true });
  }

  if ((m = pathname.match(/^\/api\/user\/notifications\/([^/]+)\/read$/)) && method === "POST") {
    const userId = getEffectiveUserId(state);
    const notifId = decodeURIComponent(m[1]);
    const n = state.notifications.find((x) => x.id === notifId && x.userId === userId);
    if (n) n.read = true;
    saveState();
    return jsonResponse({ ok: true });
  }

  // --- VOICE ---
  if (pathname === "/api/voice/extract" && method === "POST") {
    if (init.body instanceof FormData) {
      return jsonResponse(
        {
          error:
            "Audio file transcription uses Gemini on the Node.js / Cloud Run server. On GitHub Pages static mode, please type or dictate into the wide spoken-sentence text box and click 'Fill Form'.",
        },
        400
      );
    }
    const body = await readJsonBody();
    const fields = parseVoiceTranscript(body.transcriptText);
    const keys = Object.keys(fields);
    if (keys.length === 0) {
      return jsonResponse({
        heardSpeech: false,
        transcript: body.transcriptText || "",
        fields: {},
        summaryMessage: "Could not detect age, gender, state, occupation, or income in that sentence.",
      });
    }
    return jsonResponse({
      heardSpeech: true,
      transcript: body.transcriptText || "",
      fields,
      summaryMessage: `Extracted ${keys.length} field(s) in browser static mode: ${keys.join(", ")}. Please review and confirm.`,
    });
  }

  return jsonResponse({ error: `Unknown static API route: ${method} ${pathname}` }, 404);
}

window.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
  let pathnameWithQuery = url;
  if (/^https?:\/\//i.test(url)) {
    const parsed = new URL(url);
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/")) {
      pathnameWithQuery = parsed.pathname + parsed.search;
    }
  }
  if (pathnameWithQuery.startsWith("/api/")) {
    const method = (init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    return handleApi(pathnameWithQuery, method, init);
  }
  return realFetch(input, init);
};

// Intercept "Open Document" links so stored browser uploads preview cleanly on GitHub Pages
document.addEventListener("click", async (e) => {
  const link = e.target.closest('a[href^="/api/manager/applications/"]');
  if (!link) return;
  const match = link.getAttribute("href")?.match(/\/documents\/([^/?#]+)$/);
  if (!match) return;
  e.preventDefault();
  const fileId = decodeURIComponent(match[1]);
  const state = await getState();
  let dataUrl = memoryDocUrls.get(fileId);
  let fileName = "document";
  if (!dataUrl) {
    for (const app of state.applications) {
      const found = (app.verifiedDocuments || []).find((v) => v.fileId === fileId);
      if (found) {
        dataUrl = found.dataUrl;
        fileName = found.fileName || fileName;
        break;
      }
    }
  }
  if (!dataUrl) {
    alert(`Document "${fileName}" metadata is saved, but binary preview exceeded browser localStorage quota.`);
    return;
  }
  const blobRes = await realFetch(dataUrl);
  const blob = await blobRes.blob();
  const blobUrl = URL.createObjectURL(blob);
  window.open(blobUrl, "_blank", "noopener");
});
