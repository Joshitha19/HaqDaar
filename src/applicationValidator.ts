import crypto from "node:crypto";
import { userProfileToSolverProfile } from "./profileValidator.js";
import { evaluateScheme } from "./solver.js";
import type {
  ApplicationStatus,
  DocumentVerificationRecord,
  Scheme,
  SchemeApplication,
  UserNotification,
  UserProfile,
} from "./types.js";

export class ApplicationError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface SubmitApplicationPayload {
  schemeId?: unknown;
  checkedDocuments?: unknown;
  consentAccepted?: unknown;
}

function normalizeCheckedDocuments(
  rawChecked: unknown,
  requiredDocuments: string[]
): string[] {
  if (rawChecked !== undefined && !Array.isArray(rawChecked)) {
    throw new ApplicationError(400, "checkedDocuments must be a list of document names.");
  }
  const allowedSet = new Set(requiredDocuments.map((d) => d.trim()));
  const selected = new Set<string>();

  if (Array.isArray(rawChecked)) {
    for (const item of rawChecked) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (allowedSet.has(trimmed)) {
        selected.add(trimmed);
      }
    }
  }

  return requiredDocuments.filter((doc) => selected.has(doc.trim()));
}

export function isOptionalDocument(documentName: string): boolean {
  return /\(\s*if applicable\s*\)|\(\s*optional\s*\)/i.test(documentName);
}

function validateEligibleSubmission(
  scheme: Scheme | undefined,
  profile: UserProfile,
  payload: SubmitApplicationPayload,
  verifiedRecords: DocumentVerificationRecord[]
) {
  if (!scheme) {
    throw new ApplicationError(404, "Scheme not found.");
  }
  if (!scheme.approved) {
    throw new ApplicationError(400, "Only approved schemes can accept applications.");
  }
  if (payload.consentAccepted !== true) {
    throw new ApplicationError(
      400,
      "Please accept the HaqDaar pre-check consent before submitting."
    );
  }

  const solverProfile = userProfileToSolverProfile(profile);
  const evaluation = evaluateScheme(scheme, solverProfile);
  if (evaluation.status !== "Eligible") {
    throw new ApplicationError(
      400,
      `Apply is allowed for Eligible schemes only. Current status for "${scheme.schemeName}": ${evaluation.status}.`
    );
  }

  const checkedDocuments = normalizeCheckedDocuments(
    payload.checkedDocuments,
    scheme.documents
  );

  const verifiedMap = new Map(
    verifiedRecords.filter((r) => r.verified).map((r) => [r.documentName.trim(), r])
  );

  const missingMandatory = scheme.documents.filter(
    (doc) => !isOptionalDocument(doc) && !verifiedMap.has(doc.trim())
  );
  if (missingMandatory.length > 0) {
    throw new ApplicationError(
      400,
      `Upload and pass OCR verification for all required documents before applying: ${missingMandatory.join(", ")}.`
    );
  }

  const unverifiedChecked = checkedDocuments.filter(
    (doc) => !verifiedMap.has(doc.trim())
  );
  if (unverifiedChecked.length > 0) {
    throw new ApplicationError(
      400,
      `Selected documents must pass OCR verification first: ${unverifiedChecked.join(", ")}.`
    );
  }

  const verifiedDocuments = scheme.documents
    .map((doc) => verifiedMap.get(doc.trim()))
    .filter((rec): rec is DocumentVerificationRecord => Boolean(rec));

  return { evaluation, checkedDocuments, verifiedDocuments };
}

export function buildNewApplication(
  userId: string,
  scheme: Scheme | undefined,
  profile: UserProfile,
  payload: SubmitApplicationPayload,
  verifiedRecords: DocumentVerificationRecord[]
): SchemeApplication {
  const { evaluation, checkedDocuments, verifiedDocuments } =
    validateEligibleSubmission(scheme, profile, payload, verifiedRecords);
  const verifiedScheme = scheme!;
  const now = new Date().toISOString();

  return {
    id: `app_${crypto.randomUUID().slice(0, 8)}`,
    userId,
    schemeId: verifiedScheme.id,
    schemeName: verifiedScheme.schemeName,
    status: "Pending",
    checkedDocuments,
    requiredDocuments: [...verifiedScheme.documents],
    verifiedDocuments,
    consentAccepted: true,
    decisionReason: "",
    missingDocuments: [],
    decidedBy: null,
    decidedAt: null,
    profileSnapshot: structuredClone(profile),
    evaluationSnapshot: evaluation,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildReappliedApplication(
  existing: SchemeApplication,
  scheme: Scheme | undefined,
  profile: UserProfile,
  payload: SubmitApplicationPayload,
  verifiedRecords: DocumentVerificationRecord[]
): SchemeApplication {
  const { evaluation, checkedDocuments, verifiedDocuments } =
    validateEligibleSubmission(scheme, profile, payload, verifiedRecords);
  const verifiedScheme = scheme!;
  const now = new Date().toISOString();

  return {
    ...existing,
    schemeName: verifiedScheme.schemeName,
    status: "Pending",
    checkedDocuments,
    requiredDocuments: [...verifiedScheme.documents],
    verifiedDocuments,
    consentAccepted: true,
    decisionReason: "",
    missingDocuments: [],
    decidedBy: null,
    decidedAt: null,
    profileSnapshot: structuredClone(profile),
    evaluationSnapshot: evaluation,
    updatedAt: now,
  };
}

export interface AdminDecisionPayload {
  decision?: unknown;
  reason?: unknown;
  missingDocuments?: unknown;
}

export function buildAdminDecisionApplication(
  existing: SchemeApplication,
  adminUsername: string,
  payload: AdminDecisionPayload
): SchemeApplication {
  const decision = payload.decision;
  if (decision !== "Approved" && decision !== "Declined") {
    throw new ApplicationError(400, "decision must be 'Approved' or 'Declined'.");
  }

  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (decision === "Declined" && !reason) {
    throw new ApplicationError(
      400,
      "Please enter a reason before declining this application."
    );
  }

  let missingDocuments: string[] = [];
  if (decision === "Declined") {
    if (payload.missingDocuments !== undefined && !Array.isArray(payload.missingDocuments)) {
      throw new ApplicationError(400, "missingDocuments must be a list of document names.");
    }
    if (Array.isArray(payload.missingDocuments)) {
      const seen = new Set<string>();
      for (const item of payload.missingDocuments) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          missingDocuments.push(trimmed);
        }
      }
    }
  }

  const now = new Date().toISOString();
  const nextStatus: ApplicationStatus = decision;

  return {
    ...existing,
    status: nextStatus,
    decisionReason: reason,
    missingDocuments,
    decidedBy: adminUsername,
    decidedAt: now,
    updatedAt: now,
  };
}

export function buildDecisionNotification(
  application: SchemeApplication,
  scheme: Scheme | undefined
): UserNotification {
  const decision =
    application.status === "Approved" ? "Approved" : "Declined";
  const nextStep =
    decision === "Approved"
      ? scheme?.howToApply?.trim() ||
        "Proceed with your HaqDaar pre-check summary to the official department office."
      : "Review the reason and missing documents, update your profile or documents, and click Fix & Reapply in My Applications.";

  return {
    id: `notif_${crypto.randomUUID().slice(0, 8)}`,
    userId: application.userId,
    applicationId: application.id,
    schemeId: application.schemeId,
    schemeName: application.schemeName,
    decision,
    reason: application.decisionReason,
    missingDocuments: [...application.missingDocuments],
    nextStep,
    read: false,
    createdAt: new Date().toISOString(),
  };
}
