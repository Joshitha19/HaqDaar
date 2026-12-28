import type {
  CitizenProfile,
  ConditionRule,
  DecisionStatus,
  EvalOutcome,
  ManualCheckRule,
  PrimitiveValue,
  RequiredFieldSpec,
  RuleEvaluation,
  RuleGroup,
  RuleNode,
  Scheme,
  SchemeEvaluation,
} from "./types.js";

type TruthValue = "TRUE" | "FALSE" | "UNKNOWN";

function isMissing(value: PrimitiveValue | null | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (typeof value === "number") return !Number.isFinite(value);
  return false;
}

function toNumber(value: PrimitiveValue): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBoolean(value: PrimitiveValue): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (norm === "true" || norm === "yes") return true;
    if (norm === "false" || norm === "no") return false;
  }
  return null;
}

function valuesEqual(a: PrimitiveValue, b: PrimitiveValue): boolean {
  if (typeof a === "boolean" || typeof b === "boolean") {
    const ba = toBoolean(a);
    const bb = toBoolean(b);
    if (ba !== null && bb !== null) return ba === bb;
  }
  if (typeof a === "number" || typeof b === "number") {
    const na = toNumber(a);
    const nb = toNumber(b);
    if (na !== null && nb !== null) return na === nb;
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function formatRuleValue(value: PrimitiveValue | PrimitiveValue[], unit: string | null): string {
  const formatted = Array.isArray(value) ? `[${value.join(", ")}]` : String(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatFieldLabel(field: string): string {
  return field
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function evaluateConditionTruth(
  rule: ConditionRule,
  profile: CitizenProfile
): { truth: TruthValue; actualValue: PrimitiveValue | null; reason: string } {
  const raw = profile[rule.field];
  if (isMissing(raw)) {
    return {
      truth: "UNKNOWN",
      actualValue: null,
      reason: `Missing detail: ${rule.label ?? formatFieldLabel(rule.field)}`,
    };
  }

  const actual = raw as PrimitiveValue;

  switch (rule.operator) {
    case "==": {
      if (Array.isArray(rule.value)) {
        return {
          truth: "UNKNOWN",
          actualValue: actual,
          reason: `Invalid rule value for == on ${rule.field}`,
        };
      }
      const matched = valuesEqual(actual, rule.value);
      return {
        truth: matched ? "TRUE" : "FALSE",
        actualValue: actual,
        reason: matched
          ? `${rule.field} (${actual}) matches ${rule.value}`
          : `${rule.field} is ${actual}, expected ${rule.value}`,
      };
    }

    case "!=": {
      if (Array.isArray(rule.value)) {
        return {
          truth: "UNKNOWN",
          actualValue: actual,
          reason: `Invalid rule value for != on ${rule.field}`,
        };
      }
      const differs = !valuesEqual(actual, rule.value);
      return {
        truth: differs ? "TRUE" : "FALSE",
        actualValue: actual,
        reason: differs
          ? `${rule.field} (${actual}) is not ${rule.value}`
          : `${rule.field} is ${actual}, which is disallowed (!= ${rule.value})`,
      };
    }

    case ">=":
    case "<=": {
      if (Array.isArray(rule.value)) {
        return {
          truth: "UNKNOWN",
          actualValue: actual,
          reason: `Invalid rule value for ${rule.operator} on ${rule.field}`,
        };
      }
      const actualNum = toNumber(actual);
      const targetNum = toNumber(rule.value);
      if (actualNum === null || targetNum === null) {
        return {
          truth: "UNKNOWN",
          actualValue: actual,
          reason: `Non-numeric value (${actual}) for numeric comparison on ${rule.field}`,
        };
      }
      const passed = rule.operator === ">=" ? actualNum >= targetNum : actualNum <= targetNum;
      return {
        truth: passed ? "TRUE" : "FALSE",
        actualValue: actual,
        reason: passed
          ? `${rule.field} (${actualNum}) satisfies ${rule.operator} ${targetNum}`
          : `${rule.field} (${actualNum}) fails ${rule.operator} ${targetNum}`,
      };
    }

    case "in": {
      if (!Array.isArray(rule.value)) {
        return {
          truth: "UNKNOWN",
          actualValue: actual,
          reason: `Invalid list value for 'in' on ${rule.field}`,
        };
      }
      const matched = rule.value.some((candidate) => valuesEqual(actual, candidate));
      return {
        truth: matched ? "TRUE" : "FALSE",
        actualValue: actual,
        reason: matched
          ? `${rule.field} (${actual}) is in [${rule.value.join(", ")}]`
          : `${rule.field} (${actual}) is not in [${rule.value.join(", ")}]`,
      };
    }
  }
}

function truthToOutcome(truth: TruthValue, role: "rule" | "exclusion"): EvalOutcome {
  if (truth === "UNKNOWN") return "UNKNOWN";
  if (role === "rule") {
    return truth === "TRUE" ? "PASS" : "FAIL";
  }
  // For an exclusion, truth === TRUE means the exclusion applies (blocks eligibility).
  return truth === "TRUE" ? "FAIL" : "PASS";
}

function combineAnd(truths: TruthValue[]): TruthValue {
  if (truths.some((t) => t === "FALSE")) return "FALSE";
  if (truths.every((t) => t === "TRUE")) return "TRUE";
  return "UNKNOWN";
}

function combineOr(truths: TruthValue[]): TruthValue {
  if (truths.length === 0) return "FALSE";
  if (truths.some((t) => t === "TRUE")) return "TRUE";
  if (truths.every((t) => t === "FALSE")) return "FALSE";
  return "UNKNOWN";
}

function evaluateNode(
  node: RuleNode,
  profile: CitizenProfile,
  role: "rule" | "exclusion"
): { truth: TruthValue; evaluation: RuleEvaluation } {
  if (node.kind === "manual_check") {
    const manualNode: ManualCheckRule = node;
    const prefix = role === "exclusion" ? "Exclusion manual check" : "Manual check";
    return {
      truth: "UNKNOWN",
      evaluation: {
        role,
        kind: "manual_check",
        ruleSummary: `${prefix}: ${manualNode.description}`,
        field: manualNode.field,
        result: "UNKNOWN",
        reason: `Requires manual verification: ${manualNode.description}`,
        sourceQuote: manualNode.sourceQuote,
        pageNumber: manualNode.pageNumber,
      },
    };
  }

  if (node.kind === "condition") {
    const cond: ConditionRule = node;
    const { truth, actualValue, reason } = evaluateConditionTruth(cond, profile);
    const result = truthToOutcome(truth, role);
    const prefix = role === "exclusion" ? "Exclusion: " : "";
    const ruleSummary = `${prefix}${cond.field} ${cond.operator} ${formatRuleValue(cond.value, cond.unit)}`;
    const finalReason =
      role === "exclusion" && truth === "TRUE"
        ? `Exclusion applies: ${reason}`
        : role === "exclusion" && truth === "FALSE"
          ? `Exclusion does not apply: ${reason}`
          : reason;

    return {
      truth,
      evaluation: {
        role,
        kind: "condition",
        ruleSummary,
        field: cond.field,
        actualValue,
        result,
        reason: finalReason,
        sourceQuote: cond.sourceQuote,
        pageNumber: cond.pageNumber,
      },
    };
  }

  const group: RuleGroup = node;
  const childResults = group.items.map((item) => evaluateNode(item, profile, role));
  const childTruths = childResults.map((c) => c.truth);
  const groupTruth = group.logic === "AND" ? combineAnd(childTruths) : combineOr(childTruths);
  const groupResult = truthToOutcome(groupTruth, role);

  const prefix = role === "exclusion" ? "Exclusion group " : "";
  const groupLabel = group.label ? `${group.label} ` : "";
  const ruleSummary = `${prefix}${groupLabel}(${group.logic} of ${group.items.length})`;

  let reason: string;
  if (role === "rule") {
    if (groupTruth === "TRUE") {
      reason = group.logic === "OR" ? "At least one condition in OR group passed" : "All conditions in AND group passed";
    } else if (groupTruth === "FALSE") {
      reason = group.logic === "AND" ? "At least one condition in AND group failed" : "All conditions in OR group failed";
    } else {
      reason = `Cannot decide ${group.logic} group due to missing details or manual check`;
    }
  } else {
    if (groupTruth === "TRUE") {
      reason = `Exclusion group applies (${group.logic})`;
    } else if (groupTruth === "FALSE") {
      reason = `Exclusion group does not apply (${group.logic})`;
    } else {
      reason = `Cannot rule out exclusion group (${group.logic}) due to missing details or manual check`;
    }
  }

  return {
    truth: groupTruth,
    evaluation: {
      role,
      kind: "group",
      ruleSummary,
      result: groupResult,
      reason,
      sourceQuote: group.sourceQuote ?? "",
      pageNumber: group.pageNumber ?? null,
      children: childResults.map((c) => c.evaluation),
    },
  };
}

function collectLeafUnknowns(
  evaluation: RuleEvaluation,
  missingFields: Set<string>,
  manualChecks: RuleEvaluation[]
): void {
  if (evaluation.kind === "group" && evaluation.children) {
    // If an OR/AND group already resolved decisively (PASS or FAIL), its unresolved siblings are not needed.
    if (evaluation.result !== "UNKNOWN") return;
    for (const child of evaluation.children) {
      collectLeafUnknowns(child, missingFields, manualChecks);
    }
    return;
  }

  if (evaluation.result !== "UNKNOWN") return;

  if (evaluation.kind === "manual_check") {
    manualChecks.push(evaluation);
  } else if (evaluation.kind === "condition" && evaluation.field) {
    missingFields.add(evaluation.field);
  }
}

function collectFailingReasons(evaluation: RuleEvaluation, reasons: string[]): void {
  if (evaluation.result !== "FAIL") return;
  if (evaluation.kind === "group" && evaluation.children) {
    for (const child of evaluation.children) {
      collectFailingReasons(child, reasons);
    }
    return;
  }
  reasons.push(evaluation.reason);
}

export function evaluateScheme(scheme: Scheme, profile: CitizenProfile): SchemeEvaluation {
  const ruleOutcomes = scheme.rules.map((rule) => evaluateNode(rule, profile, "rule"));
  const exclusionOutcomes = scheme.exclusions.map((excl) => evaluateNode(excl, profile, "exclusion"));

  const combinedRulesTruth = combineAnd(ruleOutcomes.map((r) => r.truth));
  const anyExclusionApplies = exclusionOutcomes.some((e) => e.truth === "TRUE");
  const anyExclusionUnknown = exclusionOutcomes.some((e) => e.truth === "UNKNOWN");

  let status: DecisionStatus;
  if (combinedRulesTruth === "FALSE" || anyExclusionApplies) {
    status = "Not eligible";
  } else if (combinedRulesTruth === "UNKNOWN" || anyExclusionUnknown) {
    status = "Need more info";
  } else {
    status = "Eligible";
  }

  const proofs: RuleEvaluation[] = [
    ...ruleOutcomes.map((r) => r.evaluation),
    ...exclusionOutcomes.map((e) => e.evaluation),
  ];

  const missingFieldsSet = new Set<string>();
  const manualChecks: RuleEvaluation[] = [];
  const reasons: string[] = [];

  if (status === "Not eligible") {
    for (const proof of proofs) {
      collectFailingReasons(proof, reasons);
    }
  } else if (status === "Need more info") {
    for (const proof of proofs) {
      collectLeafUnknowns(proof, missingFieldsSet, manualChecks);
    }
    for (const field of missingFieldsSet) {
      reasons.push(`Missing detail: ${formatFieldLabel(field)}`);
    }
    for (const mc of manualChecks) {
      reasons.push(mc.reason);
    }
  } else {
    reasons.push("All required rules passed and no exclusion applies.");
  }

  return {
    schemeId: scheme.id,
    schemeName: scheme.schemeName,
    benefit: scheme.benefit,
    sourceFile: scheme.sourceFile,
    isSample: Boolean(scheme.isSample),
    status,
    reasons,
    missingFields: Array.from(missingFieldsSet),
    manualChecks,
    proofs,
    documents: scheme.documents,
    howToApply: scheme.howToApply,
  };
}

export function evaluateApprovedSchemes(
  schemes: Scheme[],
  profile: CitizenProfile
): SchemeEvaluation[] {
  return schemes
    .filter((scheme) => scheme.approved)
    .map((scheme) => evaluateScheme(scheme, profile));
}

function collectConditions(nodes: RuleNode[], out: ConditionRule[]): void {
  for (const node of nodes) {
    if (node.kind === "condition") {
      out.push(node);
    } else if (node.kind === "group") {
      collectConditions(node.items, out);
    }
  }
}

export function extractRequiredFields(schemes: Scheme[]): RequiredFieldSpec[] {
  const approved = schemes.filter((s) => s.approved);
  const conditions: ConditionRule[] = [];
  for (const scheme of approved) {
    collectConditions(scheme.rules, conditions);
    collectConditions(scheme.exclusions, conditions);
  }

  const byField = new Map<
    string,
    {
      label: string;
      unit: string | null;
      hasNumber: boolean;
      hasBoolean: boolean;
      options: Set<string>;
    }
  >();

  for (const cond of conditions) {
    let entry = byField.get(cond.field);
    if (!entry) {
      entry = {
        label: cond.label ?? formatFieldLabel(cond.field),
        unit: cond.unit,
        hasNumber: false,
        hasBoolean: false,
        options: new Set<string>(),
      };
      byField.set(cond.field, entry);
    } else {
      if (!entry.unit && cond.unit) entry.unit = cond.unit;
      if (cond.label) entry.label = cond.label;
    }

    if (cond.operator === ">=" || cond.operator === "<=") {
      entry.hasNumber = true;
    } else if (typeof cond.value === "number") {
      entry.hasNumber = true;
    } else if (typeof cond.value === "boolean") {
      entry.hasBoolean = true;
    } else if (cond.operator === "in" && Array.isArray(cond.value)) {
      for (const v of cond.value) {
        if (typeof v === "boolean") entry.hasBoolean = true;
        else if (typeof v === "number") entry.hasNumber = true;
        else entry.options.add(String(v));
      }
    } else if ((cond.operator === "==" || cond.operator === "!=") && typeof cond.value === "string") {
      entry.options.add(cond.value);
    }
  }

  const specs: RequiredFieldSpec[] = [];
  for (const [field, entry] of byField.entries()) {
    let inputType: RequiredFieldSpec["inputType"] = "text";
    if (entry.hasNumber) inputType = "number";
    else if (entry.hasBoolean) inputType = "boolean";
    else if (entry.options.size > 0) inputType = "select";

    specs.push({
      field,
      label: entry.label,
      inputType,
      unit: entry.unit,
      options: Array.from(entry.options),
    });
  }

  return specs;
}
