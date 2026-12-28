import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { DocumentOcrVerifier } from "../src/gemini.js";
import { createApp } from "../src/server.js";
import { getApplicationById, resetStore, saveApplication } from "../src/store.js";

const mockOcrVerifier: DocumentOcrVerifier = async ({
  fileName,
  mimeType,
  expectedDocument,
}) => {
  const lowerFile = fileName.toLowerCase();
  const lowerExpected = expectedDocument.toLowerCase();

  const matches =
    (lowerExpected.includes("bonafide") && lowerFile.includes("bonafide")) ||
    (lowerExpected.includes("income") && lowerFile.includes("income")) ||
    (lowerExpected.includes("category") && lowerFile.includes("category"));

  return {
    modelUsed: "mock-ocr-test",
    verification: {
      documentName: expectedDocument,
      fileName,
      mimeType,
      verified: matches,
      detectedType: matches
        ? expectedDocument
        : "Electricity Bill (Unrelated Document)",
      ocrSummary: matches
        ? `Demo certificate matching ${expectedDocument}`
        : "BESCOM monthly electricity bill",
      reason: matches
        ? "OCR text matches the required certificate."
        : "Document text shows an electricity bill, not the requested certificate.",
      verifiedAt: new Date().toISOString(),
    },
  };
};

async function uploadForOcr(
  baseUrl: string,
  userId: string,
  schemeId: string,
  documentName: string,
  fileName: string,
  mimeType = "application/pdf"
) {
  const form = new FormData();
  form.append("schemeId", schemeId);
  form.append("documentName", documentName);
  form.append("file", new Blob([`demo-bytes-${fileName}`], { type: mimeType }), fileName);

  return fetch(`${baseUrl}/api/user/verify-document`, {
    method: "POST",
    headers: { "x-user-id": userId },
    body: form,
  });
}

