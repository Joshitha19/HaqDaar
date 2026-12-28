import crypto from "node:crypto";
import type {
  ConditionRule,
  ManualCheckRule,
  Operator,
  PrimitiveValue,
  RuleGroup,
  RuleNode,
  Scheme,
} from "./types.js";

const VALID_OPERATORS = new Set<Operator>(["==", "!=", ">=", "<=", "in"]);

export interface RawExtractedCondition {
  kind: "condition" | "manual_check" | "group";
  field?: string | null;
  label?: string | null;
  operator?: string | null;
  value?: PrimitiveValue | PrimitiveValue[] | null;
  valueType?: "string" | "number" | "boolean" | "string_list" | null;
  stringValue?: string | null;
  numberValue?: number | null;
  booleanValue?: boolean | null;
  stringListValue?: string[] | null;
  unit?: string | null;
  description?: string | null;
  logic?: "AND" | "OR" | null;
  items?: RawExtractedCondition[] | null;
  sourceQuote?: string | null;
  pageNumber?: number | null;
}

export interface RawExtractedScheme {
  schemeName?: string | null;
  benefit?: string | null;
  rules?: RawExtractedCondition[] | null;
  exclusions?: RawExtractedCondition[] | null;
  documents?: string[] | null;
  howToApply?: string | null;
}

function normalizeFieldName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "unspecified_field";
}

function normalizePageNumber(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  return 1;
}

function extractConditionValue(
  raw: RawExtractedCondition,
  operator: Operator
): { ok: true; value: PrimitiveValue | PrimitiveValue[] } | { ok: false } {
  if (raw.value !== undefined && raw.value !== null) {
    if (operator === "in") {
      if (Array.isArray(raw.value) && raw.value.length > 0) {
        return {
          ok: true,
          value: raw.value.map((s) => String(s).trim()).filter(Boolean),
        };
      }
      if (typeof raw.value === "string" && raw.value.trim()) {
        const split = raw.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (split.length > 0) return { ok: true, value: split };
      }
      return { ok: false };
    }
    if (operator === ">=" || operator === "<=") {
      const n = typeof raw.value === "number" ? raw.value : Number(raw.value);
      if (Number.isFinite(n)) return { ok: true, value: n };
      return { ok: false };
    }
    if (
      typeof raw.value === "string" ||
      typeof raw.value === "number" ||
      typeof raw.value === "boolean"
    ) {
      if (typeof raw.value === "string" && raw.value.trim() === "") {
        return { ok: false };
      }
      return { ok: true, value: raw.value };
    }
  }

  if (operator === "in") {
    if (Array.isArray(raw.stringListValue) && raw.stringListValue.length > 0) {
      return {
        ok: true,
        value: raw.stringListValue.map((s) => String(s).trim()).filter(Boolean),
      };
    }
    if (typeof raw.stringValue === "string" && raw.stringValue.trim()) {
      const split = raw.stringValue
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (split.length > 0) return { ok: true, value: split };
    }
    return { ok: false };
  }

  if (raw.valueType === "number" || typeof raw.numberValue === "number") {
    if (typeof raw.numberValue === "number" && Number.isFinite(raw.numberValue)) {
      return { ok: true, value: raw.numberValue };
    }
  }

  if (raw.valueType === "boolean" || typeof raw.booleanValue === "boolean") {
    if (typeof raw.booleanValue === "boolean") {
      return { ok: true, value: raw.booleanValue };
    }
  }

  if (typeof raw.stringValue === "string" && raw.stringValue.trim() !== "") {
    const trimmed = raw.stringValue.trim();
    if (operator === ">=" || operator === "<=") {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return { ok: true, value: num };
      return { ok: false };
    }
    return { ok: true, value: trimmed };
  }

  return { ok: false };
}

function convertExtractedNode(raw: RawExtractedCondition): RuleNode | null {
  const sourceQuote = (raw.sourceQuote ?? "").trim();
  const pageNumber = normalizePageNumber(raw.pageNumber);

  if (raw.kind === "group") {
    const logic = raw.logic === "OR" ? "OR" : "AND";
    const items = (raw.items ?? [])
      .map(convertExtractedNode)
      .filter((item): item is RuleNode => item !== null);
    if (items.length === 0) return null;
    const group: RuleGroup = {
      kind: "group",
      logic,
      items,
      label: raw.label?.trim() || undefined,
      sourceQuote: sourceQuote || undefined,
      pageNumber,
    };
    return group;
  }

  if (raw.kind === "manual_check") {
    const description =
      raw.description?.trim() ||
      raw.label?.trim() ||
      sourceQuote ||
      "Manual verification required";
    const manual: ManualCheckRule = {
      kind: "manual_check",
      description,
      field: raw.field ? normalizeFieldName(raw.field) : undefined,
      sourceQuote: sourceQuote || description,
      pageNumber,
    };
    return manual;
  }

  const op = (raw.operator ?? "").trim() as Operator;
  const fieldRaw = (raw.field ?? "").trim();

  if (!VALID_OPERATORS.has(op) || !fieldRaw) {
    // Fallback safely to manual_check rather than inventing or dropping a rule
    const desc =
      raw.description?.trim() ||
      raw.label?.trim() ||
      sourceQuote ||
      "Condition requires manual check";
    return {
      kind: "manual_check",
      description: desc,
      sourceQuote: sourceQuote || desc,
      pageNumber,
    };
  }

  const valueResult = extractConditionValue(raw, op);
  if (!valueResult.ok) {
    const desc =
      raw.description?.trim() ||
      raw.label?.trim() ||
      `Verify ${fieldRaw} (${sourceQuote || "see source PDF"})`;
    return {
      kind: "manual_check",
      description: desc,
      field: normalizeFieldName(fieldRaw),
      sourceQuote: sourceQuote || desc,
      pageNumber,
    };
  }

  const cond: ConditionRule = {
    kind: "condition",
    field: normalizeFieldName(fieldRaw),
    label: raw.label?.trim() || undefined,
    operator: op,
    value: valueResult.value,
    unit: raw.unit?.trim() || null,
    sourceQuote: sourceQuote || "Quote not provided in extraction — verify PDF.",
    pageNumber,
  };
  return cond;
}

