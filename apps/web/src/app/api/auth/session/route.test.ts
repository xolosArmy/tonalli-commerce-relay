import { afterEach, describe, expect, it } from "vitest";

import {
  createTonalliSessionToken,
  TONALLI_SESSION_COOKIE_NAME,
} from "@/server/auth/session";

import { GET } from "./route";

describe("GET /api/auth/session", () => {
  afterEach(() => {
    delete process.env.TONALLI_AUTH_SESSION_SECRET;
    delete process.env.TONALLI_AUTH_STORE;
    delete process.env.TONALLI_USER_STORE;
  });

  it("reports an unauthenticated request", async () => {
    const response = await GET(
      new Request("http://localhost:3000/api/auth/session"),
    );

    await expect(response.json()).resolves.toEqual({ authenticated: false });
  });

  it("returns the server-resolved commerce identity", async () => {
    process.env.TONALLI_AUTH_SESSION_SECRET = "test-secret";
    const token = await createTonalliSessionToken({
      address: "ecash:qbuyer",
      alias: "buyer.xec",
    });
    const response = await GET(
      new Request("http://localhost:3000/api/auth/session", {
        headers: {
          cookie: `${TONALLI_SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );

    await expect(response.json()).resolves.toEqual({
      authenticated: true,
      commerceReady: true,
      userId: "ecash:qbuyer",
      address: "ecash:qbuyer",
      alias: "buyer.xec",
    });
  });
});
