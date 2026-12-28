import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { findUserAccount, getUserAccountById, saveUserAccount } from "./store.js";
import type { UserAccount } from "./types.js";

export interface AuthConfig {
  adminUsername: string;
  adminPassword: string;
  usingDefaultAdmin: boolean;
  sessionSecret: string;
  isProduction: boolean;
}

const ADMIN_COOKIE = "haqdaar_admin_session";
const USER_COOKIE = "haqdaar_user_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString("hex");

export function resolveAuthConfigFromEnv(): AuthConfig {
  const isProduction =
    process.env.NODE_ENV === "production" || Boolean(process.env.K_SERVICE);

  const envUser = process.env.ADMIN_USERNAME?.trim();
  const envPass = process.env.ADMIN_PASSWORD;
  const usingDefaultAdmin = !envUser || !envPass;

  return {
    adminUsername: envUser || "admin",
    adminPassword: envPass || "admin123",
    usingDefaultAdmin,
    sessionSecret: process.env.SESSION_SECRET?.trim() || EPHEMERAL_DEV_SECRET,
    isProduction,
  };
}

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

interface AdminSessionPayload {
  role: "admin";
  username: string;
  exp: number;
}

export interface UserSessionPayload {
  role: "user";
  userId: string;
  username: string;
  exp: number;
}

type SessionPayload = AdminSessionPayload | UserSessionPayload;

function signToken(payload: SessionPayload, secret: string): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

function verifyToken<T extends SessionPayload>(
  token: string | undefined,
  secret: string,
  expectedRole: T["role"]
): T | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  if (!data || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
  if (!safeEqual(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(data, "base64url").toString("utf8")
    ) as T;
    if (parsed.role !== expectedRole) return null;
    if (typeof parsed.exp !== "number" || Date.now() > parsed.exp) return null;
    if (typeof parsed.username !== "string" || !parsed.username) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  const derived = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hexHash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const pair of header.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function shouldUseSecureCookie(req: Request, isProduction: boolean): boolean {
  if (!isProduction) return false;
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string") {
    return proto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return req.secure;
}

export function createAuthHelpers(getConfig: () => AuthConfig) {
  function resolveAdminSession(req: Request): AdminSessionPayload | null {
    const cfg = getConfig();
    const cookies = parseCookies(req);
    return verifyToken<AdminSessionPayload>(
      cookies[ADMIN_COOKIE],
      cfg.sessionSecret,
      "admin"
    );
  }

  function resolveUserSession(req: Request): UserSessionPayload | null {
    const cfg = getConfig();
    const cookies = parseCookies(req);
    return verifyToken<UserSessionPayload>(
      cookies[USER_COOKIE],
      cfg.sessionSecret,
      "user"
    );
  }

  function setUserSessionCookie(
    req: Request,
    res: Response,
    account: UserAccount,
    cfg: AuthConfig
  ): void {
    const token = signToken(
      {
        role: "user",
        userId: account.id,
        username: account.username,
        exp: Date.now() + SESSION_TTL_MS,
      },
      cfg.sessionSecret
    );
    res.cookie(USER_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req, cfg.isProduction),
      path: "/",
      maxAge: SESSION_TTL_MS,
    });
  }

  function toPublicUser(account: UserAccount) {
    return {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      email: account.email,
    };
  }

  function handleUserRegister(req: Request, res: Response): void {
    const cfg = getConfig();
    const body = (req.body ?? {}) as {
      username?: unknown;
      password?: unknown;
      displayName?: unknown;
      email?: unknown;
    };
    const username =
      typeof body.username === "string"
        ? body.username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")
        : "";
    const password = typeof body.password === "string" ? body.password : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const displayName =
      typeof body.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim().slice(0, 60)
        : username;

    if (!username || username.length < 3) {
      res.status(400).json({ error: "Username must be at least 3 characters (letters/numbers)." });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: "Password must be at least 4 characters." });
      return;
    }
    if (findUserAccount(username) || (email && findUserAccount(email))) {
      res.status(409).json({ error: "An account with that username or email already exists." });
      return;
    }

    const account: UserAccount = {
      id: `user_${username}`,
      username,
      displayName,
      email,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    saveUserAccount(account);
    setUserSessionCookie(req, res, account, cfg);
    res.status(201).json({ isUser: true, user: toPublicUser(account) });
  }

  function handleUserLogin(req: Request, res: Response): void {
    const cfg = getConfig();
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const identifier = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!identifier || !password) {
      res.status(400).json({ error: "Username/email and password are required." });
      return;
    }
    const account = findUserAccount(identifier);
    if (!account || !verifyPassword(password, account.passwordHash)) {
      res.status(401).json({ error: "Invalid user credentials." });
      return;
    }

    setUserSessionCookie(req, res, account, cfg);
    res.json({ isUser: true, user: toPublicUser(account) });
  }

  function handleUserLogout(req: Request, res: Response): void {
    const cfg = getConfig();
    res.clearCookie(USER_COOKIE, {
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req, cfg.isProduction),
      path: "/",
    });
    res.json({ isUser: false, user: null });
  }

  function handleAdminLogin(req: Request, res: Response): void {
    const cfg = getConfig();
    const body = req.body as { username?: unknown; password?: unknown } | undefined;
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!username || !password) {
      res.status(400).json({ error: "Username and password are required." });
      return;
    }

    if (
      !safeEqual(username, cfg.adminUsername) ||
      !safeEqual(password, cfg.adminPassword)
    ) {
      res.status(401).json({ error: "Invalid admin username or password." });
      return;
    }

    const token = signToken(
      {
        role: "admin",
        username: cfg.adminUsername,
        exp: Date.now() + SESSION_TTL_MS,
      },
      cfg.sessionSecret
    );

    res.cookie(ADMIN_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req, cfg.isProduction),
      path: "/",
      maxAge: SESSION_TTL_MS,
    });

    res.json({
      isAdmin: true,
      adminUsername: cfg.adminUsername,
    });
  }

  function handleAdminLogout(req: Request, res: Response): void {
    const cfg = getConfig();
    res.clearCookie(ADMIN_COOKIE, {
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req, cfg.isProduction),
      path: "/",
    });
    res.json({ isAdmin: false, adminUsername: null });
  }

  function handleGetSession(req: Request, res: Response): void {
    const session = resolveAdminSession(req);
    const userSession = resolveUserSession(req);
    const userAcct = userSession ? getUserAccountById(userSession.userId) : undefined;
    res.json({
      isAdmin: Boolean(session),
      adminUsername: session?.username ?? null,
      isUser: Boolean(userAcct),
      user: userAcct ? toPublicUser(userAcct) : null,
    });
  }

  function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    const session = resolveAdminSession(req);
    if (!session) {
      res.status(401).json({ error: "Admin login required." });
      return;
    }
    res.locals.adminUsername = session.username;
    next();
  }

  return {
    adminLogin: handleAdminLogin,
    adminLogout: handleAdminLogout,
    userRegister: handleUserRegister,
    userLogin: handleUserLogin,
    userLogout: handleUserLogout,
    resolveUserSession,
    getSession: handleGetSession,
    requireAdmin,
  };
}
