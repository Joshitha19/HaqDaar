import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import {
  ApplicationError,
  buildAdminDecisionApplication,
  buildDecisionNotification,
  buildNewApplication,
  buildReappliedApplication,
  type AdminDecisionPayload,
  type SubmitApplicationPayload,
} from "./applicationValidator.js";
import {
  createAuthHelpers,
  resolveAuthConfigFromEnv,
  type AuthConfig,
} from "./auth.js";
import {
  extractProfileFromVoiceWithGemini,
  extractSchemeFromPdf,
  fetchLiveSchemesWithGemini,
  getGeminiStatus,
  verifyDocumentWithGeminiOcr,
  type DocumentOcrVerifier,
  type VoiceProfileExtractor,
} from "./gemini.js";
import {
  completeGmailOAuthCallback,
  generateGmailConsentUrl,
  getPublicGmailStatus,
  resolveGmailOAuthConfig,
  sendDecisionGmail,
  type DecisionEmailSender,
} from "./gmail.js";
import {
  userProfileToSolverProfile,
  validateUserProfileInput,
} from "./profileValidator.js";
import { evaluateApprovedSchemes, evaluateScheme, extractRequiredFields } from "./solver.js";
import {
  clearUserProfile,
  deleteScheme,
  getApplicationById,
  getSchemeById,
  getUploadedDocumentFileAsync,
  getUserProfile,
  getUserSchemeApplication,
  initStore,
  listApplicationsByScheme,
  listApplicationsByUser,
  listApprovedSchemes,
  listDocumentVerifications,
  listNotificationsByUser,
  listSchemes,
  markAllNotificationsRead,
  markNotificationRead,
  saveApplication,
  saveNotification,
  saveScheme,
  saveUserProfile,
  setAdminGmailConnection,
  setDocumentVerification,
  setSchemeApproved,
  updateScheme,
} from "./store.js";
import type { CitizenProfile, Scheme } from "./types.js";

function loadLocalEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envPath);
    } catch {
      // Ignore malformed/empty local .env during tests
    }
  }
}

loadLocalEnvIfPresent();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB max PDF
  },
  fileFilter: (_req, file, cb) => {
    const isPdfMime = file.mimetype === "application/pdf";
    const isPdfName = file.originalname.toLowerCase().endsWith(".pdf");
    if (isPdfMime || isPdfName) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files (.pdf) are supported."));
    }
  },
});

const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB max per document
  },
  fileFilter: (_req, file, cb) => {
    const allowedMimes = new Set([
      "application/pdf",
      "image/png",
      "image/jpeg",
      "image/webp",
    ]);
    const lower = file.originalname.toLowerCase();
    const allowedExt =
      lower.endsWith(".pdf") ||
      lower.endsWith(".png") ||
      lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".webp");
    if (allowedMimes.has(file.mimetype) || allowedExt) {
      cb(null, true);
    } else {
      cb(new Error("Upload failed: only PDF, PNG, JPG, or WebP files are supported."));
    }
  },
});

const uploadAudio = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024, // 8 MB max voice clip
  },
  fileFilter: (_req, file, cb) => {
    const mime = file.mimetype.toLowerCase();
    const name = file.originalname.toLowerCase();
    if (
      mime.startsWith("audio/") ||
      mime === "video/webm" ||
      name.endsWith(".webm") ||
      name.endsWith(".wav") ||
      name.endsWith(".mp3") ||
      name.endsWith(".m4a") ||
      name.endsWith(".ogg")
    ) {
      cb(null, true);
    } else {
      cb(new Error("Only audio recordings (.webm, .wav, .mp3, .m4a, .ogg) are supported."));
    }
  },
});

export interface CreateAppOptions {
  authConfig?: AuthConfig;
  verifyDocumentOcr?: DocumentOcrVerifier;
  sendDecisionEmail?: DecisionEmailSender;
  extractProfileFromVoice?: VoiceProfileExtractor;
}

