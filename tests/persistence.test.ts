import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  getApplicationById,
  getSchemeById,
  getUploadedDocumentFile,
  getUserProfile,
  loadPersistedStore,
  resetStore,
  saveApplication,
  saveScheme,
  saveUserProfile,
  setDocumentVerification,
} from "../src/store.js";
import type { Scheme, SchemeApplication, UserProfile } from "../src/types.js";

describe("HaqDaar Persistent Store across restarts/deployments", () => {
  let tmpDir = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "haqdaar-persist-"));
    loadPersistedStore(tmpDir);
  });

  after(() => {
    resetStore();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures
    }
  });

  it("retains uploaded schemes, profiles, approved applications, and attached documents after reload", () => {
    const customScheme: Scheme = {
      id: "custom-state-pension",
      schemeName: "State Artisan Pension",
      benefit: "INR 2,000 monthly pension",
      rules: [],
      exclusions: [],
      documents: ["Artisan card"],
      howToApply: "Apply online",
      sourceFile: "artisan.pdf",
      approved: true,
    };
    saveScheme(customScheme);

    const profile: UserProfile = {
      userId: "persist-user-1",
      name: "Joshitha Demo",
      age: 20,
      dateOfBirth: "2006-01-01",
      gender: "female",
      state: "Telangana",
      district: "Medchal",
      email: "joshitha@example.com",
      phone: "9000000002",
      occupation: "student",
      annualIncome: 160000,
      category: "OBC",
      student: true,
      disability: false,
      landOwned: 0,
      taxpayer: false,
      aadhaarLast4: "4321",
      panLast4: "111A",
      rationCardLast4: "",
      abhaLast4: "",
      updatedAt: "2026-12-28T09:00:00.000Z",
    };
    saveUserProfile(profile);

    setDocumentVerification(
      "persist-user-1",
      "custom-state-pension",
      {
        fileId: "doc_persist_001",
        documentName: "Artisan card",
        fileName: "artisan_card.pdf",
        mimeType: "application/pdf",
        verified: true,
        detectedType: "Artisan card",
        ocrSummary: "Artisan ID 99",
        reason: "Matched",
        verifiedAt: "2026-12-28T09:05:00.000Z",
      },
      Buffer.from("PDF-BYTES-ARTISAN")
    );

    const approvedApp: SchemeApplication = {
      id: "app_persist_001",
      userId: "persist-user-1",
      schemeId: "custom-state-pension",
      schemeName: "State Artisan Pension",
      status: "Approved",
      checkedDocuments: ["Artisan card"],
      requiredDocuments: ["Artisan card"],
      verifiedDocuments: [
        {
          fileId: "doc_persist_001",
          documentName: "Artisan card",
          fileName: "artisan_card.pdf",
          mimeType: "application/pdf",
          verified: true,
          detectedType: "Artisan card",
          ocrSummary: "Artisan ID 99",
          reason: "Matched",
          verifiedAt: "2026-12-28T09:05:00.000Z",
        },
      ],
      consentAccepted: true,
      decisionReason: "Approved after OCR & rule check.",
      missingDocuments: [],
      decidedBy: "admin",
      decidedAt: "2026-12-28T09:10:00.000Z",
      profileSnapshot: profile,
      evaluationSnapshot: {
        schemeId: "custom-state-pension",
        schemeName: "State Artisan Pension",
        benefit: "INR 2,000 monthly pension",
        sourceFile: "artisan.pdf",
        isSample: false,
        status: "Eligible",
        reasons: ["Eligible"],
        missingFields: [],
        manualChecks: [],
        proofs: [],
        documents: ["Artisan card"],
        howToApply: "Apply online",
      },
      createdAt: "2026-12-28T09:06:00.000Z",
      updatedAt: "2026-12-28T09:10:00.000Z",
    };
    saveApplication(approvedApp);

    // Simulate process restart / new deployment loading from same directory
    loadPersistedStore(tmpDir);

    assert.equal(getSchemeById("custom-state-pension")?.schemeName, "State Artisan Pension");
    assert.equal(getUserProfile("persist-user-1").name, "Joshitha Demo");

    const reloadedApp = getApplicationById("app_persist_001");
    assert.equal(reloadedApp?.status, "Approved");
    assert.equal(reloadedApp?.decisionReason, "Approved after OCR & rule check.");

    const reloadedDoc = getUploadedDocumentFile("doc_persist_001");
    assert.equal(reloadedDoc?.fileName, "artisan_card.pdf");
    assert.equal(reloadedDoc?.buffer.toString("utf8"), "PDF-BYTES-ARTISAN");
  });
});
