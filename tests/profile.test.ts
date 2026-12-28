import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

describe("HaqDaar Step 2 & 3: User Profile (last 4 digits only) & Eligible Schemes", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    resetStore();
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
    resetStore();
    await closeServer();
  });

  it("rejects full Aadhaar/PAN/ABHA numbers and forbidden full-ID keys", async () => {
    const fullAadhaar = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Asha Demo",
        aadhaarLast4: "123456789012",
      }),
    });
    assert.equal(fullAadhaar.status, 400);

    const fullPan = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Asha Demo",
        panLast4: "ABCDE1234F",
      }),
    });
    assert.equal(fullPan.status, 400);

    const forbiddenKey = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Asha Demo",
        aadhaarFull: "123456789012",
      }),
    });
    assert.equal(forbiddenKey.status, 400);
  });

  it("saves profile with last-4-digit IDs, computes age from DOB, and evaluates eligible schemes", async () => {
    const putRes = await fetch(`${baseUrl}/api/user/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-user-id": "asha-test" },
      body: JSON.stringify({
        name: "Asha Kumari",
        dateOfBirth: "2000-05-10",
        gender: "female",
        state: "Karnataka",
        district: "Mysuru",
        email: "asha.demo@gmail.com",
        phone: "9000000001",
        occupation: "student",
        annualIncome: 95000,
        category: "OBC",
        student: true,
        disability: false,
        landOwned: 0,
        taxpayer: false,
        aadhaarLast4: "1234",
        panLast4: "999k",
        rationCardLast4: "4321",
        abhaLast4: "5678",
      }),
    });
    assert.equal(putRes.status, 200);
    const saved = (await putRes.json()) as {
      profile: { age: number; panLast4: string; aadhaarLast4: string };
    };
    assert.ok(saved.profile.age >= 25);
    assert.equal(saved.profile.panLast4, "999K");
    assert.equal(saved.profile.aadhaarLast4, "1234");

    const eligRes = await fetch(`${baseUrl}/api/user/eligible-schemes`, {
      headers: { "x-user-id": "asha-test" },
    });
    assert.equal(eligRes.status, 200);
    const eligBody = (await eligRes.json()) as {
      evaluations: Array<{ schemeId: string; status: string }>;
    };
    const byId = new Map(eligBody.evaluations.map((e) => [e.schemeId, e.status]));

    assert.equal(byId.get("sample-student-scholarship"), "Eligible");
    assert.equal(byId.get("sample-senior-pension"), "Not eligible");
    assert.equal(byId.get("sample-women-livelihood"), "Not eligible");
    assert.equal(byId.get("sample-disability-assistive"), "Not eligible");
  });
});