export function buildDraftSchemeFromExtraction(
  raw: RawExtractedScheme,
  sourceFile: string
): Scheme {
  const schemeName = raw.schemeName?.trim() || `Extracted Scheme (${sourceFile})`;
  const benefit = raw.benefit?.trim() || "Benefit not specified in PDF — review before approving.";
  const rules = (raw.rules ?? [])
    .map(convertExtractedNode)
    .filter((n): n is RuleNode => n !== null);
  const exclusions = (raw.exclusions ?? [])
    .map(convertExtractedNode)
    .filter((n): n is RuleNode => n !== null);
  const documents = (raw.documents ?? [])
    .map((d) => String(d).trim())
    .filter(Boolean);
  const howToApply =
    raw.howToApply?.trim() ||
    "Application instructions not found in PDF — confirm with the official department.";

  const slug = normalizeFieldName(schemeName).slice(0, 32);
  const id = `pdf-${slug}-${crypto.randomUUID().slice(0, 8)}`;

  return {
    id,
    schemeName,
    benefit,
    rules,
    exclusions,
    documents,
    howToApply,
    sourceFile,
    approved: false,
    isSample: false,
  };
}

export function validateRuleNode(node: unknown): RuleNode {
  if (!node || typeof node !== "object") {
    throw new Error("Rule node must be an object");
  }
  const obj = node as Record<string, unknown>;

  if (obj.kind === "manual_check") {
    const description = typeof obj.description === "string" ? obj.description.trim() : "";
    if (!description) throw new Error("manual_check requires a description");
    return {
      kind: "manual_check",
      description,
      field: typeof obj.field === "string" && obj.field.trim() ? normalizeFieldName(obj.field) : undefined,
      sourceQuote: typeof obj.sourceQuote === "string" ? obj.sourceQuote.trim() : description,
      pageNumber: normalizePageNumber(obj.pageNumber),
    };
  }

  if (obj.kind === "group") {
    const logic = obj.logic === "OR" ? "OR" : obj.logic === "AND" ? "AND" : null;
    if (!logic) throw new Error("group logic must be AND or OR");
    if (!Array.isArray(obj.items) || obj.items.length === 0) {
      throw new Error("group requires non-empty items array");
    }
    return {
      kind: "group",
      logic,
      items: obj.items.map(validateRuleNode),
      label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined,
      sourceQuote: typeof obj.sourceQuote === "string" && obj.sourceQuote.trim() ? obj.sourceQuote.trim() : undefined,
      pageNumber: obj.pageNumber !== undefined ? normalizePageNumber(obj.pageNumber) : undefined,
    };
  }

  if (obj.kind === "condition") {
    const field = typeof obj.field === "string" ? normalizeFieldName(obj.field) : "";
    const operator = obj.operator as Operator;
    if (!field) throw new Error("condition requires field");
    if (!VALID_OPERATORS.has(operator)) throw new Error(`Invalid operator: ${String(obj.operator)}`);

    const rawVal = obj.value;
    if (operator === "in") {
      if (!Array.isArray(rawVal) || rawVal.length === 0) {
        throw new Error("operator 'in' requires a non-empty array value");
      }
    } else if (
      typeof rawVal !== "string" &&
      typeof rawVal !== "number" &&
      typeof rawVal !== "boolean"
    ) {
      throw new Error(`condition '${field}' requires a string, number, or boolean value`);
    }

    return {
      kind: "condition",
      field,
      label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined,
      operator,
      value: rawVal as PrimitiveValue | PrimitiveValue[],
      unit: typeof obj.unit === "string" && obj.unit.trim() ? obj.unit.trim() : null,
      sourceQuote: typeof obj.sourceQuote === "string" ? obj.sourceQuote.trim() : "",
      pageNumber: normalizePageNumber(obj.pageNumber),
    };
  }

  throw new Error(`Unknown rule kind: ${String(obj.kind)}`);
}

export function validateSchemePatch(
  existing: Scheme,
  patch: Partial<Scheme>
): Scheme {
  const schemeName =
    typeof patch.schemeName === "string" && patch.schemeName.trim()
      ? patch.schemeName.trim()
      : existing.schemeName;
  const benefit =
    typeof patch.benefit === "string" && patch.benefit.trim()
      ? patch.benefit.trim()
      : existing.benefit;
  const howToApply =
    typeof patch.howToApply === "string" && patch.howToApply.trim()
      ? patch.howToApply.trim()
      : existing.howToApply;
  const documents = Array.isArray(patch.documents)
    ? patch.documents.map((d) => String(d).trim()).filter(Boolean)
    : existing.documents;
  const rules = Array.isArray(patch.rules)
    ? patch.rules.map(validateRuleNode)
    : existing.rules;
  const exclusions = Array.isArray(patch.exclusions)
    ? patch.exclusions.map(validateRuleNode)
    : existing.exclusions;

  return {
    ...existing,
    schemeName,
    benefit,
    howToApply,
    documents,
    rules,
    exclusions,
  };
}
