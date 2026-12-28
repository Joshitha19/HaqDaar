import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { AuthConfig } from "../src/auth.js";
import { createApp } from "../src/server.js";
import { resetStore } from "../src/store.js";

describe("HaqDaar Admin Login & Open User Access", () => {
  let baseUrl = "";
  let closeServer: () => Promise<void>;

  const testAuth: AuthConfig = {
    adminUsername: "admin",
    adminPassword: "admin123",
    usingDefaultAdmin: true,
    sessionSecret: "unit_test_hmac_secret",
    isProduction: false,
  };

  before(async () => {
    resetStore();
    const app = createApp({ authConfig: testAuth });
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

  it("allows open user routes without sign-in while blocking admin routes until admin login", async () => {
    assert.equal((await fetch(`${baseUrl}/api/worker/fields`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/manager/schemes`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/manager/upload`, { method: "POST" })).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/manager/schemes/sample-senior-pension/approve`, {
          method: "POST",
        })
      ).status,
      401
    );
  });

  it("logs in admin with default username and password, rejects wrong credentials, and revokes on logout", async () => {
    const badLogin = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123" }),
    });
    assert.equal(goodLogin.status, 200);
    const loginBody = (await goodLogin.json()) as { isAdmin: boolean; adminUsername: string };
    assert.equal(loginBody.isAdmin, true);
    assert.equal(loginBody.adminUsername, "admin");

    const adminCookie = (goodLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    assert.equal(
      (await fetch(`${baseUrl}/api/manager/schemes`, { headers: { Cookie: adminCookie } })).status,
      200
    );

    await fetch(`${baseUrl}/api/auth/admin/logout`, {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    const sessionRes = await fetch(`${baseUrl}/api/auth/session`);
    const sessionBody = (await sessionRes.json()) as { isAdmin: boolean };
    assert.equal(sessionBody.isAdmin, false);
  });
});