describe("HaqDaar Step 4: Document OCR Verification, Apply & My Applications", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    resetStore();
    const app = createApp({ verifyDocumentOcr: mockOcrVerifier });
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

  it("blocks applying before required OCR uploads pass, rejects mismatched uploads, and succeeds once verified", async () => {
    const userId = "student-applicant-1";
    const userHeaders = {
      "Content-Type": "application/json",
      "x-user-id": userId,
    };

    const profileRes = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        name: "Asha Student",
        age: 20,
        gender: "female",
        occupation: "student",
        annualIncome: 90000,
        student: true,
        disability: false,
        landOwned: 0,
        taxpayer: false,
      }),
    });
    assert.equal(profileRes.status, 200);

    // Non-eligible scheme must fail
    const notEligibleApply = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({
        schemeId: "sample-senior-pension",
        checkedDocuments: [],
        consentAccepted: true,
      }),
    });
    assert.equal(notEligibleApply.status, 400);

    // Trying to apply without uploading required documents must fail
    const unverifiedApply = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({
        schemeId: "sample-student-scholarship",
        checkedDocuments: ["School / College bonafide student certificate"],
        consentAccepted: true,
      }),
    });
    assert.equal(unverifiedApply.status, 400);

    // Wrong document upload fails OCR check (422)
    const wrongDocRes = await uploadForOcr(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "School / College bonafide student certificate",
      "electricity_bill.png",
      "image/png"
    );
    assert.equal(wrongDocRes.status, 422);
    const wrongBody = (await wrongDocRes.json()) as { ok: boolean; error: string };
    assert.equal(wrongBody.ok, false);
    assert.match(wrongBody.error, /Upload failed:/i);

    // Correct mandatory document uploads pass OCR check (200)
    const okBonafide = await uploadForOcr(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "School / College bonafide student certificate",
      "bonafide_certificate.pdf"
    );
    assert.equal(okBonafide.status, 200);

    const okIncome = await uploadForOcr(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "Annual family income certificate",
      "family_income_certificate.jpg",
      "image/jpeg"
    );
    assert.equal(okIncome.status, 200);

    // Missing consent still fails
    const noConsentApply = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({
        schemeId: "sample-student-scholarship",
        checkedDocuments: [
          "School / College bonafide student certificate",
          "Annual family income certificate",
        ],
        consentAccepted: false,
      }),
    });
    assert.equal(noConsentApply.status, 400);

    // Now valid apply succeeds (201)
    const validApply = await fetch(`${baseUrl}/api/user/applications`, {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({
        schemeId: "sample-student-scholarship",
        checkedDocuments: [
          "School / College bonafide student certificate",
          "Annual family income certificate",
          "Bogus unrequested document",
        ],
        consentAccepted: true,
      }),
    });
    assert.equal(validApply.status, 201);
    const createdBody = (await validApply.json()) as {
      application: {
        id: string;
        status: string;
        checkedDocuments: string[];
        verifiedDocuments: Array<{ documentName: string; verified: boolean }>;
      };
    };
    assert.equal(createdBody.application.status, "Pending");
    assert.deepEqual(createdBody.application.checkedDocuments, [
      "School / College bonafide student certificate",
      "Annual family income certificate",
    ]);
    assert.equal(createdBody.application.verifiedDocuments.length, 2);

    // Duplicate application for same scheme must return 409 Conflict
    const dupApply = await fetch(`${baseUrl}/api/user/applications`, {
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
    assert.equal(dupApply.status, 409);

    // Eligible schemes response includes user's applications
    const eligRes = await fetch(`${baseUrl}/api/user/eligible-schemes`, {
      headers: { "x-user-id": userId },
    });
    const eligData = (await eligRes.json()) as {
      applications: Array<{ id: string }>;
    };
    assert.equal(eligData.applications.length, 1);
    assert.equal(eligData.applications[0]?.id, createdBody.application.id);
  });

  it("supports Fix & Reapply after decline and blocks reapply if profile becomes ineligible", async () => {
    const userId = "student-applicant-1";
    const userHeaders = {
      "Content-Type": "application/json",
      "x-user-id": userId,
    };

    const listRes = await fetch(`${baseUrl}/api/user/applications`, {
      headers: { "x-user-id": userId },
    });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      applications: Array<{ id: string }>;
    };
    const appId = listData.applications[0]?.id ?? "";
    assert.ok(appId);

    // Simulate admin declining the application due to missing optional category certificate
    const existing = getApplicationById(appId)!;
    saveApplication({
      ...existing,
      status: "Declined",
      decisionReason: "Please also attach category certificate.",
      missingDocuments: ["Category certificate (if applicable)"],
      decidedBy: "admin",
      decidedAt: new Date().toISOString(),
    });

    // Verify optional category certificate with OCR and reapply
    const okCategory = await uploadForOcr(
      baseUrl,
      userId,
      "sample-student-scholarship",
      "Category certificate (if applicable)",
      "obc_category_certificate.png",
      "image/png"
    );
    assert.equal(okCategory.status, 200);

    const reapplyRes = await fetch(`${baseUrl}/api/user/applications/${appId}/reapply`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        checkedDocuments: [
          "School / College bonafide student certificate",
          "Annual family income certificate",
          "Category certificate (if applicable)",
        ],
        consentAccepted: true,
      }),
    });
    assert.equal(reapplyRes.status, 200);
    const reappliedBody = (await reapplyRes.json()) as {
      application: {
        status: string;
        decisionReason: string;
        missingDocuments: string[];
        checkedDocuments: string[];
        verifiedDocuments: Array<{ documentName: string }>;
      };
    };
    assert.equal(reappliedBody.application.status, "Pending");
    assert.equal(reappliedBody.application.decisionReason, "");
    assert.deepEqual(reappliedBody.application.missingDocuments, []);
    assert.equal(reappliedBody.application.checkedDocuments.length, 3);
    assert.equal(reappliedBody.application.verifiedDocuments.length, 3);

    // If profile updates and becomes ineligible (taxpayer = true), reapply must fail
    await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({
        age: 20,
        student: true,
        annualIncome: 90000,
        taxpayer: true,
      }),
    });

    const ineligibleReapply = await fetch(
      `${baseUrl}/api/user/applications/${appId}/reapply`,
      {
        method: "PUT",
        headers: userHeaders,
        body: JSON.stringify({
          checkedDocuments: [
            "School / College bonafide student certificate",
            "Annual family income certificate",
          ],
          consentAccepted: true,
        }),
      }
    );
    assert.equal(ineligibleReapply.status, 400);
  });
});
