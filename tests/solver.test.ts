import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateApprovedSchemes,
  evaluateScheme,
  extractRequiredFields,
} from "../src/solver.js";
import type { Scheme } from "../src/types.js";

const seniorPensionScheme: Scheme = {
  id: "senior-pension",
  schemeName: "State Senior Citizen Pension",
  benefit: "INR 1,500 per month direct pension",
  sourceFile: "senior_pension_guidelines.pdf",
  approved: true,
  isSample: true,
  documents: ["Age proof (Voter ID / Birth Certificate)", "Income certificate"],
  howToApply: "Submit form at Taluk Social Welfare Office.",
  rules: [
    {
      kind: "condition",
      field: "age",
      label: "Age",
      operator: ">=",
      value: 60,
      unit: "years",
      sourceQuote: "Applicant must have completed 60 years of age on the date of application.",
      pageNumber: 2,
    },
    {
      kind: "condition",
      field: "annual_household_income",
      label: "Annual household income",
      operator: "<=",
      value: 120000,
      unit: "INR",
      sourceQuote: "Total annual family income shall not exceed Rs. 1,20,000.",
      pageNumber: 3,
    },
    {
      kind: "group",
      logic: "OR",
      label: "Poverty / Priority card",
      sourceQuote: "Must hold a valid BPL ration card or Antyodaya Anna Yojana card.",
      pageNumber: 3,
      items: [
        {
          kind: "condition",
          field: "has_bpl_card",
          label: "Has BPL card",
          operator: "==",
          value: true,
          unit: null,
          sourceQuote: "Holder of Below Poverty Line (BPL) ration card.",
          pageNumber: 3,
        },
        {
          kind: "condition",
          field: "has_antyodaya_card",
          label: "Has Antyodaya card",
          operator: "==",
          value: true,
          unit: null,
          sourceQuote: "Holder of Antyodaya Anna Yojana (AAY) card.",
          pageNumber: 3,
        },
      ],
    },
  ],
  exclusions: [
    {
      kind: "condition",
      field: "is_government_pensioner",
      label: "Receives government pension",
      operator: "==",
      value: true,
      unit: null,
      sourceQuote: "Persons already drawing any central or state government pension are excluded.",
      pageNumber: 5,
    },
    {
      kind: "condition",
      field: "occupation",
      label: "Occupation",
      operator: "in",
      value: ["regular_govt_employee", "psu_executive"],
      unit: null,
      sourceQuote: "Serving regular government employees and PSU executives are not eligible.",
      pageNumber: 5,
    },
  ],
};

