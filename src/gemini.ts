import { GoogleGenAI } from "@google/genai";
import {
  buildDraftSchemeFromExtraction,
  type RawExtractedScheme,
} from "./schemeValidator.js";
import type { DocumentVerificationRecord, Scheme } from "./types.js";

const VALUE_JSON_SCHEMA = {
  anyOf: [
    { type: "number" },
    { type: "boolean" },
    { type: "string" },
    { type: "array", items: { type: "string" } },
  ],
};

const LEAF_RULE_JSON_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["condition", "manual_check"] },
    field: {
      type: ["string", "null"],
      description:
        "Canonical snake_case citizen field name (e.g. age, annual_household_income, gender, state, occupation, has_bpl_card, has_antyodaya_card, is_government_pensioner, is_income_tax_payer, is_government_employee).",
    },
    label: { type: ["string", "null"] },
    operator: {
      type: ["string", "null"],
      enum: ["==", "!=", ">=", "<=", "in", null],
    },
    value: VALUE_JSON_SCHEMA,
    unit: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    sourceQuote: { type: "string" },
    pageNumber: { type: "integer" },
  },
  required: ["kind", "sourceQuote", "pageNumber"],
};

const RULE_NODE_JSON_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["condition", "manual_check", "group"] },
    field: { type: ["string", "null"] },
    label: { type: ["string", "null"] },
    operator: {
      type: ["string", "null"],
      enum: ["==", "!=", ">=", "<=", "in", null],
    },
    value: VALUE_JSON_SCHEMA,
    unit: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    logic: { type: ["string", "null"], enum: ["AND", "OR", null] },
    items: {
      type: ["array", "null"],
      items: LEAF_RULE_JSON_SCHEMA,
    },
    sourceQuote: { type: "string" },
    pageNumber: { type: "integer" },
  },
  required: ["kind", "sourceQuote", "pageNumber"],
};

const EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    schemeName: { type: "string" },
    benefit: { type: "string" },
    rules: {
      type: "array",
      items: RULE_NODE_JSON_SCHEMA,
    },
    exclusions: {
      type: "array",
      items: RULE_NODE_JSON_SCHEMA,
    },
    documents: {
      type: "array",
      items: { type: "string" },
    },
    howToApply: { type: "string" },
  },
  required: ["schemeName", "benefit", "rules", "exclusions", "documents", "howToApply"],
};

const EXTRACTION_PROMPT = `You are extracting government welfare scheme rules from an official PDF for HaqDaar.
Follow these strict rules:
1. Never invent a rule, document, URL, or link. Extract ONLY what is explicitly stated in the PDF.
2. Keep outputs concise, plain-English, and easy for a citizen or frontline worker to read:
   - "benefit": ONE short headline sentence (under 140 characters), e.g. "Minimum Rs. 1,000/month pension for eligible EPFO members and families".
   - "howToApply": 2-3 short plain-English sentences (under 280 characters) summarizing where and how to apply.
   - "documents": 3-7 short, essential document names (no multi-sentence paragraphs).
3. Every rule and exclusion MUST include a clear plain-English "label", a verbatim "sourceQuote" from the PDF, and the exact 1-indexed "pageNumber".
4. ALWAYS use kind="condition" for core, deterministic eligibility thresholds and exclusions with operator in ["==", "!=", ">=", "<=", "in"]:
   - Numeric threshold (e.g. "age 60 years or above", "income up to Rs 1,20,000"): kind="condition", operator=">=" or "<=", value=60 (number), unit="years" or "INR".
   - Boolean condition (e.g. "must hold a BPL card", "excluded if government employee"): kind="condition", operator="==" or "!=", value=true/false (boolean), unit=null.
   - Category / list (e.g. "farmer or agricultural labourer"): kind="condition", operator="in", value=["farmer", "agricultural_labour"], unit=null.
   - Single text match (e.g. "resident of Karnataka"): kind="condition", operator="==", value="Karnataka", unit=null.
5. Align field names with HaqDaar's standard user profile fields whenever applicable:
   age, gender, state, district, occupation, annual_household_income, category, is_student, has_disability, land_acres, is_income_tax_payer, has_bpl_card, has_antyodaya_card, is_government_employee, is_government_pensioner.
6. CRITICAL — Avoid over-broad OR groups:
   - If a PDF manual describes multiple separate claim types or sub-schemes (for example: primary member pension vs survivor/widow/orphan pension vs disablement pension), extract ONLY the primary applicant's core eligibility rules cleanly.
   - NEVER combine mutually exclusive or different-claimant rules (such as "age >= 58" OR "age <= 24" for children) into a single OR group.
   - Put sub-claim-specific rules, historical cutoffs, legal edge cases (e.g. remarriage, judicial separation, conviction), and administrative verifications (medical board, employer ledger audit) into kind="manual_check" with short 1-sentence descriptions instead of bloating automated fields.
7. Keep rule sets practical and readable (typically 2-6 core rules and 1-4 core exclusions).
8. Never output fields asking for full Aadhaar, PAN, bank account, or phone numbers.`;

