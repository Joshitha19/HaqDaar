import { Firestore } from "@google-cloud/firestore";
import fs from "node:fs";
import path from "node:path";
import { createEmptyUserProfile } from "./profileValidator.js";
import { SAMPLE_SCHEMES } from "./sampleSchemes.js";
import { validateSchemePatch } from "./schemeValidator.js";
import type {
  AdminGmailConnection,
  DocumentVerificationRecord,
  Scheme,
  SchemeApplication,
  UserAccount,
  UserNotification,
  UserProfile,
} from "./types.js";

interface PersistedState {
  schemes: Scheme[];
  userAccounts: UserAccount[];
  userProfiles: Array<[string, UserProfile]>;
  applications: SchemeApplication[];
  documentVerifications: Array<[string, DocumentVerificationRecord]>;
  notifications: UserNotification[];
  adminGmailConnection: AdminGmailConnection | null;
}

const COL_SCHEMES = "haqdaar_schemes";
const COL_USERS = "haqdaar_users";
const COL_PROFILES = "haqdaar_profiles";
const COL_APPLICATIONS = "haqdaar_applications";
const COL_NOTIFICATIONS = "haqdaar_notifications";
const COL_CONFIG = "haqdaar_config";
const COL_UPLOADS = "haqdaar_uploads";
const MAX_FIRESTORE_FILE_BYTES = 700 * 1024;

function loadDefaultSeedSchemes(): Scheme[] {
  const sample = structuredClone(SAMPLE_SCHEMES);
  if (process.env.NODE_TEST_CONTEXT) return sample;
  try {
    const seedPath = path.resolve(import.meta.dirname, "..", "seed", "real-schemes.json");
    if (!fs.existsSync(seedPath)) return sample;
    const extra = JSON.parse(fs.readFileSync(seedPath, "utf8")) as Scheme[];
    if (!Array.isArray(extra)) return sample;
    const byId = new Map<string, Scheme>();
    for (const s of [...extra, ...sample]) {
      if (s && typeof s.id === "string" && s.id) {
        byId.set(s.id, s);
      }
    }
    return Array.from(byId.values());
  } catch {
    return sample;
  }
}

let schemes: Scheme[] = loadDefaultSeedSchemes();
let userAccounts: UserAccount[] = [];
const userProfiles = new Map<string, UserProfile>();
let applications: SchemeApplication[] = [];
let notifications: UserNotification[] = [];
let adminGmailConnection: AdminGmailConnection | null = null;
const documentVerifications = new Map<string, DocumentVerificationRecord>();
const uploadedDocumentFiles = new Map<
  string,
  { fileName: string; mimeType: string; buffer: Buffer }
>();

let customDataDir: string | null = null;
let firestoreClient: Firestore | null = null;

export function isFirestoreEnabled(): boolean {
  if (process.env.NODE_TEST_CONTEXT) return false;
  return process.env.USE_FIRESTORE === "true" || Boolean(process.env.K_SERVICE);
}

function getFirestore(): Firestore | null {
  if (!isFirestoreEnabled()) return null;
  if (!firestoreClient) {
    firestoreClient = new Firestore({
      projectId:
        process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
        process.env.GCLOUD_PROJECT?.trim() ||
        undefined,
      ignoreUndefinedProperties: true,
    });
  }
  return firestoreClient;
}

function enqueueFirestore(label: string, fn: (db: Firestore) => Promise<void>): void {
  const db = getFirestore();
  if (!db) return;
  void fn(db).catch((err) => {
    console.error(`Firestore sync error (${label}):`, err);
  });
}

function resolveDataDir(): string | null {
  if (isFirestoreEnabled()) return null;
  if (customDataDir) return customDataDir;
  const envDir = process.env.HAQDAAR_DATA_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  if (process.env.NODE_TEST_CONTEXT) return null;
  return path.resolve(process.cwd(), "data");
}

function getStateFilePath(dataDir: string): string {
  return path.join(dataDir, "haqdaar-state.json");
}

function getUploadsDirPath(dataDir: string): string {
  return path.join(dataDir, "uploads");
}

