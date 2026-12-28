export type PrimitiveValue = string | number | boolean;

export type Operator = "==" | "!=" | ">=" | "<=" | "in";

export type DecisionStatus = "Eligible" | "Not eligible" | "Need more info";

export type EvalOutcome = "PASS" | "FAIL" | "UNKNOWN";

export interface ConditionRule {
  kind: "condition";
  field: string;
  label?: string;
  operator: Operator;
  value: PrimitiveValue | PrimitiveValue[];
  unit: string | null;
  sourceQuote: string;
  pageNumber: number;
}

export interface ManualCheckRule {
  kind: "manual_check";
  description: string;
  field?: string;
  sourceQuote: string;
  pageNumber: number;
}

export interface RuleGroup {
  kind: "group";
  logic: "AND" | "OR";
  items: RuleNode[];
  label?: string;
  sourceQuote?: string;
  pageNumber?: number;
}

export type RuleNode = ConditionRule | ManualCheckRule | RuleGroup;

export interface Scheme {
  id: string;
  schemeName: string;
  benefit: string;
  rules: RuleNode[];
  exclusions: RuleNode[];
  documents: string[];
  howToApply: string;
  sourceFile: string;
  approved: boolean;
  isSample?: boolean;
}

export type CitizenProfile = Record<string, PrimitiveValue | null | undefined>;

export interface RuleEvaluation {
  role: "rule" | "exclusion";
  kind: "condition" | "manual_check" | "group";
  ruleSummary: string;
  field?: string;
  actualValue?: PrimitiveValue | null;
  result: EvalOutcome;
  reason: string;
  sourceQuote: string;
  pageNumber: number | null;
  children?: RuleEvaluation[];
}

export interface SchemeEvaluation {
  schemeId: string;
  schemeName: string;
  benefit: string;
  sourceFile: string;
  isSample: boolean;
  status: DecisionStatus;
  reasons: string[];
  missingFields: string[];
  manualChecks: RuleEvaluation[];
  proofs: RuleEvaluation[];
  documents: string[];
  howToApply: string;
}

export interface RequiredFieldSpec {
  field: string;
  label: string;
  inputType: "number" | "boolean" | "select" | "text";
  unit: string | null;
  options: string[];
}

export interface UserProfile {
  userId: string;
  name: string;
  age: number | null;
  dateOfBirth: string;
  gender: string;
  state: string;
  district: string;
  email: string;
  phone: string;
  occupation: string;
  annualIncome: number | null;
  category: string;
  student: boolean | null;
  disability: boolean | null;
  landOwned: number | null;
  taxpayer: boolean | null;
  aadhaarLast4: string;
  panLast4: string;
  rationCardLast4: string;
  abhaLast4: string;
  updatedAt: string;
}

export type ApplicationStatus = "Pending" | "Approved" | "Declined";

export interface DocumentVerificationRecord {
  fileId?: string;
  documentName: string;
  fileName: string;
  mimeType: string;
  verified: boolean;
  detectedType: string;
  ocrSummary: string;
  reason: string;
  verifiedAt: string;
}

export interface EmailDeliveryRecord {
  status: "not_sent" | "sent" | "failed";
  recipientEmail: string;
  senderEmail: string | null;
  subject: string;
  error: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  sentAt: string | null;
  messageId: string | null;
}

export interface AdminGmailConnection {
  connectedEmail: string;
  refreshToken: string;
  accessToken?: string;
  expiryDate?: number;
  updatedAt: string;
}

export interface SchemeApplication {
  id: string;
  userId: string;
  schemeId: string;
  schemeName: string;
  status: ApplicationStatus;
  checkedDocuments: string[];
  requiredDocuments: string[];
  verifiedDocuments: DocumentVerificationRecord[];
  consentAccepted: boolean;
  decisionReason: string;
  missingDocuments: string[];
  decidedBy: string | null;
  decidedAt: string | null;
  profileSnapshot: UserProfile;
  evaluationSnapshot: SchemeEvaluation;
  emailStatus?: EmailDeliveryRecord;
  createdAt: string;
  updatedAt: string;
}

export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface UserNotification {
  id: string;
  userId: string;
  applicationId: string;
  schemeId: string;
  schemeName: string;
  decision: "Approved" | "Declined";
  reason: string;
  missingDocuments: string[];
  nextStep: string;
  read: boolean;
  createdAt: string;
}