const EXCLUDED_MODEL_PATTERNS = [
  "embedding",
  "imagen",
  "veo",
  "lyria",
  "tts",
  "-image",
  "transcribe",
  "robotics",
  "aqa",
  "bisect",
  "customtools",
  "live",
  "native-audio",
  "nano-banana",
  "gemma",
  "deep-research",
  "antigravity-preview",
  "gemini-omni",
  "gemini-4-argon",
  "gemini-2.5-flash",
];

function scoreModelCandidate(modelId: string): number {
  const id = modelId.toLowerCase();
  if (!id.startsWith("gemini-")) return -1;
  if (EXCLUDED_MODEL_PATTERNS.some((pat) => id.includes(pat))) return -1;

  const versionMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
  const major = versionMatch ? Number(versionMatch[1]) : 0;
  const minor = versionMatch && versionMatch[2] ? Number(versionMatch[2]) : 0;

  let score = major * 1000 + minor * 100;

  if (id.includes("-flash") && !id.includes("-lite")) score += 120;
  else if (id.includes("-pro")) score += 110;
  else if (id.includes("-hydrogen")) score += 90;
  else if (id.includes("-neon")) score += 80;
  else if (id.includes("-helium")) score += 75;
  else if (id.includes("-carbon")) score += 40;
  else if (id.includes("-flash-lite")) score += 30;
  else if (id === "gemini-flash-latest") score += 2500;
  else if (id === "gemini-pro-latest") score += 2495;

  if (!id.includes("preview") && !id.includes("exp")) score += 10;
  if (id.includes("-001") || id.includes("-002")) score -= 2;

  return score;
}

let cachedModel: string | null = null;
let cachedCandidates: string[] = [];

export function getApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key ? key : null;
}

export function resetCachedModel(): void {
  cachedModel = null;
  cachedCandidates = [];
}

