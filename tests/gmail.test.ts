import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { AuthConfig } from "../src/auth.js";
import type { DocumentOcrVerifier } from "../src/gemini.js";
import { buildDecisionEmailContent, type DecisionEmailSender } from "../src/gmail.js";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

const TEST_AUTH: AuthConfig = {
  adminUsername: "admin",
  adminPassword: "gmail-test-password",
  usingDefaultAdmin: false,
  sessionSecret: "gmail-test-session-secret",
  isProduction: false,
};

const mockOcrVerifier: DocumentOcrVerifier = async ({
  fileName,
  mimeType,
  expectedDocument,
}) => ({
  modelUsed: "mock-ocr",
  verification: {
    documentName: expectedDocument,
    fileName,
    mimeType,
    verified: true,
    detectedType: expectedDocument,
    ocrSummary: `Demo ${expectedDocument}`,
    reason: "Matched",
    verifiedAt: new Date().toISOString(),
  },
});

async function uploadDoc(
  baseUrl: string,
  userId: string,
  schemeId: string,
  documentName: string,
  fileName: string
) {
  const form = new FormData();
  form.append("schemeId", schemeId);
  form.append("documentName", documentName);
  form.append(
    "file",
    new Blob([`demo-${fileName}`], { type: "application/pdf" }),
    fileName
  );
  return fetch(`${baseUrl}/api/user/verify-document`, {
    method: "POST",
    headers: { "x-user-id": userId },
    body: form,
  });
}

describe("HaqDaar Step 7: Gmail Notification Content, Failure Reporting & Retry", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;
  let shouldFailSend = true;
  let capturedEmailBody = "";

  const mockDecisionEmailSender: DecisionEmailSender = async ({
    application,
    notification,
    overrideRecipientEmail,
  }) => {
    const recipient = (
      overrideRecipientEmail ??
      application.profileSnapshot.email ??
      ""
    ).trim();
    const { subject, body } = buildDecisionEmailContent(application, notification);
    capturedEmailBody = body;
    const attempts = (application.emailStatus?.attempts ?? 0) + 1;
    const now = new Date().toISOString();

    if (shouldFailSend || !recipient) {
      return {
        status: "failed",
        recipientEmail: recipient,
        senderEmail: "admin@gmail.com",
        subject,
        error: "Simulated Gmail API temporary outage",
        attempts,
        lastAttemptAt: now,
        sentAt: null,
        messageId: null,
      };
    }

    return {
      status: "sent",
      recipientEmail: recipient,
      senderEmail: "admin@gmail.com",
      subject,
      error: null,
      attempts,
      lastAttemptAt: now,
      sentAt: now,
      messageId: "gmail_msg_12345",
    };
  };

  before(async () => {
    resetStore();
    const app = createApp({
      authConfig: TEST_AUTH,
      verifyDocumentOcr: mockOcrVerifier,
      sendDecisionEmail: mockDecisionEmailSender,
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });

  after(async () => {
    resetStore();
    await closeServer();
  });

  it("includes scheme, decision, reason, missing docs, and next step; surfaces failure and supports retry", async () => {
    const userId = "gmail-applicant-1";
    const userHeaders = {
      "Content-Type": "application/json",
      "x-user-id": userId,
    };

    // Unauthenticated gmail status must fail (401)
    const unauthStatus = await fetch(`${baseUrl}/api/manager/gmail/status`);
    assert.equal(unauthStatus.status, 401);

    await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        name: "Sita Demo",
        age: 19,
        gender: "female",
        email: "sita.demo@gmail.com",
        occupation: "student",
        annualIncome: 75000,
        student: true,
        disability: false,
        landOwned: 0,
        taxpayer: false,
      }),
    });

    await uploadDoc(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "School / College bonafide student certificate",
      "bonafide.pdf"
    );
    await uploadDoc(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "Annual family income certificate",
      "income.pdf"
    );

    const applyRes = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({
        schemeId: "sample-student-scholarship",
        checkedDocuments: [
          "School / College bonafide student certificate",
          "Annual family income certificate",
        ],
        consentAccepted: true,
      }),
    });
    const { application } = (await applyRes.json()) as {
      application: { id: string };
    };

    // Admin signs in
    const loginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: TEST_AUTH.adminUsername,
        password: TEST_AUTH.adminPassword,
      }),
    });
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const adminHeaders = {
      Cookie: cookie,
      "Content-Type": "application/json",
    };

    // First decision attempt triggers simulated Gmail failure, yet saves decision + in-app notification
    shouldFailSend = true;
    const declineRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/decision`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "Declined",
          reason: "Please attach caste/category certificate.",
          missingDocuments: ["Category certificate (if applicable)"],
        }),
      }
    );
    assert.equal(declineRes.status, 200);
    const declineData = (await declineRes.json()) as {
      application: { status: string; emailStatus: { status: string; error: string; attempts: number } };
      emailStatus: { status: string; error: string };
    };
    assert.equal(declineData.application.status, "Declined");
    assert.equal(declineData.emailStatus.status, "failed");
    assert.match(declineData.emailStatus.error, /Simulated Gmail API temporary outage/);
    assert.match(capturedEmailBody, /Post-Matric Student Scholarship/);
    assert.match(capturedEmailBody, /Declined/);
    assert.match(capturedEmailBody, /Please attach caste\/category certificate/);
    assert.match(capturedEmailBody, /Category certificate \(if applicable\)/);
    assert.match(capturedEmailBody, /Next step:/);

    // Retry email succeeds when Gmail recovers
    shouldFailSend = false;
    const retryRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/retry-email`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ recipientEmail: "sita.demo@gmail.com" }),
      }
    );
    assert.equal(retryRes.status, 200);
    const retryData = (await retryRes.json()) as {
      emailStatus: { status: string; attempts: number; messageId: string };
    };
    assert.equal(retryData.emailStatus.status, "sent");
    assert.equal(retryData.emailStatus.attempts, 2);
    assert.equal(retryData.emailStatus.messageId, "gmail_msg_12345");
  });
});
