import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { AuthConfig } from "../src/auth.js";
import type { DocumentOcrVerifier } from "../src/gemini.js";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

const TEST_AUTH: AuthConfig = {
  adminUsername: "admin",
  adminPassword: "admin-test-password",
  usingDefaultAdmin: false,
  sessionSecret: "user-history-test-secret",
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
    ocrSummary: `Verified ${expectedDocument}`,
    reason: "Matched",
    verifiedAt: new Date().toISOString(),
  },
});

async function uploadDoc(
  baseUrl: string,
  cookie: string,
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
    headers: { Cookie: cookie },
    body: form,
  });
}

describe("HaqDaar User History & Profile Discard After Apply", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    resetStore();
    const app = createApp({
      authConfig: TEST_AUTH,
      verifyDocumentOcr: mockOcrVerifier,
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

  it("discards profile details after applying while preserving past applications on user re-login", async () => {
    // 1. User registers an account
    const regRes = await fetch(`${baseUrl}/api/auth/user/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "kiran_user",
        password: "pass1234",
        displayName: "Kiran Demo",
        email: "kiran@example.com",
      }),
    });
    assert.equal(regRes.status, 201);
    const cookie1 = (regRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    assert.ok(cookie1);

    // 2. Save profile details & verify mandatory documents
    const putProf = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({
        name: "Kiran Demo",
        age: 21,
        gender: "male",
        occupation: "student",
        annualIncome: 85000,
        student: true,
        taxpayer: false,
      }),
    });
    assert.equal(putProf.status, 200);

    await uploadDoc(
      baseUrl,
      cookie1,
      "sample-student-scholarship",
      "School / College bonafide student certificate",
      "bonafide.pdf"
    );
    await uploadDoc(
      baseUrl,
      cookie1,
      "sample-student-scholarship",
      "Annual family income certificate",
      "income.pdf"
    );

    // 3. Apply for eligible scheme -> profile must be discarded automatically
    const applyRes = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({
        schemeId: "sample-student-scholarship",
        checkedDocuments: [
          "School / College bonafide student certificate",
          "Annual family income certificate",
        ],
        consentAccepted: true,
      }),
    });
    assert.equal(applyRes.status, 201);

    const afterApplyProfile = (await (
      await fetch(`${baseUrl}/api/user/profile`, { headers: { Cookie: cookie1 } })
    ).json()) as {
      profile: { name: string; age: number | null; annualIncome: number | null; updatedAt: string };
    };
    assert.equal(afterApplyProfile.profile.name, "");
    assert.equal(afterApplyProfile.profile.age, null);
    assert.equal(afterApplyProfile.profile.annualIncome, null);
    assert.equal(afterApplyProfile.profile.updatedAt, "");

    // 4. Logout, then log back in as same user -> past applications & snapshot remain visible
    await fetch(`${baseUrl}/api/auth/user/logout`, {
      method: "POST",
      headers: { Cookie: cookie1 },
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/user/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "kiran_user",
        password: "pass1234",
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie2 = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const appsRes = await fetch(`${baseUrl}/api/user/applications`, {
      headers: { Cookie: cookie2 },
    });
    assert.equal(appsRes.status, 200);
    const appsData = (await appsRes.json()) as {
      applications: Array<{
        schemeId: string;
        status: string;
        profileSnapshot: { name: string; age: number };
      }>;
    };
    assert.equal(appsData.applications.length, 1);
    assert.equal(appsData.applications[0]?.schemeId, "sample-student-scholarship");
    assert.equal(appsData.applications[0]?.profileSnapshot.name, "Kiran Demo");
    assert.equal(appsData.applications[0]?.profileSnapshot.age, 21);
  });
});