function resolveRequestOrigin(req: Request): string {
  const protoHeader = req.headers["x-forwarded-proto"];
  const proto =
    typeof protoHeader === "string" && protoHeader.trim()
      ? protoHeader.split(",")[0]!.trim()
      : req.protocol || "http";
  const host = req.get("host") || "localhost:8080";
  return `${proto}://${host}`;
}

export function createApp(options: CreateAppOptions = {}) {
  const verifyDocumentOcr = options.verifyDocumentOcr ?? verifyDocumentWithGeminiOcr;
  const sendDecisionEmail = options.sendDecisionEmail ?? sendDecisionGmail;
  const extractProfileFromVoice =
    options.extractProfileFromVoice ?? extractProfileFromVoiceWithGemini;
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "2mb" }));

  const auth = createAuthHelpers(
    () => options.authConfig ?? resolveAuthConfigFromEnv()
  );

  const publicDir = path.resolve(import.meta.dirname, "..", "public");
  app.use(express.static(publicDir));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // --- Admin & User Session Endpoints ---

  app.get("/api/auth/session", auth.getSession);
  app.post("/api/auth/admin/login", auth.adminLogin);
  app.post("/api/auth/admin/logout", auth.adminLogout);
  app.post("/api/auth/user/register", auth.userRegister);
  app.post("/api/auth/user/login", auth.userLogin);
  app.post("/api/auth/user/logout", auth.userLogout);

  // --- Public Summary ---

  app.get("/api/public/summary", (_req, res) => {
    const all = listSchemes();
    const approved = all.filter((s) => s.approved);
    res.json({
      approvedSchemeCount: approved.length,
      totalSchemeCount: all.length,
      hasSampleSchemes: approved.some((s) => s.isSample),
    });
  });

  // --- User Dashboard / Profile & Eligibility Endpoints ---

  function resolveDemoUserId(req: Request): string {
    const raw = req.headers["x-user-id"];
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim().slice(0, 80);
    }
    const userSession = auth.resolveUserSession(req);
    if (userSession?.userId) {
      return userSession.userId;
    }
    return "demo-user";
  }

  app.get("/api/user/profile", (req, res) => {
    const userId = resolveDemoUserId(req);
    res.json({ profile: getUserProfile(userId) });
  });

  app.delete("/api/user/profile", (req, res) => {
    const userId = resolveDemoUserId(req);
    clearUserProfile(userId);
    res.json({ cleared: true, profile: getUserProfile(userId) });
  });

  app.put("/api/user/profile", (req, res) => {
    try {
      const userId = resolveDemoUserId(req);
      const profile = validateUserProfileInput(userId, req.body);
      saveUserProfile(profile);
      res.json({ profile });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid profile input.";
      res.status(400).json({ error: message });
    }
  });

  app.get("/api/user/eligible-schemes", (req, res) => {
    const userId = resolveDemoUserId(req);
    const profile = getUserProfile(userId);
    const solverProfile = userProfileToSolverProfile(profile);
    const approved = listApprovedSchemes();
    const evaluations = evaluateApprovedSchemes(approved, solverProfile);
    const applications = listApplicationsByUser(userId);
    res.json({
      profile,
      guidanceNotice: "Guidance only. Confirm with the official department.",
      evaluations,
      applications,
    });
  });

  app.get("/api/user/applications", (req, res) => {
    const userId = resolveDemoUserId(req);
    res.json({
      guidanceNotice: "HaqDaar pre-check only. Confirm with the official department.",
      applications: listApplicationsByUser(userId),
    });
  });

  app.get("/api/user/notifications", (req, res) => {
    const userId = resolveDemoUserId(req);
    const notifications = listNotificationsByUser(userId);
    const unreadCount = notifications.filter((n) => !n.read).length;
    res.json({ notifications, unreadCount });
  });

  app.post("/api/user/notifications/:id/read", (req, res) => {
    const userId = resolveDemoUserId(req);
    const updated = markNotificationRead(userId, String(req.params.id));
    if (!updated) {
      res.status(404).json({ error: "Notification not found." });
      return;
    }
    res.json({ notification: updated });
  });

  app.post("/api/user/notifications/read-all", (req, res) => {
    const userId = resolveDemoUserId(req);
    markAllNotificationsRead(userId);
    res.json({ unreadCount: 0 });
  });

  app.get("/api/user/document-verifications", (req, res) => {
    const userId = resolveDemoUserId(req);
    const schemeId = typeof req.query.schemeId === "string" ? req.query.schemeId.trim() : "";
    if (!schemeId) {
      res.status(400).json({ error: "schemeId query parameter is required." });
      return;
    }
    res.json({
      verifiedDocuments: listDocumentVerifications(userId, schemeId),
    });
  });

  app.post(
    "/api/user/verify-document",
    uploadDoc.single("file"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = resolveDemoUserId(req);
        if (!req.file) {
          res.status(400).json({
            ok: false,
            error: "Upload failed: please select a PDF or image file.",
          });
          return;
        }
        const body = (req.body ?? {}) as { schemeId?: unknown; documentName?: unknown };
        const schemeId = typeof body.schemeId === "string" ? body.schemeId.trim() : "";
        const documentName =
          typeof body.documentName === "string" ? body.documentName.trim() : "";
        if (!schemeId || !documentName) {
          res.status(400).json({
            ok: false,
            error: "schemeId and documentName are required.",
          });
          return;
        }

        const scheme = getSchemeById(schemeId);
        if (!scheme || !scheme.approved) {
          res.status(404).json({ ok: false, error: "Approved scheme not found." });
          return;
        }

        const matchedDocName = scheme.documents.find((d) => d.trim() === documentName);
        if (!matchedDocName) {
          res.status(400).json({
            ok: false,
            error: "Requested document is not part of this scheme's checklist.",
          });
          return;
        }

        const liveProfile = getUserProfile(userId);
        const existingApp = getUserSchemeApplication(userId, scheme.id);
        const profile = liveProfile.updatedAt
          ? liveProfile
          : (existingApp?.profileSnapshot ?? liveProfile);
        const evaluation = evaluateScheme(scheme, userProfileToSolverProfile(profile));
        if (evaluation.status !== "Eligible") {
          res.status(400).json({
            ok: false,
            error: `Only Eligible schemes can upload verification documents (current status: ${evaluation.status}).`,
          });
          return;
        }

        const lower = req.file.originalname.toLowerCase();
        const inferredMime =
          req.file.mimetype && req.file.mimetype !== "application/octet-stream"
            ? req.file.mimetype
            : lower.endsWith(".pdf")
              ? "application/pdf"
              : lower.endsWith(".png")
                ? "image/png"
                : lower.endsWith(".webp")
                  ? "image/webp"
                  : "image/jpeg";

        const { verification, modelUsed } = await verifyDocumentOcr({
          fileBuffer: req.file.buffer,
          mimeType: inferredMime,
          fileName: req.file.originalname,
          expectedDocument: matchedDocName,
          schemeName: scheme.schemeName,
        });

        const enrichedVerification = {
          ...verification,
          fileId: verification.verified
            ? `doc_${crypto.randomUUID().slice(0, 12)}`
            : undefined,
        };

        setDocumentVerification(
          userId,
          scheme.id,
          enrichedVerification,
          req.file.buffer
        );

        if (!enrichedVerification.verified) {
          res.status(422).json({
            ok: false,
            error: `Upload failed: this file does not match "${matchedDocName}" (Detected: ${enrichedVerification.detectedType}). ${enrichedVerification.reason} Please upload a correct document.`,
            verification: enrichedVerification,
            modelUsed,
          });
          return;
        }

        res.json({
          ok: true,
          verification: enrichedVerification,
          modelUsed,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post("/api/user/applications", (req, res) => {
    try {
      const userId = resolveDemoUserId(req);
      const body = (req.body ?? {}) as SubmitApplicationPayload;
      const schemeId = typeof body.schemeId === "string" ? body.schemeId.trim() : "";
      if (!schemeId) {
        res.status(400).json({ error: "schemeId is required." });
        return;
      }

      const existing = getUserSchemeApplication(userId, schemeId);
      if (existing) {
        res.status(409).json({
          error: "You have already applied for this scheme (one application per scheme).",
          application: existing,
        });
        return;
      }

      const scheme = getSchemeById(schemeId);
      const profile = getUserProfile(userId);
      const verifiedRecords = listDocumentVerifications(userId, schemeId);
      const application = buildNewApplication(
        userId,
        scheme,
        profile,
        body,
        verifiedRecords
      );
      saveApplication(application);
      // Discard active form profile once applied so returning to Profile starts blank
      clearUserProfile(userId);
      res.status(201).json({ application, profileCleared: true });
    } catch (err) {
      if (err instanceof ApplicationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Could not submit application.";
      res.status(400).json({ error: message });
    }
  });

  app.put("/api/user/applications/:id/reapply", (req, res) => {
    try {
      const userId = resolveDemoUserId(req);
      const appId = String(req.params.id);
      const existing = getApplicationById(appId);
      if (!existing || existing.userId !== userId) {
        res.status(404).json({ error: "Application not found." });
        return;
      }

      const body = (req.body ?? {}) as SubmitApplicationPayload;
      const scheme = getSchemeById(existing.schemeId);
      const liveProfile = getUserProfile(userId);
      const profile = liveProfile.updatedAt
        ? liveProfile
        : existing.profileSnapshot;
      const verifiedRecords = listDocumentVerifications(userId, existing.schemeId);
      const updated = buildReappliedApplication(
        existing,
        scheme,
        profile,
        body,
        verifiedRecords
      );
      saveApplication(updated);
      clearUserProfile(userId);
      res.json({ application: updated, profileCleared: true });
    } catch (err) {
      if (err instanceof ApplicationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Could not reapply for scheme.";
      res.status(400).json({ error: message });
    }
  });

  app.get("/api/schemes", (_req, res) => {
    const approved = listApprovedSchemes();
    res.json({
      schemes: approved.map((s) => ({
        id: s.id,
        schemeName: s.schemeName,
        benefit: s.benefit,
        sourceFile: s.sourceFile,
        approved: s.approved,
        isSample: Boolean(s.isSample),
        ruleCount: s.rules.length,
        exclusionCount: s.exclusions.length,
      })),
    });
  });

  app.get("/api/worker/fields", (_req, res) => {
    const approved = listApprovedSchemes();
    const fields = extractRequiredFields(approved);
    res.json({
      approvedSchemeCount: approved.length,
      hasSampleSchemes: approved.some((s) => s.isSample),
      fields,
    });
  });

  app.post(
    "/api/voice/extract",
    uploadAudio.single("audio"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          transcriptText?: unknown;
          language?: unknown;
        };
        const transcriptText =
          typeof body.transcriptText === "string" ? body.transcriptText.trim() : "";
        const language =
          typeof body.language === "string" ? body.language.trim() : "en";

        if (!req.file && !transcriptText) {
          res.status(400).json({
            error: "Please record audio or enter spoken details to extract.",
          });
          return;
        }

        const audioMime =
          req.file?.mimetype && req.file.mimetype !== "application/octet-stream"
            ? req.file.mimetype.split(";")[0]!.trim()
            : "audio/webm";

        const result = await extractProfileFromVoice({
          audioBuffer: req.file?.buffer,
          mimeType: req.file ? audioMime : undefined,
          transcriptText: transcriptText || undefined,
          language,
        });

        res.json({
          ...result,
          guidanceNotice: "Extracted by Gemini for your review. Confirm details before checking eligibility.",
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post("/api/evaluate", (req, res) => {
    const body = req.body as { profile?: CitizenProfile } | undefined;
    const rawProfile = body?.profile ?? {};

    const sanitizedProfile: CitizenProfile = {};
    for (const [key, value] of Object.entries(rawProfile)) {
      if (
        value === null ||
        value === undefined ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        sanitizedProfile[key] = value;
      }
    }

    const approved = listApprovedSchemes();
    const evaluations = evaluateApprovedSchemes(approved, sanitizedProfile);
    res.json({
      guidanceNotice: "Guidance only. Confirm with the official department.",
      evaluations,
    });
  });

  // --- Admin Dashboard Endpoints (Admin Username/Password Required) ---

  app.get("/api/manager/status", auth.requireAdmin, async (_req, res) => {
    const status = await getGeminiStatus();
    res.json(status);
  });

  app.get("/api/manager/gmail/status", auth.requireAdmin, (req, res) => {
    const origin = resolveRequestOrigin(req);
    res.json(getPublicGmailStatus(origin));
  });

  app.get("/api/manager/gmail/connect", auth.requireAdmin, (req, res) => {
    const origin = resolveRequestOrigin(req);
    const config = resolveGmailOAuthConfig(origin);
    if (!config.configured) {
      res.status(400).json({
        error: `Google OAuth is not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env with redirect URI: ${config.redirectUri}`,
      });
      return;
    }
    const stateToken = crypto.randomBytes(16).toString("hex");
    res.cookie("haqdaar_gmail_oauth_state", stateToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: origin.startsWith("https://"),
      path: "/",
      maxAge: 10 * 60 * 1000,
    });
    const authUrl = generateGmailConsentUrl(config, stateToken);
    res.json({ authUrl });
  });

  app.get("/api/manager/gmail/callback", auth.requireAdmin, async (req, res) => {
    const origin = resolveRequestOrigin(req);
    const config = resolveGmailOAuthConfig(origin);
    const queryState = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const oauthErr = typeof req.query.error === "string" ? req.query.error : "";

    const rawCookies = req.headers.cookie || "";
    const stateCookieMatch = rawCookies.match(/(?:^|;\s*)haqdaar_gmail_oauth_state=([^;]+)/);
    const cookieState = stateCookieMatch?.[1] ? decodeURIComponent(stateCookieMatch[1]) : "";
    res.clearCookie("haqdaar_gmail_oauth_state", { path: "/" });

    if (oauthErr) {
      res.redirect(`/?gmail_error=${encodeURIComponent(oauthErr)}`);
      return;
    }
    if (!code || !queryState || !cookieState || queryState !== cookieState) {
      res.redirect(
        `/?gmail_error=${encodeURIComponent("Invalid or expired Gmail OAuth state.")}`
      );
      return;
    }

    try {
      await completeGmailOAuthCallback(config, code);
      res.redirect("/?gmail=connected");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to connect Gmail.";
      res.redirect(`/?gmail_error=${encodeURIComponent(msg)}`);
    }
  });

  app.post("/api/manager/gmail/disconnect", auth.requireAdmin, (_req, res) => {
    setAdminGmailConnection(null);
    res.json({ connected: false, connectedEmail: null });
  });

  app.get("/api/manager/schemes", auth.requireAdmin, (_req, res) => {
    const schemesWithCounts = listSchemes().map((s) => {
      const apps = listApplicationsByScheme(s.id);
      const pending = apps.filter((a) => a.status === "Pending").length;
      const approved = apps.filter((a) => a.status === "Approved").length;
      const declined = apps.filter((a) => a.status === "Declined").length;
      return {
        ...s,
        applicantCounts: {
          pending,
          approved,
          declined,
          total: apps.length,
        },
      };
    });
    res.json({ schemes: schemesWithCounts });
  });

  app.get("/api/manager/schemes/:id/applicants", auth.requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const scheme = getSchemeById(id);
    if (!scheme) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    const applicants = listApplicationsByScheme(id);
    res.json({ scheme, applicants });
  });

  app.get("/api/manager/applications/:id", auth.requireAdmin, (req, res) => {
    const appId = String(req.params.id);
    const application = getApplicationById(appId);
    if (!application) {
      res.status(404).json({ error: "Application not found." });
      return;
    }
    const scheme = getSchemeById(application.schemeId) ?? null;
    const liveProfile = getUserProfile(application.userId);
    const currentProfile = liveProfile.updatedAt
      ? liveProfile
      : application.profileSnapshot;
    res.json({ application, scheme, currentProfile });
  });

  app.get(
    "/api/manager/applications/:id/documents/:fileId",
    auth.requireAdmin,
    async (req, res) => {
      const appId = String(req.params.id);
      const fileId = String(req.params.fileId);
      const application = getApplicationById(appId);
      if (!application) {
        res.status(404).json({ error: "Application not found." });
        return;
      }
      const linked = application.verifiedDocuments.some((d) => d.fileId === fileId);
      if (!linked) {
        res.status(404).json({ error: "Document not attached to this application." });
        return;
      }
      const stored = await getUploadedDocumentFileAsync(fileId);
      if (!stored) {
        res.status(404).json({ error: "Document file is no longer available in memory." });
        return;
      }
      const safeFileName = stored.fileName.replace(/["\r\n]/g, "_");
      res.setHeader("Content-Type", stored.mimeType);
      res.setHeader("Content-Disposition", `inline; filename="${safeFileName}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(stored.buffer);
    }
  );

  app.post("/api/manager/applications/:id/recheck", auth.requireAdmin, (req, res) => {
    const appId = String(req.params.id);
    const existing = getApplicationById(appId);
    if (!existing) {
      res.status(404).json({ error: "Application not found." });
      return;
    }
    const scheme = getSchemeById(existing.schemeId);
    if (!scheme) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    const liveProfile = getUserProfile(existing.userId);
    const profileToCheck = liveProfile.updatedAt
      ? liveProfile
      : existing.profileSnapshot;
    const evaluation = evaluateScheme(
      scheme,
      userProfileToSolverProfile(profileToCheck)
    );
    const updated = {
      ...existing,
      profileSnapshot: structuredClone(profileToCheck),
      evaluationSnapshot: evaluation,
    };
    saveApplication(updated);
    res.json({ application: updated, evaluation });
  });

  app.post("/api/manager/applications/:id/decision", auth.requireAdmin, async (req, res) => {
    try {
      const appId = String(req.params.id);
      const existing = getApplicationById(appId);
      if (!existing) {
        res.status(404).json({ error: "Application not found." });
        return;
      }
      const adminUsername =
        typeof res.locals.adminUsername === "string" && res.locals.adminUsername
          ? res.locals.adminUsername
          : "admin";
      const decided = buildAdminDecisionApplication(
        existing,
        adminUsername,
        (req.body ?? {}) as AdminDecisionPayload
      );
      const liveProfile = getUserProfile(decided.userId);
      if (liveProfile.updatedAt && !decided.profileSnapshot.email && liveProfile.email) {
        decided.profileSnapshot = { ...decided.profileSnapshot, email: liveProfile.email };
      }
      const scheme = getSchemeById(decided.schemeId);
      const notification = buildDecisionNotification(decided, scheme);
      saveNotification(notification);

      const emailStatus = await sendDecisionEmail({
        application: decided,
        notification,
        origin: resolveRequestOrigin(req),
      });
      const finalApp = { ...decided, emailStatus };
      saveApplication(finalApp);

      res.json({
        application: finalApp,
        notification,
        emailStatus,
        note: "Decision recorded as HaqDaar pre-check.",
      });
    } catch (err) {
      if (err instanceof ApplicationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Could not record decision.";
      res.status(400).json({ error: message });
    }
  });

  app.post("/api/manager/applications/:id/retry-email", auth.requireAdmin, async (req, res) => {
    const appId = String(req.params.id);
    const existing = getApplicationById(appId);
    if (!existing) {
      res.status(404).json({ error: "Application not found." });
      return;
    }
    if (existing.status !== "Approved" && existing.status !== "Declined") {
      res.status(400).json({
        error: "Save an Approve or Decline decision before sending decision email.",
      });
      return;
    }

    const body = (req.body ?? {}) as { recipientEmail?: unknown };
    const overrideRecipientEmail =
      typeof body.recipientEmail === "string" && body.recipientEmail.trim()
        ? body.recipientEmail.trim()
        : getUserProfile(existing.userId).email || existing.profileSnapshot.email;

    const scheme = getSchemeById(existing.schemeId);
    const notification = buildDecisionNotification(existing, scheme);
    const emailStatus = await sendDecisionEmail({
      application: existing,
      notification,
      origin: resolveRequestOrigin(req),
      overrideRecipientEmail,
    });

    const updated = {
      ...existing,
      profileSnapshot: overrideRecipientEmail
        ? { ...existing.profileSnapshot, email: overrideRecipientEmail }
        : existing.profileSnapshot,
      emailStatus,
      updatedAt: new Date().toISOString(),
    };
    saveApplication(updated);
    res.json({ application: updated, emailStatus });
  });

  app.get("/api/manager/schemes/:id", auth.requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const scheme = getSchemeById(id);
    if (!scheme) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    res.json({ scheme });
  });

  app.post(
    "/api/manager/upload",
    auth.requireAdmin,
    upload.single("pdf"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: "Please select a PDF file to upload." });
          return;
        }
        const { draft, modelUsed } = await extractSchemeFromPdf(
          req.file.buffer,
          req.file.originalname
        );
        saveScheme(draft);
        res.status(201).json({ draft, modelUsed });
      } catch (err) {
        next(err);
      }
    }
  );

  app.put("/api/manager/schemes/:id", auth.requireAdmin, (req, res) => {
    try {
      const id = String(req.params.id);
      const patch = req.body as Partial<Scheme>;
      const updated = updateScheme(id, patch);
      if (!updated) {
        res.status(404).json({ error: "Scheme not found." });
        return;
      }
      res.json({ scheme: updated });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid scheme update.";
      res.status(400).json({ error: message });
    }
  });

  app.post("/api/manager/schemes/:id/approve", auth.requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const approved = setSchemeApproved(id, true);
    if (!approved) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    res.json({ scheme: approved });
  });

  app.post("/api/manager/schemes/:id/unapprove", auth.requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const unapproved = setSchemeApproved(id, false);
    if (!unapproved) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    res.json({ scheme: unapproved });
  });

  app.post(
    "/api/manager/fetch-live-schemes",
    auth.requireAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { category?: unknown; count?: unknown };
        const category =
          typeof body.category === "string" && body.category.trim()
            ? body.category.trim()
            : "All Indian Welfare Categories (Education, Health, Women, Youth, Housing, Employment, Seniors)";
        const rawCount = Number(body.count);
        const count = Number.isFinite(rawCount)
          ? Math.max(1, Math.min(15, Math.floor(rawCount)))
          : 8;

        const existing = listSchemes();
        const existingNorm = new Set(
          existing.map((s) => s.schemeName.toLowerCase().replace(/\s+/g, " ").trim())
        );

        const { drafts, modelUsed } = await fetchLiveSchemesWithGemini({
          category,
          count,
          existingNames: existing.map((s) => s.schemeName),
        });

        const added: Scheme[] = [];
        let skippedDuplicates = 0;
        for (const draft of drafts) {
          const norm = draft.schemeName.toLowerCase().replace(/\s+/g, " ").trim();
          if (existingNorm.has(norm)) {
            skippedDuplicates += 1;
            continue;
          }
          existingNorm.add(norm);
          saveScheme(draft);
          added.push(draft);
        }

        res.status(201).json({ added, skippedDuplicates, modelUsed });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post("/api/manager/schemes/approve-all-drafts", auth.requireAdmin, (_req, res) => {
    const all = listSchemes();
    let approvedCount = 0;
    for (const s of all) {
      if (!s.approved) {
        setSchemeApproved(s.id, true);
        approvedCount += 1;
      }
    }
    const totalApproved = listSchemes().filter((s) => s.approved).length;
    res.json({ approvedCount, totalApproved });
  });

  app.delete("/api/manager/schemes/:id", auth.requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const deleted = deleteScheme(id);
    if (!deleted) {
      res.status(404).json({ error: "Scheme not found." });
      return;
    }
    res.json({ deleted: true, id });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  app.get("/{*splat}", (_req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : "Unexpected server error.";
    res.status(400).json({ error: message });
  });

  return app;
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMainModule) {
  const port = Number(process.env.PORT) || 8080;
  const host = "0.0.0.0";
  initStore()
    .then(() => {
      const app = createApp();
      app.listen(port, host, () => {
        console.log(`HaqDaar listening on http://localhost:${port} (bound to ${host}:${port})`);
      });
    })
    .catch((err) => {
      console.error("Failed to initialize store before starting server:", err);
      process.exit(1);
    });
}