async function listRankedModels(ai: GoogleGenAI): Promise<string[]> {
  const override = process.env.GEMINI_MODEL?.trim();
  if (override) return [override];
  if (cachedCandidates.length > 0) return cachedCandidates;

  const pager = await ai.models.list({ config: { pageSize: 100 } });
  const candidates: Array<{ id: string; score: number }> = [];

  for await (const model of pager) {
    const rawName = model.name ?? "";
    const id = rawName.replace(/^models\//, "");
    if (!id) continue;

    const actions = model.supportedActions ?? [];
    if (actions.length > 0 && !actions.includes("generateContent")) {
      continue;
    }

    const score = scoreModelCandidate(id);
    if (score >= 0) {
      candidates.push({ id, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const ranked = candidates.map((c) => c.id);
  if (ranked.length === 0) ranked.push("gemini-3.8-flash");
  cachedCandidates = ranked;
  cachedModel = ranked[0] ?? "gemini-3.8-flash";
  return ranked;
}

export async function selectLatestSuitableModel(ai: GoogleGenAI): Promise<string> {
  const override = process.env.GEMINI_MODEL?.trim();
  if (override) return override;
  if (cachedModel) return cachedModel;
  const ranked = await listRankedModels(ai);
  return ranked[0] ?? "gemini-3.8-flash";
}

export async function getGeminiStatus(): Promise<{
  configured: boolean;
  selectedModel: string | null;
  error?: string;
}> {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { configured: false, selectedModel: null };
  }
  try {
    const ai = new GoogleGenAI({ apiKey });
    const selectedModel = await selectLatestSuitableModel(ai);
    return { configured: true, selectedModel };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { configured: true, selectedModel: cachedModel, error: message };
  }
}

async function callGeminiStructured<T>({
  fileBuffer,
  mimeType,
  prompt,
  jsonSchema,
  useGoogleSearch,
  fallbackErrorMessage,
}: {
  fileBuffer?: Buffer;
  mimeType?: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  useGoogleSearch?: boolean;
  fallbackErrorMessage: string;
}): Promise<{ data: T; modelUsed: string }> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Set it in .env or environment variables."
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const candidates = await listRankedModels(ai);
  const parts: Array<Record<string, unknown>> = [];
  if (fileBuffer && mimeType) {
    parts.push({
      inlineData: {
        mimeType,
        data: fileBuffer.toString("base64"),
      },
    });
  }
  parts.push({ text: prompt });

  let lastError: unknown;
  for (const modelUsed of candidates.slice(0, 4)) {
    try {
      const response = await ai.models.generateContent({
        model: modelUsed,
        contents: [
          {
            role: "user",
            parts: parts as never,
          },
        ],
        config: {
          temperature: 0,
          responseMimeType: "application/json",
          responseJsonSchema: jsonSchema,
          ...(useGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
        },
      });

      const text = response.text;
      if (!text) {
        throw new Error("Gemini returned an empty response.");
      }

      cachedModel = modelUsed;
      return { data: JSON.parse(text) as T, modelUsed };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryableModelErr =
        msg.includes("NOT_FOUND") ||
        msg.includes("no longer available") ||
        msg.includes("RESOURCE_EXHAUSTED");
      if (!isRetryableModelErr) {
        throw err;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(fallbackErrorMessage);
}

const DOCUMENT_OCR_JSON_SCHEMA = {
  type: "object",
  properties: {
    isReadableDocument: { type: "boolean" },
    extractedTextSummary: { type: "string" },
    detectedDocumentType: { type: "string" },
    matchesExpectedDocument: { type: "boolean" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    reason: { type: "string" },
  },
  required: [
    "isReadableDocument",
    "extractedTextSummary",
    "detectedDocumentType",
    "matchesExpectedDocument",
    "confidence",
    "reason",
  ],
};

interface RawDocumentOcrCheck {
  isReadableDocument: boolean;
  extractedTextSummary: string;
  detectedDocumentType: string;
  matchesExpectedDocument: boolean;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export interface DocumentOcrInput {
  fileBuffer: Buffer;
  mimeType: string;
  fileName: string;
  expectedDocument: string;
  schemeName: string;
}

export type DocumentOcrVerifier = (
  input: DocumentOcrInput
) => Promise<{ verification: DocumentVerificationRecord; modelUsed: string }>;

export async function verifyDocumentWithGeminiOcr(
  input: DocumentOcrInput
): Promise<{ verification: DocumentVerificationRecord; modelUsed: string }> {
  const prompt = `You are a strict OCR document verifier for HaqDaar (an Indian welfare scheme pre-check demo).
Task:
1. Perform OCR on the uploaded image or PDF and read the actual headings, labels, stamps, and text in the file.
2. Identify what kind of document this actually is ("detectedDocumentType").
3. Compare it against the required document: "${input.expectedDocument}" for scheme "${input.schemeName}".
4. Rules for "matchesExpectedDocument":
   - Return true ONLY if the OCR text genuinely corresponds to "${input.expectedDocument}" (including clear demo/sample certificates of that exact type).
   - Return false if the document is a different certificate/ID (e.g. income certificate uploaded instead of bonafide student certificate), a random photo, blank page, screenshot of something unrelated, or unreadable.
5. Keep "extractedTextSummary" short (under 240 chars, do NOT echo full sensitive ID digits if any appear—mask or omit them) and give a clear 1-sentence "reason".`;

  const { data, modelUsed } = await callGeminiStructured<RawDocumentOcrCheck>({
    fileBuffer: input.fileBuffer,
    mimeType: input.mimeType,
    prompt,
    jsonSchema: DOCUMENT_OCR_JSON_SCHEMA,
    fallbackErrorMessage: "Failed to run OCR document check with Gemini.",
  });

  const matched =
    Boolean(data.isReadableDocument) && Boolean(data.matchesExpectedDocument);

  const verification: DocumentVerificationRecord = {
    documentName: input.expectedDocument,
    fileName: input.fileName,
    mimeType: input.mimeType,
    verified: matched,
    detectedType: (data.detectedDocumentType || "Unknown document").trim(),
    ocrSummary: (data.extractedTextSummary || "").trim().slice(0, 260),
    reason:
      (data.reason || "").trim() ||
      (matched
        ? "OCR confirmed this document matches the requirement."
        : "Uploaded file does not match the required document."),
    verifiedAt: new Date().toISOString(),
  };

  return { verification, modelUsed };
}

export async function extractSchemeFromPdf(
  pdfBuffer: Buffer,
  fileName: string
): Promise<{ draft: Scheme; modelUsed: string }> {
  const { data, modelUsed } = await callGeminiStructured<RawExtractedScheme>({
    fileBuffer: pdfBuffer,
    mimeType: "application/pdf",
    prompt: EXTRACTION_PROMPT,
    jsonSchema: EXTRACTION_JSON_SCHEMA,
    fallbackErrorMessage: "Failed to extract rules with available Gemini models.",
  });

  const draft = buildDraftSchemeFromExtraction(data, fileName);
  return { draft, modelUsed };
}

const LIVE_SCHEMES_BATCH_SCHEMA = {
  type: "object",
  properties: {
    schemes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          schemeName: { type: "string" },
          benefit: { type: "string" },
          sourceUrl: { type: "string" },
          rules: { type: "array", items: RULE_NODE_JSON_SCHEMA },
          exclusions: { type: "array", items: RULE_NODE_JSON_SCHEMA },
          documents: { type: "array", items: { type: "string" } },
          howToApply: { type: "string" },
        },
        required: [
          "schemeName",
          "benefit",
          "sourceUrl",
          "rules",
          "exclusions",
          "documents",
          "howToApply",
        ],
      },
    },
  },
  required: ["schemes"],
};

interface RawLiveSchemeItem extends RawExtractedScheme {
  sourceUrl?: string;
}

export async function fetchLiveSchemesWithGemini({
  category,
  count,
  existingNames = [],
}: {
  category: string;
  count: number;
  existingNames?: string[];
}): Promise<{ drafts: Scheme[]; modelUsed: string }> {
  const safeCount = Math.max(1, Math.min(15, Math.floor(count)));
  const avoidList = existingNames.slice(0, 120).join(" | ");

  const prompt = `Search official Indian government portals (myscheme.gov.in, india.gov.in, scholarships.gov.in, pmjay.gov.in, pmkisan.gov.in, pmaymis.gov.in, pmuy.gov.in, msme.gov.in, udid.gov.in, socialjustice.gov.in, wcd.nic.in) using Google Search for ${safeCount} REAL, active Indian Central or State Government welfare schemes in the category: "${category}".

Strict HaqDaar rules:
1. Every scheme MUST be a real, currently active government scheme verified in your live search results. Include its real official URL in "sourceUrl" (never invent a fake URL or rule).
2. Avoid duplicating these existing schemes: ${avoidList || "None"}.
3. Keep "benefit" to 1 short sentence (<140 chars), "howToApply" to 1-2 short sentences (<240 chars), and "documents" to 3-5 concise document names.
4. For "rules" and "exclusions", ONLY use HaqDaar's standard user profile fields so eligibility works accurately across all Indian citizens:
   age, gender, state, occupation, annual_household_income, category, is_student, has_disability, land_acres, is_income_tax_payer, has_bpl_card, has_antyodaya_card, is_government_employee, is_government_pensioner.
5. CRITICAL accuracy constraints:
   - Scholarship / student schemes MUST require is_student == true (or occupation == "student").
   - Women-only schemes MUST require gender == "female".
   - Farmer / crop schemes MUST require occupation in ["farmer", "agricultural_labour"] or land_acres >= 0.01 (never let a non-farmer student pass).
   - Disability schemes MUST require has_disability == true.
   - Senior citizen schemes MUST require age >= 60 (or the scheme's real age minimum).
   - Put scheme-specific non-standard checks (like Aadhaar seeding, SECC database check, specific course marks >= 80%, no pucca house ownership, MSME Udyam registration) in kind="manual_check" with a short clear description and sourceQuote.
   - Never output fields asking for full Aadhaar, PAN, bank, or phone numbers.
6. Every rule/exclusion must include a factual "sourceQuote" matching the official scheme guidelines and pageNumber (1 if web page).`;

  const { data, modelUsed } = await callGeminiStructured<{
    schemes: RawLiveSchemeItem[];
  }>({
    prompt,
    jsonSchema: LIVE_SCHEMES_BATCH_SCHEMA,
    useGoogleSearch: true,
    fallbackErrorMessage: "Failed to fetch live Indian government schemes with Gemini.",
  });

  const drafts: Scheme[] = [];
  for (const item of data.schemes || []) {
    if (!item || typeof item.schemeName !== "string" || !item.schemeName.trim()) {
      continue;
    }
    const sourceLabel =
      typeof item.sourceUrl === "string" && item.sourceUrl.trim()
        ? item.sourceUrl.trim()
        : "myscheme.gov.in";
    try {
      const draft = buildDraftSchemeFromExtraction(item, sourceLabel);
      drafts.push(draft);
    } catch {
      // Skip malformed item cleanly without discarding the whole batch
    }
  }

  return { drafts, modelUsed };
}

const VOICE_EXTRACT_JSON_SCHEMA = {
  type: "object",
  properties: {
    heardSpeech: { type: "boolean" },
    transcript: { type: "string" },
    summaryMessage: { type: "string" },
    fields: {
      type: "object",
      properties: {
        name: { type: ["string", "null"] },
        age: { type: ["number", "null"] },
        dateOfBirth: { type: ["string", "null"] },
        gender: { type: ["string", "null"], enum: ["female", "male", "other", null] },
        state: { type: ["string", "null"] },
        district: { type: ["string", "null"] },
        occupation: {
          type: ["string", "null"],
          enum: [
            "student",
            "worker",
            "farmer",
            "self_employed",
            "unemployed",
            "retired",
            "others",
            null,
          ],
        },
        annualIncome: { type: ["number", "null"] },
        category: {
          type: ["string", "null"],
          enum: ["General", "OBC", "SC", "ST", "EWS", null],
        },
        student: { type: ["boolean", "null"] },
        disability: { type: ["boolean", "null"] },
        landOwned: { type: ["number", "null"] },
        taxpayer: { type: ["boolean", "null"] },
        hasBplCard: { type: ["boolean", "null"] },
        hasAntyodayaCard: { type: ["boolean", "null"] },
      },
    },
  },
  required: ["heardSpeech", "transcript", "summaryMessage", "fields"],
};

export interface ExtractedVoiceFields {
  name?: string;
  age?: number | null;
  dateOfBirth?: string;
  gender?: string;
  state?: string;
  district?: string;
  occupation?: string;
  annualIncome?: number | null;
  category?: string;
  student?: boolean | null;
  disability?: boolean | null;
  landOwned?: number | null;
  taxpayer?: boolean | null;
  hasBplCard?: boolean | null;
  hasAntyodayaCard?: boolean | null;
}

export interface VoiceExtractionInput {
  audioBuffer?: Buffer;
  mimeType?: string;
  transcriptText?: string;
  language?: string;
}

export interface VoiceExtractionResult {
  heardSpeech: boolean;
  transcript: string;
  summaryMessage: string;
  fields: ExtractedVoiceFields;
  modelUsed: string;
}

export type VoiceProfileExtractor = (
  input: VoiceExtractionInput
) => Promise<VoiceExtractionResult>;

function sanitizeVoiceFields(raw: Record<string, unknown> | undefined): ExtractedVoiceFields {
  const out: ExtractedVoiceFields = {};
  if (!raw || typeof raw !== "object") return out;

  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : undefined);
  const num = (v: unknown, max: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);

  if (str(raw.name)) out.name = str(raw.name);
  if (num(raw.age, 130) !== undefined) out.age = Math.round(num(raw.age, 130)!);
  if (typeof raw.dateOfBirth === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.dateOfBirth.trim())) {
    out.dateOfBirth = raw.dateOfBirth.trim();
  }
  if (raw.gender === "female" || raw.gender === "male" || raw.gender === "other") {
    out.gender = raw.gender;
  }
  if (str(raw.state)) out.state = str(raw.state);
  if (str(raw.district)) out.district = str(raw.district);
  if (
    raw.occupation === "student" ||
    raw.occupation === "worker" ||
    raw.occupation === "farmer" ||
    raw.occupation === "self_employed" ||
    raw.occupation === "unemployed" ||
    raw.occupation === "retired" ||
    raw.occupation === "others"
  ) {
    out.occupation = raw.occupation;
  }
  if (num(raw.annualIncome, 1_000_000_000) !== undefined) {
    out.annualIncome = num(raw.annualIncome, 1_000_000_000);
  }
  if (
    raw.category === "General" ||
    raw.category === "OBC" ||
    raw.category === "SC" ||
    raw.category === "ST" ||
    raw.category === "EWS"
  ) {
    out.category = raw.category;
  }
  if (bool(raw.student) !== undefined) out.student = bool(raw.student);
  if (out.occupation === "student" && out.student === undefined) out.student = true;
  if (bool(raw.disability) !== undefined) out.disability = bool(raw.disability);
  if (num(raw.landOwned, 10_000) !== undefined) out.landOwned = num(raw.landOwned, 10_000);
  if (bool(raw.taxpayer) !== undefined) out.taxpayer = bool(raw.taxpayer);
  if (bool(raw.hasBplCard) !== undefined) out.hasBplCard = bool(raw.hasBplCard);
  if (bool(raw.hasAntyodayaCard) !== undefined) {
    out.hasAntyodayaCard = bool(raw.hasAntyodayaCard);
  }
  return out;
}

export async function extractProfileFromVoiceWithGemini(
  input: VoiceExtractionInput
): Promise<VoiceExtractionResult> {
  const langLabel =
    input.language === "te"
      ? "Telugu"
      : input.language === "hi"
        ? "Hindi"
        : "English";

  const spokenHint = input.transcriptText?.trim()
    ? `\nSpoken text provided by user:\n"${input.transcriptText.trim()}"`
    : "";

  const prompt = `You are a voice form-filling assistant for HaqDaar (an Indian welfare scheme eligibility checker).
Task:
1. Listen to the attached audio (may be in English, Telugu, Hindi, or mixed Indian English) and/or read the spoken text below.${spokenHint}
2. Extract ONLY citizen eligibility form details explicitly mentioned by the speaker. NEVER guess or invent values that were not spoken (leave unmentioned fields null).
3. Privacy rule: IGNORE any Aadhaar, PAN, bank account, or phone numbers if spoken — do NOT include them in "transcript" or "fields".
4. Convert spoken Indian income units accurately (e.g., "one lakh" -> 100000, "fifty thousand" -> 50000, "రెండు లక్షలు" -> 200000, "एक लाख" -> 100000).
5. Write a concise 1-sentence "summaryMessage" in ${langLabel} telling the user which fields were filled and reminding them to confirm the form.
6. If audio is silent or unclear, set "heardSpeech": false, "transcript": "", "fields": {}.`;

  const { data, modelUsed } = await callGeminiStructured<{
    heardSpeech: boolean;
    transcript: string;
    summaryMessage: string;
    fields: Record<string, unknown>;
  }>({
    fileBuffer: input.audioBuffer,
    mimeType: input.mimeType,
    prompt,
    jsonSchema: VOICE_EXTRACT_JSON_SCHEMA,
    fallbackErrorMessage: "Could not process voice input with Gemini.",
  });

  const fields = sanitizeVoiceFields(data.fields);
  const heardSpeech = Boolean(data.heardSpeech) && (
    Boolean(data.transcript?.trim()) || Object.keys(fields).length > 0
  );

  return {
    heardSpeech,
    transcript: (data.transcript || "").trim().slice(0, 400),
    summaryMessage:
      (data.summaryMessage || "").trim() ||
      (heardSpeech
        ? "Voice details extracted. Please verify and confirm the fields below."
        : "No clear speech detected. Please speak again or type your details."),
    fields,
    modelUsed,
  };
}
