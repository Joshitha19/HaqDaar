import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { AuthConfig } from "../src/auth.js";
import type { DocumentOcrVerifier } from "../src/gemini.js";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

const TEST_AUTH: AuthConfig = {
  adminUsername: "admin",
  adminPassword: "test-password-123",
  usingDefaultAdmin: false,
  sessionSecret: "test-session-secret-step-5",
  isProduction: false,
};

const mockOcrVerifier: DocumentOcrVerifier = async ({
  fileName,
  mimeType,
  expectedDocument,
}) => ({
  modelUsed: "mock-ocr-step5",
  verification: {
    documentName: expectedDocument,
    fileName,
    mimeType,
    verified: true,
    detectedType: expectedDocument,
    ocrSummary: `Demo verified ${expectedDocument}`,
    reason: "OCR confirmed match.",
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

describe("HaqDaar Step 5: Admin Review, Applicant Counts, Re-check & Decision", () => {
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

  it("blocks unauthenticated admin review calls and enforces decline reason, re-check, and applicant counts", async () => {
    const userId = "ravi-applicant";
    const userHeaders = {
      "Content-Type": "application/json",
      "x-user-id": userId,
    };

    // Unauthenticated admin review routes must return 401
    const unauthApplicants = await fetch(
      `${baseUrl}/api/manager/schemes/sample-student-scholarship/applicants`
    );
    assert.equal(unauthApplicants.status, 401);

    // User creates eligible profile, verifies mandatory docs, and applies
    await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        name: "Ravi Kumar",
        age: 19,
        gender: "male",
        state: "Telangana",
        district: "Warangal",
        occupation: "student",
        annualIncome: 80000,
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
    assert.equal(applyRes.status, 201);
    const { application } = (await applyRes.json()) as {
      application: {
        id: string;
        verifiedDocuments: Array<{ fileId?: string; fileName: string }>;
      };
    };
    const bonafideFileId = application.verifiedDocuments[0]?.fileId ?? "";
    assert.ok(bonafideFileId);

    // Unauthenticated document fetch must fail (401)
    const unauthDoc = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/documents/${bonafideFileId}`
    );
    assert.equal(unauthDoc.status, 401);

    // Admin signs in
    const loginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: TEST_AUTH.adminUsername,
        password: TEST_AUTH.adminPassword,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.ok(cookie);
    const adminHeaders = {
      Cookie: cookie,
      "Content-Type": "application/json",
    };

    // Authenticated admin can open attached document inline
    const adminDocRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/documents/${bonafideFileId}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(adminDocRes.status, 200);
    assert.match(adminDocRes.headers.get("content-type") ?? "", /application\/pdf/);
    assert.match(adminDocRes.headers.get("content-disposition") ?? "", /^inline;/);
    assert.equal(await adminDocRes.text(), "demo-bonafide.pdf");

    // Schemes list shows Pending: 1 for sample-student-scholarship
    const schemesRes = await fetch(`${baseUrl}/api/manager/schemes`, {
      headers: { Cookie: cookie },
    });
    const schemesData = (await schemesRes.json()) as {
      schemes: Array<{
        id: string;
        applicantCounts: {
          pending: number;
          approved: number;
          declined: number;
          total: number;
        };
      }>;
    };
    const scholarship = schemesData.schemes.find(
      (s) => s.id === "sample-student-scholarship"
    );
    assert.ok(scholarship);
    assert.deepEqual(scholarship.applicantCounts, {
      pending: 1,
      approved: 0,
      declined: 0,
      total: 1,
    });

    // Applicants endpoint returns Ravi's application
    const applicantsRes = await fetch(
      `${baseUrl}/api/manager/schemes/sample-student-scholarship/applicants`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(applicantsRes.status, 200);
    const applicantsData = (await applicantsRes.json()) as {
      applicants: Array<{ id: string }>;
    };
    assert.equal(applicantsData.applicants.length, 1);
    assert.equal(applicantsData.applicants[0]?.id, application.id);

    // Decline without reason must fail (400)
    const blankDecline = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/decision`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ decision: "Declined", reason: "   " }),
      }
    );
    assert.equal(blankDecline.status, 400);

    // Decline with reason and missing document succeeds
    const declineRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/decision`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "Declined",
          reason: "Please also provide category certificate for verification.",
          missingDocuments: ["Category certificate (if applicable)"],
        }),
      }
    );
    assert.equal(declineRes.status, 200);
    const declinedBody = (await declineRes.json()) as {
      application: {
        status: string;
        decisionReason: string;
        missingDocuments: string[];
      };
    };
    assert.equal(declinedBody.application.status, "Declined");
    assert.deepEqual(declinedBody.application.missingDocuments, [
      "Category certificate (if applicable)",
    ]);

    // User profile changes (taxpayer: true) -> Admin Re-check eligibility catches Not eligible
    await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        name: "Ravi Kumar",
        age: 19,
        student: true,
        annualIncome: 80000,
        taxpayer: true,
      }),
    });

    const recheckRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/recheck`,
      { method: "POST", headers: { Cookie: cookie } }
    );
    assert.equal(recheckRes.status, 200);
    const recheckData = (await recheckRes.json()) as {
      evaluation: { status: string };
    };
    assert.equal(recheckData.evaluation.status, "Not eligible");

    // Restore taxpayer: false, re-check shows Eligible, then Approve (HaqDaar pre-check)
    await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        name: "Ravi Kumar",
        age: 19,
        student: true,
        annualIncome: 80000,
        taxpayer: false,
      }),
    });

    const recheckOk = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/recheck`,
      { method: "POST", headers: { Cookie: cookie } }
    );
    const recheckOkData = (await recheckOk.json()) as {
      evaluation: { status: string };
    };
    assert.equal(recheckOkData.evaluation.status, "Eligible");

    const approveRes = await fetch(
      `${baseUrl}/api/manager/applications/${application.id}/decision`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "Approved",
          reason: "All rules and OCR documents verified.",
        }),
      }
    );
    assert.equal(approveRes.status, 200);

    // Confirm scheme applicant counts reflect Approved: 1
    const finalSchemesRes = await fetch(`${baseUrl}/api/manager/schemes`, {
      headers: { Cookie: cookie },
    });
    const finalSchemesData = (await finalSchemesRes.json()) as {
      schemes: Array<{
        id: string;
        applicantCounts: {
          pending: number;
          approved: number;
          declined: number;
          total: number;
        };
      }>;
    };
    const finalScholarship = finalSchemesData.schemes.find(
      (s) => s.id === "sample-student-scholarship"
    );
    assert.deepEqual(finalScholarship?.applicantCounts, {
      pending: 0,
      approved: 1,
      declined: 0,
      total: 1,
    });

    // Step 6: Verify in-app notifications saved for both Decline and Approve decisions
    const notifRes = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { "x-user-id": userId },
    });
    assert.equal(notifRes.status, 200);
    const notifData = (await notifRes.json()) as {
      unreadCount: number;
      notifications: Array<{
        id: string;
        schemeName: string;
        decision: string;
        reason: string;
        missingDocuments: string[];
        nextStep: string;
        read: boolean;
      }>;
    };
    assert.equal(notifData.unreadCount, 2);
    assert.equal(notifData.notifications.length, 2);
    const latestNotif = notifData.notifications[0]!;
    assert.equal(latestNotif.decision, "Approved");
    assert.ok(latestNotif.nextStep.length > 0);

    const markOneRes = await fetch(
      `${baseUrl}/api/user/notifications/${latestNotif.id}/read`,
      { method: "POST", headers: { "x-user-id": userId } }
    );
    assert.equal(markOneRes.status, 200);

    const afterMarkOne = await (
      await fetch(`${baseUrl}/api/user/notifications`, {
        headers: { "x-user-id": userId },
      })
    ).json() as { unreadCount: number };
    assert.equal(afterMarkOne.unreadCount, 1);

    const markAllRes = await fetch(`${baseUrl}/api/user/notifications/read-all`, {
      method: "POST",
      headers: { "x-user-id": userId },
    });
    assert.equal(markAllRes.status, 200);
    const markAllData = (await markAllRes.json()) as { unreadCount: number };
    assert.equal(markAllData.unreadCount, 0);
  });
});
