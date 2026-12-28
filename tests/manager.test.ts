import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { AuthConfig } from "../src/auth.js";
import {
  buildDraftSchemeFromExtraction,
  validateSchemePatch,
} from "../src/schemeValidator.js";
import { createApp } from "../src/server.js";
import { resetStore, saveScheme } from "../src/store.js";

const TEST_AUTH: AuthConfig = {
  adminUsername: "admin",
  adminPassword: "admin123",
  usingDefaultAdmin: true,
  sessionSecret: "test_session_secret_xyz",
  isProduction: false,
};

async function loginAdmin(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: TEST_AUTH.adminUsername,
      password: TEST_AUTH.adminPassword,
    }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie");
  assert.ok(cookie);
  return cookie.split(";")[0] ?? "";
}

describe("HaqDaar scheme extraction validation & admin manager API", () => {
  let baseUrl = "";
  let adminCookie = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    resetStore();
    const app = createApp({ authConfig: TEST_AUTH });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    adminCookie = await loginAdmin(baseUrl);
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });

  after(async () => {
    resetStore();
    await closeServer();
  });

  it("normalizes Gemini extraction into an unapproved draft and degrades ambiguous rules to manual_check", () => {
    const draft = buildDraftSchemeFromExtraction(
      {
        schemeName: "Rural Maternal Support",
        benefit: "INR 5,000 nutrition assistance",
        documents: ["Pregnancy registration card", "Residence proof"],
        howToApply: "Register with ANM at Sub-Health Centre.",
        rules: [
          {
            kind: "condition",
            field: "Age (Years)",
            label: "Mother age",
            operator: ">=",
            valueType: "number",
            numberValue: 19,
            unit: "years",
            sourceQuote: "Beneficiary must be 19 years of age or above.",
            pageNumber: 2,
          },
          {
            kind: "condition",
            field: "residency_tenure",
            operator: ">=",
            valueType: "string",
            stringValue: "long term resident",
            sourceQuote: "Must be a long term resident of the block.",
            pageNumber: 3,
          },
          {
            kind: "group",
            logic: "OR",
            label: "Category",
            sourceQuote: "Belongs to BPL or SC/ST household.",
            pageNumber: 3,
            items: [
              {
                kind: "condition",
                field: "has_bpl_card",
                operator: "==",
                valueType: "boolean",
                booleanValue: true,
                sourceQuote: "BPL card holder.",
                pageNumber: 3,
              },
              {
                kind: "manual_check",
                description: "Verify community certificate",
                sourceQuote: "Valid SC/ST certificate.",
                pageNumber: 3,
              },
            ],
          },
        ],
        exclusions: [
          {
            kind: "condition",
            field: "is_government_employee",
            operator: "==",
            valueType: "boolean",
            booleanValue: true,
            sourceQuote: "Regular government employees are excluded.",
            pageNumber: 4,
          },
        ],
      },
      "maternal_scheme.pdf"
    );

    assert.equal(draft.approved, false);
    assert.equal(draft.isSample, false);
    assert.equal(draft.sourceFile, "maternal_scheme.pdf");
    assert.equal(draft.rules[0]?.kind, "condition");
    assert.equal(draft.rules[1]?.kind, "manual_check");
    assert.equal(draft.rules[2]?.kind, "group");
  });

  it("rejects invalid operator updates in validateSchemePatch", () => {
    const draft = buildDraftSchemeFromExtraction(
      { schemeName: "Test", benefit: "Test", rules: [], exclusions: [], documents: [], howToApply: "Test" },
      "test.pdf"
    );

    assert.throws(() =>
      validateSchemePatch(draft, {
        rules: [
          {
            kind: "condition",
            field: "age",
            operator: ">" as unknown as ">=",
            value: 18,
            unit: "years",
            sourceQuote: "Over 18",
            pageNumber: 1,
          },
        ],
      })
    );
  });

  it("enforces human approval gate before worker fields or evaluation use a scheme", async () => {
    const draft = buildDraftSchemeFromExtraction(
      {
        schemeName: "Artisan Tool Grant",
        benefit: "INR 10,000 toolkit voucher",
        documents: ["Artisan ID"],
        howToApply: "Apply at District Industries Centre.",
        rules: [
          {
            kind: "condition",
            field: "artisan_registered",
            label: "Registered artisan",
            operator: "==",
            valueType: "boolean",
            booleanValue: true,
            sourceQuote: "Must be a registered artisan.",
            pageNumber: 1,
          },
        ],
        exclusions: [],
      },
      "artisan.pdf"
    );
    saveScheme(draft);

    const fieldsBefore = (await (await fetch(`${baseUrl}/api/worker/fields`)).json()) as {
      fields: Array<{ field: string }>;
    };
    assert.ok(!fieldsBefore.fields.some((f) => f.field === "artisan_registered"));

    const approveRes = await fetch(
      `${baseUrl}/api/manager/schemes/${encodeURIComponent(draft.id)}/approve`,
      {
        method: "POST",
        headers: { Cookie: adminCookie },
      }
    );
    assert.equal(approveRes.status, 200);

    const fieldsAfter = (await (await fetch(`${baseUrl}/api/worker/fields`)).json()) as {
      fields: Array<{ field: string }>;
    };
    assert.ok(fieldsAfter.fields.some((f) => f.field === "artisan_registered"));

    const evalRes = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: { artisan_registered: true } }),
    });
    const evalBody = (await evalRes.json()) as {
      evaluations: Array<{ schemeId: string; status: string }>;
    };
    const match = evalBody.evaluations.find((e) => e.schemeId === draft.id);
    assert.equal(match?.status, "Eligible");
  });

  it("rejects non-PDF uploads and missing files cleanly for authenticated admins", async () => {
    const emptyRes = await fetch(`${baseUrl}/api/manager/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    assert.equal(emptyRes.status, 400);

    const form = new FormData();
    form.append("pdf", new Blob(["not a pdf"], { type: "text/plain" }), "notes.txt");
    const badFileRes = await fetch(`${baseUrl}/api/manager/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie },
      body: form,
    });
    assert.equal(badFileRes.status, 400);
    const badBody = (await badFileRes.json()) as { error: string };
    assert.ok(badBody.error.includes("PDF"));
  });
});