describe("HaqDaar deterministic solver", () => {
  it("handles age boundary precisely (>= 60)", () => {
    const baseProfile = {
      annual_household_income: 80000,
      has_bpl_card: true,
      has_antyodaya_card: false,
      is_government_pensioner: false,
      occupation: "farmer",
    };

    const age59 = evaluateScheme(seniorPensionScheme, { ...baseProfile, age: 59 });
    assert.equal(age59.status, "Not eligible");
    assert.ok(age59.reasons.some((r) => r.includes("age (59) fails >= 60")));

    const age60 = evaluateScheme(seniorPensionScheme, { ...baseProfile, age: 60 });
    assert.equal(age60.status, "Eligible");

    const age61 = evaluateScheme(seniorPensionScheme, { ...baseProfile, age: 61 });
    assert.equal(age61.status, "Eligible");
  });

  it("handles upper age boundary precisely (<= 18)", () => {
    const youthScheme: Scheme = {
      id: "youth-scholarship",
      schemeName: "Pre-Matric Support",
      benefit: "INR 3,000 yearly book grant",
      sourceFile: "youth.pdf",
      approved: true,
      documents: ["School bonafide certificate"],
      howToApply: "Apply through school principal.",
      rules: [
        {
          kind: "condition",
          field: "age",
          operator: "<=",
          value: 18,
          unit: "years",
          sourceQuote: "Student age must not exceed 18 years.",
          pageNumber: 1,
        },
      ],
      exclusions: [],
    };

    assert.equal(evaluateScheme(youthScheme, { age: 18 }).status, "Eligible");
    assert.equal(evaluateScheme(youthScheme, { age: 19 }).status, "Not eligible");
  });

  it("never counts missing data as pass or fail", () => {
    const missingIncome = evaluateScheme(seniorPensionScheme, {
      age: 65,
      has_bpl_card: true,
      is_government_pensioner: false,
      occupation: "farmer",
      // annual_household_income omitted
    });

    assert.equal(missingIncome.status, "Need more info");
    assert.deepEqual(missingIncome.missingFields, ["annual_household_income"]);

    const emptyStringAge = evaluateScheme(seniorPensionScheme, {
      age: "   ",
      annual_household_income: 50000,
      has_bpl_card: true,
      is_government_pensioner: false,
      occupation: "farmer",
    });

    assert.equal(emptyStringAge.status, "Need more info");
    assert.ok(emptyStringAge.missingFields.includes("age"));

    // Definite failure overrides missing data elsewhere
    const failsEvenWithMissing = evaluateScheme(seniorPensionScheme, {
      age: 50,
      // annual_household_income missing
    });
    assert.equal(failsEvenWithMissing.status, "Not eligible");
  });

  it("applies exclusions and shows source proof when triggered", () => {
    const excludedByPension = evaluateScheme(seniorPensionScheme, {
      age: 68,
      annual_household_income: 60000,
      has_bpl_card: true,
      is_government_pensioner: true,
      occupation: "retired",
    });

    assert.equal(excludedByPension.status, "Not eligible");
    assert.ok(excludedByPension.reasons.some((r) => r.includes("Exclusion applies")));
    const exclusionProof = excludedByPension.proofs.find(
      (p) => p.role === "exclusion" && p.result === "FAIL"
    );
    assert.ok(exclusionProof);
    assert.equal(exclusionProof.pageNumber, 5);
    assert.ok(exclusionProof.sourceQuote.includes("government pension"));

    // Missing exclusion field results in Need more info when rules otherwise pass
    const unknownExclusion = evaluateScheme(seniorPensionScheme, {
      age: 68,
      annual_household_income: 60000,
      has_bpl_card: true,
      occupation: "farmer",
      // is_government_pensioner missing
    });
    assert.equal(unknownExclusion.status, "Need more info");
    assert.deepEqual(unknownExclusion.missingFields, ["is_government_pensioner"]);
  });

  it("evaluates OR groups without requiring missing sibling if one branch passes", () => {
    const passViaFirstBranch = evaluateScheme(seniorPensionScheme, {
      age: 64,
      annual_household_income: 50000,
      has_bpl_card: true,
      // has_antyodaya_card omitted
      is_government_pensioner: false,
      occupation: "agricultural_labour",
    });
    assert.equal(passViaFirstBranch.status, "Eligible");

    const unknownWhenFirstFailsSecondMissing = evaluateScheme(seniorPensionScheme, {
      age: 64,
      annual_household_income: 50000,
      has_bpl_card: false,
      // has_antyodaya_card omitted
      is_government_pensioner: false,
      occupation: "agricultural_labour",
    });
    assert.equal(unknownWhenFirstFailsSecondMissing.status, "Need more info");
    assert.deepEqual(unknownWhenFirstFailsSecondMissing.missingFields, ["has_antyodaya_card"]);

    const failWhenBothBranchesFail = evaluateScheme(seniorPensionScheme, {
      age: 64,
      annual_household_income: 50000,
      has_bpl_card: false,
      has_antyodaya_card: false,
      is_government_pensioner: false,
      occupation: "agricultural_labour",
    });
    assert.equal(failWhenBothBranchesFail.status, "Not eligible");
  });

  it("marks manual_check conditions as Need more info unless a definite failure exists", () => {
    const manualScheme: Scheme = {
      id: "disability-aid",
      schemeName: "Assistive Device Grant",
      benefit: "Free assistive equipment",
      sourceFile: "disability.pdf",
      approved: true,
      documents: ["Disability certificate"],
      howToApply: "Visit district rehabilitation center.",
      rules: [
        {
          kind: "condition",
          field: "state",
          operator: "!=",
          value: "NonResident",
          unit: null,
          sourceQuote: "Must be a resident.",
          pageNumber: 1,
        },
        {
          kind: "manual_check",
          description: "Medical board assessment of >= 40% benchmark disability",
          sourceQuote: "Applicant must undergo medical board verification for benchmark disability.",
          pageNumber: 4,
        },
      ],
      exclusions: [],
    };

    const needsManual = evaluateScheme(manualScheme, { state: "Karnataka" });
    assert.equal(needsManual.status, "Need more info");
    assert.equal(needsManual.manualChecks.length, 1);
    assert.equal(needsManual.manualChecks[0]?.pageNumber, 4);

    const failsCondition = evaluateScheme(manualScheme, { state: "NonResident" });
    assert.equal(failsCondition.status, "Not eligible");
  });

  it("evaluates only approved schemes and extracts only their required fields", () => {
    const unapprovedScheme: Scheme = {
      ...seniorPensionScheme,
      id: "draft-scheme",
      approved: false,
      rules: [
        {
          kind: "condition",
          field: "land_acres",
          operator: "<=",
          value: 2,
          unit: "acres",
          sourceQuote: "Small farmers up to 2 acres.",
          pageNumber: 1,
        },
      ],
      exclusions: [],
    };

    const results = evaluateApprovedSchemes([seniorPensionScheme, unapprovedScheme], {
      age: 65,
      annual_household_income: 75000,
      has_bpl_card: true,
      is_government_pensioner: false,
      occupation: "weaver",
    });

    assert.equal(results.length, 1);
    assert.equal(results[0]?.schemeId, "senior-pension");

    const fields = extractRequiredFields([seniorPensionScheme, unapprovedScheme]).map(
      (f) => f.field
    );
    assert.ok(fields.includes("age"));
    assert.ok(!fields.includes("land_acres"));
  });
});