function safeFileId(fileId: string): string | null {
  return /^[a-zA-Z0-9_-]{4,64}$/.test(fileId) ? fileId : null;
}

function persistStateLocal(): void {
  const dataDir = resolveDataDir();
  if (!dataDir) return;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const payload: PersistedState = {
      schemes,
      userAccounts,
      userProfiles: Array.from(userProfiles.entries()),
      applications,
      documentVerifications: Array.from(documentVerifications.entries()),
      notifications,
      adminGmailConnection,
    };
    const stateFile = getStateFilePath(dataDir);
    const tmpFile = `${stateFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpFile, stateFile);
  } catch (err) {
    console.error("Failed to persist HaqDaar state:", err);
  }
}

function persistUploadedFile(
  fileId: string,
  meta: { fileName: string; mimeType: string; buffer: Buffer }
): void {
  const safeId = safeFileId(fileId);
  if (!safeId) return;

  enqueueFirestore(`upload:${safeId}`, async (db) => {
    if (meta.buffer.byteLength > MAX_FIRESTORE_FILE_BYTES) {
      return;
    }
    await db.collection(COL_UPLOADS).doc(safeId).set({
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      base64: meta.buffer.toString("base64"),
      updatedAt: new Date().toISOString(),
    });
  });

  const dataDir = resolveDataDir();
  if (!dataDir) return;
  try {
    const uploadsDir = getUploadsDirPath(dataDir);
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, `${safeId}.bin`), meta.buffer);
    fs.writeFileSync(
      path.join(uploadsDir, `${safeId}.meta.json`),
      JSON.stringify({ fileName: meta.fileName, mimeType: meta.mimeType }),
      "utf8"
    );
  } catch (err) {
    console.error("Failed to persist uploaded document:", err);
  }
}

function deletePersistedFile(fileId: string): void {
  const safeId = safeFileId(fileId);
  if (!safeId) return;

  enqueueFirestore(`deleteUpload:${safeId}`, async (db) => {
    await db.collection(COL_UPLOADS).doc(safeId).delete();
  });

  const dataDir = resolveDataDir();
  if (!dataDir) return;
  const uploadsDir = getUploadsDirPath(dataDir);
  for (const suffix of [".bin", ".meta.json"]) {
    try {
      fs.unlinkSync(path.join(uploadsDir, `${safeId}${suffix}`));
    } catch {
      // Ignore if file already absent
    }
  }
}

function syncConfigDocToFirestore(): void {
  enqueueFirestore("config:main", async (db) => {
    await db.collection(COL_CONFIG).doc("main").set({
      adminGmailConnection,
      documentVerifications: Array.from(documentVerifications.entries()),
      updatedAt: new Date().toISOString(),
    });
  });
}

export function loadPersistedStore(overrideDataDir?: string): void {
  if (overrideDataDir !== undefined) {
    customDataDir = overrideDataDir || null;
  }

  schemes = structuredClone(SAMPLE_SCHEMES);
  userAccounts = [];
  userProfiles.clear();
  applications = [];
  notifications = [];
  adminGmailConnection = null;
  documentVerifications.clear();
  uploadedDocumentFiles.clear();

  const dataDir = resolveDataDir();
  if (!dataDir) return;

  const stateFile = getStateFilePath(dataDir);
  if (!fs.existsSync(stateFile)) return;

  try {
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedState>;

    if (Array.isArray(parsed.schemes) && parsed.schemes.length > 0) {
      schemes = parsed.schemes;
    }
    if (Array.isArray(parsed.userAccounts)) {
      userAccounts = parsed.userAccounts;
    }
    if (Array.isArray(parsed.userProfiles)) {
      for (const [k, v] of parsed.userProfiles) {
        if (typeof k === "string" && v && typeof v === "object") {
          userProfiles.set(k, v);
        }
      }
    }
    if (Array.isArray(parsed.applications)) {
      applications = parsed.applications;
    }
    if (Array.isArray(parsed.notifications)) {
      notifications = parsed.notifications;
    }
    if (parsed.adminGmailConnection && typeof parsed.adminGmailConnection === "object") {
      adminGmailConnection = parsed.adminGmailConnection;
    }
    if (Array.isArray(parsed.documentVerifications)) {
      for (const [k, v] of parsed.documentVerifications) {
        if (typeof k === "string" && v && typeof v === "object") {
          documentVerifications.set(k, v);
        }
      }
    }
  } catch (err) {
    console.error("Failed to load persisted HaqDaar state:", err);
  }
}

export async function initStore(): Promise<void> {
  const db = getFirestore();
  if (!db) {
    loadPersistedStore();
    return;
  }

  try {
    const [schemeSnap, userSnap, profileSnap, appSnap, notifSnap, cfgSnap] = await Promise.all([
      db.collection(COL_SCHEMES).get(),
      db.collection(COL_USERS).get(),
      db.collection(COL_PROFILES).get(),
      db.collection(COL_APPLICATIONS).get(),
      db.collection(COL_NOTIFICATIONS).get(),
      db.collection(COL_CONFIG).doc("main").get(),
    ]);

    if (schemeSnap.empty) {
      schemes = loadDefaultSeedSchemes();
      await Promise.all(
        schemes.map((s) => db.collection(COL_SCHEMES).doc(s.id).set(s))
      );
    } else {
      schemes = schemeSnap.docs.map((d) => d.data() as Scheme);
    }

    userAccounts = userSnap.docs.map((d) => d.data() as UserAccount);

    userProfiles.clear();
    for (const d of profileSnap.docs) {
      const profile = d.data() as UserProfile;
      if (profile?.userId) {
        userProfiles.set(profile.userId, profile);
      }
    }

    applications = appSnap.docs.map((d) => d.data() as SchemeApplication);
    notifications = notifSnap.docs.map((d) => d.data() as UserNotification);

    documentVerifications.clear();
    adminGmailConnection = null;
    if (cfgSnap.exists) {
      const cfg = cfgSnap.data() as {
        adminGmailConnection?: AdminGmailConnection | null;
        documentVerifications?: Array<[string, DocumentVerificationRecord]>;
      };
      adminGmailConnection = cfg.adminGmailConnection ?? null;
      if (Array.isArray(cfg.documentVerifications)) {
        for (const [k, v] of cfg.documentVerifications) {
          if (typeof k === "string" && v && typeof v === "object") {
            documentVerifications.set(k, v);
          }
        }
      }
    }
    console.log(
      `Firestore store initialized: ${schemes.length} schemes, ${applications.length} applications.`
    );
  } catch (err) {
    console.error("Failed to initialize from Firestore; using local/in-memory defaults:", err);
  }
}

loadPersistedStore();

function docVerifyKey(userId: string, schemeId: string, documentName: string): string {
  return `${userId}::${schemeId}::${documentName.trim()}`;
}

export function listSchemes(): Scheme[] {
  return schemes;
}

export function listApprovedSchemes(): Scheme[] {
  return schemes.filter((s) => s.approved);
}

export function getSchemeById(id: string): Scheme | undefined {
  return schemes.find((s) => s.id === id);
}

export function saveScheme(scheme: Scheme): Scheme {
  const idx = schemes.findIndex((s) => s.id === scheme.id);
  if (idx >= 0) {
    schemes[idx] = scheme;
  } else {
    schemes.unshift(scheme);
  }
  persistStateLocal();
  enqueueFirestore(`scheme:${scheme.id}`, async (db) => {
    await db.collection(COL_SCHEMES).doc(scheme.id).set(scheme);
  });
  return scheme;
}

export function updateScheme(id: string, patch: Partial<Scheme>): Scheme | null {
  const existing = getSchemeById(id);
  if (!existing) return null;
  const updated = validateSchemePatch(existing, patch);
  return saveScheme(updated);
}

export function setSchemeApproved(id: string, approved: boolean): Scheme | null {
  const existing = getSchemeById(id);
  if (!existing) return null;
  const updated: Scheme = { ...existing, approved };
  return saveScheme(updated);
}

export function deleteScheme(id: string): boolean {
  const before = schemes.length;
  schemes = schemes.filter((s) => s.id !== id);
  const removed = schemes.length < before;
  if (removed) {
    persistStateLocal();
    enqueueFirestore(`deleteScheme:${id}`, async (db) => {
      await db.collection(COL_SCHEMES).doc(id).delete();
    });
  }
  return removed;
}

export function getUserProfile(userId: string): UserProfile {
  return userProfiles.get(userId) ?? createEmptyUserProfile(userId);
}

export function saveUserProfile(profile: UserProfile): UserProfile {
  userProfiles.set(profile.userId, profile);
  persistStateLocal();
  enqueueFirestore(`profile:${profile.userId}`, async (db) => {
    await db.collection(COL_PROFILES).doc(profile.userId).set(profile);
  });
  return profile;
}

export function clearUserProfile(userId: string): void {
  userProfiles.delete(userId);
  persistStateLocal();
  enqueueFirestore(`clearProfile:${userId}`, async (db) => {
    await db.collection(COL_PROFILES).doc(userId).delete();
  });
}

export function findUserAccount(identifier: string): UserAccount | undefined {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return undefined;
  return userAccounts.find(
    (u) =>
      u.username.toLowerCase() === norm ||
      (u.email && u.email.toLowerCase() === norm)
  );
}

export function getUserAccountById(id: string): UserAccount | undefined {
  return userAccounts.find((u) => u.id === id);
}

export function saveUserAccount(account: UserAccount): UserAccount {
  const idx = userAccounts.findIndex((u) => u.id === account.id);
  if (idx >= 0) {
    userAccounts[idx] = account;
  } else {
    userAccounts.push(account);
  }
  persistStateLocal();
  enqueueFirestore(`userAccount:${account.id}`, async (db) => {
    await db.collection(COL_USERS).doc(account.id).set(account);
  });
  return account;
}

export function listApplicationsByUser(userId: string): SchemeApplication[] {
  return applications
    .filter((a) => a.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function listApplicationsByScheme(schemeId: string): SchemeApplication[] {
  return applications
    .filter((a) => a.schemeId === schemeId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getApplicationById(id: string): SchemeApplication | undefined {
  return applications.find((a) => a.id === id);
}

export function getUserSchemeApplication(
  userId: string,
  schemeId: string
): SchemeApplication | undefined {
  return applications.find(
    (a) => a.userId === userId && a.schemeId === schemeId
  );
}

export function saveApplication(app: SchemeApplication): SchemeApplication {
  const idx = applications.findIndex((a) => a.id === app.id);
  if (idx >= 0) {
    applications[idx] = app;
  } else {
    applications.unshift(app);
  }
  persistStateLocal();
  enqueueFirestore(`application:${app.id}`, async (db) => {
    await db.collection(COL_APPLICATIONS).doc(app.id).set(app);
  });
  return app;
}

export function setDocumentVerification(
  userId: string,
  schemeId: string,
  record: DocumentVerificationRecord,
  fileBuffer?: Buffer
): void {
  const key = docVerifyKey(userId, schemeId, record.documentName);
  const existing = documentVerifications.get(key);
  if (existing?.fileId && existing.fileId !== record.fileId) {
    uploadedDocumentFiles.delete(existing.fileId);
    deletePersistedFile(existing.fileId);
  }
  if (record.verified) {
    documentVerifications.set(key, record);
    if (record.fileId && fileBuffer) {
      const entry = {
        fileName: record.fileName,
        mimeType: record.mimeType,
        buffer: Buffer.from(fileBuffer),
      };
      uploadedDocumentFiles.set(record.fileId, entry);
      persistUploadedFile(record.fileId, entry);
    }
  } else {
    if (record.fileId) {
      uploadedDocumentFiles.delete(record.fileId);
      deletePersistedFile(record.fileId);
    }
    documentVerifications.delete(key);
  }
  persistStateLocal();
  syncConfigDocToFirestore();
}

export function getUploadedDocumentFile(
  fileId: string
): { fileName: string; mimeType: string; buffer: Buffer } | undefined {
  const cached = uploadedDocumentFiles.get(fileId);
  if (cached) return cached;

  const dataDir = resolveDataDir();
  const safeId = safeFileId(fileId);
  if (!dataDir || !safeId) return undefined;

  const uploadsDir = getUploadsDirPath(dataDir);
  const binPath = path.join(uploadsDir, `${safeId}.bin`);
  const metaPath = path.join(uploadsDir, `${safeId}.meta.json`);
  if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return undefined;

  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
      fileName: string;
      mimeType: string;
    };
    const buffer = fs.readFileSync(binPath);
    const loaded = { fileName: meta.fileName, mimeType: meta.mimeType, buffer };
    uploadedDocumentFiles.set(fileId, loaded);
    return loaded;
  } catch {
    return undefined;
  }
}

export async function getUploadedDocumentFileAsync(
  fileId: string
): Promise<{ fileName: string; mimeType: string; buffer: Buffer } | undefined> {
  const local = getUploadedDocumentFile(fileId);
  if (local) return local;

  const db = getFirestore();
  const safeId = safeFileId(fileId);
  if (!db || !safeId) return undefined;

  try {
    const snap = await db.collection(COL_UPLOADS).doc(safeId).get();
    if (!snap.exists) return undefined;
    const data = snap.data() as {
      fileName?: string;
      mimeType?: string;
      base64?: string;
    };
    if (!data?.fileName || !data?.mimeType || !data?.base64) return undefined;
    const loaded = {
      fileName: data.fileName,
      mimeType: data.mimeType,
      buffer: Buffer.from(data.base64, "base64"),
    };
    uploadedDocumentFiles.set(fileId, loaded);
    return loaded;
  } catch {
    return undefined;
  }
}

export function listDocumentVerifications(
  userId: string,
  schemeId: string
): DocumentVerificationRecord[] {
  const prefix = `${userId}::${schemeId}::`;
  const results: DocumentVerificationRecord[] = [];
  for (const [k, v] of documentVerifications.entries()) {
    if (k.startsWith(prefix) && v.verified) {
      results.push(v);
    }
  }
  return results;
}

export function listNotificationsByUser(userId: string): UserNotification[] {
  return notifications
    .filter((n) => n.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function saveNotification(notification: UserNotification): UserNotification {
  const idx = notifications.findIndex((n) => n.id === notification.id);
  if (idx >= 0) {
    notifications[idx] = notification;
  } else {
    notifications.unshift(notification);
  }
  persistStateLocal();
  enqueueFirestore(`notification:${notification.id}`, async (db) => {
    await db.collection(COL_NOTIFICATIONS).doc(notification.id).set(notification);
  });
  return notification;
}

export function markNotificationRead(
  userId: string,
  id: string
): UserNotification | null {
  const target = notifications.find((n) => n.id === id && n.userId === userId);
  if (!target) return null;
  if (!target.read) {
    target.read = true;
    persistStateLocal();
    enqueueFirestore(`notification:${target.id}`, async (db) => {
      await db.collection(COL_NOTIFICATIONS).doc(target.id).set(target);
    });
  }
  return target;
}

export function markAllNotificationsRead(userId: string): void {
  const changed: UserNotification[] = [];
  for (const n of notifications) {
    if (n.userId === userId && !n.read) {
      n.read = true;
      changed.push(n);
    }
  }
  if (changed.length > 0) {
    persistStateLocal();
    enqueueFirestore("notifications:readAll", async (db) => {
      await Promise.all(
        changed.map((n) => db.collection(COL_NOTIFICATIONS).doc(n.id).set(n))
      );
    });
  }
}

export function getAdminGmailConnection(): AdminGmailConnection | null {
  return adminGmailConnection;
}

export function setAdminGmailConnection(
  conn: AdminGmailConnection | null
): void {
  adminGmailConnection = conn;
  persistStateLocal();
  syncConfigDocToFirestore();
}

export function resetStore(): void {
  schemes = structuredClone(SAMPLE_SCHEMES);
  userAccounts = [];
  userProfiles.clear();
  applications = [];
  notifications = [];
  adminGmailConnection = null;
  documentVerifications.clear();
  uploadedDocumentFiles.clear();

  if (customDataDir) {
    try {
      fs.rmSync(customDataDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
    customDataDir = null;
  }
}
