import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/server.js";

describe("HaqDaar User API (open access)", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    const app = createApp();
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
    await closeServer();
  });

  it("serves health, sample schemes, and required worker fields without login", async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const fieldsRes = await fetch(`${baseUrl}/api/worker/fields`);
    assert.equal(fieldsRes.status, 200);
    const fieldsBody = (await fieldsRes.json()) as {
      approvedSchemeCount: number;
      hasSampleSchemes: boolean;
      fields: Array<{ field: string }>;
    };
    assert.equal(fieldsBody.approvedSchemeCount, 5);
    assert.equal(fieldsBody.hasSampleSchemes, true);
    assert.ok(fieldsBody.fields.some((f) => f.field === "age"));
  });

  it("evaluates citizen profile statelessly with proof and sample labels", async () => {
    const evalRes = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profile: {
          age: 65,
          gender: "female",
          annual_household_income: 80000,
          has_bpl_card: true,
          is_government_pensioner: false,
          occupation: "farmer",
          is_student: false,
          has_disability: true,
          is_income_tax_payer: false,
          received_device_last_3_years: false,
        },
      }),
    });
    assert.equal(evalRes.status, 200);
    const body = (await evalRes.json()) as {
      guidanceNotice: string;
      evaluations: Array<{ schemeId: string; status: string; isSample: boolean }>;
    };

    assert.equal(body.guidanceNotice, "Guidance only. Confirm with the official department.");
    assert.equal(body.evaluations.length, 5);
    assert.ok(body.evaluations.every((e) => e.isSample === true));

    const byId = new Map(body.evaluations.map((e) => [e.schemeId, e.status]));
    assert.equal(byId.get("sample-senior-pension"), "Eligible");
    assert.equal(byId.get("sample-small-farmer-input"), "Eligible");
    assert.equal(byId.get("sample-women-livelihood"), "Eligible");
    assert.equal(byId.get("sample-student-scholarship"), "Not eligible");
    assert.equal(byId.get("sample-disability-assistive"), "Need more info");
  });
});
