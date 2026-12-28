import { OAuth2Client } from "google-auth-library";
import { getAdminGmailConnection, setAdminGmailConnection } from "./store.js";
import type {
  AdminGmailConnection,
  EmailDeliveryRecord,
  SchemeApplication,
  UserNotification,
} from "./types.js";

const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/userinfo.email",
];

export interface GmailOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  configured: boolean;
}

export function resolveGmailOAuthConfig(origin: string): GmailOAuthConfig {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    `${origin.replace(/\/$/, "")}/api/manager/gmail/callback`;

  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: Boolean(clientId && clientSecret),
  };
}

export function createGmailOAuthClient(config: GmailOAuthConfig): OAuth2Client {
  return new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
}

export function generateGmailConsentUrl(
  config: GmailOAuthConfig,
  stateToken: string
): string {
  const client = createGmailOAuthClient(config);
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GMAIL_SCOPES,
    state: stateToken,
  });
}

export async function completeGmailOAuthCallback(
  config: GmailOAuthConfig,
  code: string
): Promise<AdminGmailConnection> {
  const client = createGmailOAuthClient(config);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  const accessToken = tokens.access_token || "";
  if (!accessToken) {
    throw new Error("Google OAuth did not return an access token.");
  }

  const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!userInfoRes.ok) {
    throw new Error(`Could not fetch signed-in Gmail address (${userInfoRes.status}).`);
  }
  const userInfo = (await userInfoRes.json()) as { email?: string };
  const connectedEmail = userInfo.email?.trim() || "";
  if (!connectedEmail) {
    throw new Error("Google account email was not returned.");
  }

  const previous = getAdminGmailConnection();
  const refreshToken = tokens.refresh_token || previous?.refreshToken || "";
  if (!refreshToken) {
    throw new Error(
      "Google did not return a refresh token. Revoke app access in your Google Account and reconnect with consent."
    );
  }

  const connection: AdminGmailConnection = {
    connectedEmail,
    refreshToken,
    accessToken,
    expiryDate: tokens.expiry_date ?? undefined,
    updatedAt: new Date().toISOString(),
  };
  setAdminGmailConnection(connection);
  return connection;
}

export function getPublicGmailStatus(origin: string) {
  const config = resolveGmailOAuthConfig(origin);
  const stored = getAdminGmailConnection();
  const envRefresh = process.env.GMAIL_REFRESH_TOKEN?.trim();
  const envSender = process.env.GMAIL_SENDER_EMAIL?.trim() || null;

  return {
    configured: config.configured,
    connected: Boolean(stored?.refreshToken || envRefresh),
    connectedEmail: stored?.connectedEmail || envSender,
    redirectUri: config.redirectUri,
  };
}

function encodeSubjectHeader(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, " ").trim();
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildDecisionEmailContent(
  application: SchemeApplication,
  notification: UserNotification
): { subject: string; body: string } {
  const decisionLabel =
    application.status === "Approved"
      ? "Approved (HaqDaar pre-check)"
      : "Declined (HaqDaar pre-check)";
  const missingList =
    application.missingDocuments.length > 0
      ? application.missingDocuments.join(", ")
      : "None";

  const subject = `HaqDaar pre-check: ${application.schemeName} — ${application.status}`;
  const body = [
    `Hello ${application.profileSnapshot.name || "Applicant"},`,
    "",
    "Your HaqDaar pre-check application has been reviewed by an administrator.",
    "",
    `Scheme: ${application.schemeName}`,
    `Decision: ${decisionLabel}`,
    `Reason: ${application.decisionReason || "All verified criteria met."}`,
    `Missing documents: ${missingList}`,
    `Next step: ${notification.nextStep}`,
    "",
    "Important: Approval here is a HaqDaar pre-check, not government approval.",
    "Guidance only. Confirm with the official department.",
  ].join("\n");

  return { subject, body };
}

export type DecisionEmailSender = (params: {
  application: SchemeApplication;
  notification: UserNotification;
  origin: string;
  overrideRecipientEmail?: string;
}) => Promise<EmailDeliveryRecord>;

export async function sendDecisionGmail({
  application,
  notification,
  origin,
  overrideRecipientEmail,
}: {
  application: SchemeApplication;
  notification: UserNotification;
  origin: string;
  overrideRecipientEmail?: string;
}): Promise<EmailDeliveryRecord> {
  const recipientEmail = (
    overrideRecipientEmail ??
    application.profileSnapshot.email ??
    ""
  ).trim();
  const { subject, body } = buildDecisionEmailContent(application, notification);
  const prevAttempts = application.emailStatus?.attempts ?? 0;
  const now = new Date().toISOString();

  const stored = getAdminGmailConnection();
  const senderEmail =
    stored?.connectedEmail || process.env.GMAIL_SENDER_EMAIL?.trim() || null;

  const failRecord = (error: string): EmailDeliveryRecord => ({
    status: "failed",
    recipientEmail,
    senderEmail,
    subject,
    error,
    attempts: prevAttempts + 1,
    lastAttemptAt: now,
    sentAt: null,
    messageId: null,
  });

  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return failRecord(
      "Applicant profile has no valid email address. Ask applicant to add an email or enter one to retry."
    );
  }

  const config = resolveGmailOAuthConfig(origin);
  if (!config.configured) {
    return failRecord(
      "Gmail OAuth is not configured on the server (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)."
    );
  }

  const refreshToken =
    stored?.refreshToken || process.env.GMAIL_REFRESH_TOKEN?.trim() || "";
  if (!refreshToken) {
    return failRecord(
      "Admin Gmail is not connected yet. Connect Admin Gmail in Admin Dashboard and click Retry Email."
    );
  }

  try {
    const client = createGmailOAuthClient(config);
    client.setCredentials({
      refresh_token: refreshToken,
      access_token: stored?.accessToken,
      expiry_date: stored?.expiryDate,
    });

    const tokenResponse = await client.getAccessToken();
    const accessToken = tokenResponse?.token;
    if (!accessToken) {
      return failRecord("Could not obtain a Gmail OAuth access token. Reconnect Admin Gmail.");
    }

    const mimeLines = [
      ...(senderEmail ? [`From: HaqDaar Admin <${senderEmail}>`] : []),
      `To: ${recipientEmail}`,
      `Subject: ${encodeSubjectHeader(subject)}`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      body,
    ];
    const raw = Buffer.from(mimeLines.join("\r\n"), "utf8").toString("base64url");

    const gmailRes = await fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
      }
    );

    const text = await gmailRes.text();
    let parsed: { id?: string; error?: { message?: string } } = {};
    try {
      parsed = JSON.parse(text) as { id?: string; error?: { message?: string } };
    } catch {
      // Ignore non-JSON error body
    }

    if (!gmailRes.ok) {
      return failRecord(
        parsed.error?.message || `Gmail API returned HTTP ${gmailRes.status}.`
      );
    }

    return {
      status: "sent",
      recipientEmail,
      senderEmail,
      subject,
      error: null,
      attempts: prevAttempts + 1,
      lastAttemptAt: now,
      sentAt: now,
      messageId: parsed.id ?? null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return failRecord(message || "Unexpected Gmail API failure.");
  }
}
