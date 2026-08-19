import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertSameAddress,
  assertSameUser,
  getAuthorizedArbitratorUserIds,
  getAuthorizedModeratorUserIds,
  getSessionUserId,
  isProductionAuthRequired,
  requireTonalliUser,
} from "./require-auth";
import {
  createTonalliSessionToken,
  TONALLI_SESSION_COOKIE_NAME,
} from "./session";
import type { AuthenticatedCommerceUser } from "./commerce-user";

const sessionUser: AuthenticatedCommerceUser = {
  userId: "internal-buyer-id",
  address: "ecash:qbuyer",
  alias: "buyer",
  network: "eCash",
  version: "TonalliAuth-v1",
  issuedAt: "2026-06-15T00:00:00.000Z",
};

describe("require-auth helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.TONALLI_AUTH_SESSION_SECRET;
    delete process.env.TONALLI_REQUIRE_AUTH;
    delete process.env.TONALLI_ARBITRATOR_USER_IDS;
    delete process.env.TONALLI_MODERATOR_USER_IDS;
  });

  it("uses the resolved commerce user id for authorization", () => {
    expect(getSessionUserId(sessionUser)).toBe("internal-buyer-id");
    expect(assertSameUser(sessionUser, "internal-buyer-id")).toBe(true);
    expect(assertSameUser(sessionUser, "ecash:qbuyer")).toBe(false);
    expect(assertSameUser(sessionUser, "ecash:qother")).toBe(false);
    expect(assertSameAddress(sessionUser, "ecash:qbuyer")).toBe(true);
    expect(assertSameAddress(sessionUser, "ecash:qother")).toBe(false);
  });

  it("resolves a valid Tonalli session before authorizing it", async () => {
    process.env.TONALLI_AUTH_SESSION_SECRET = "test-secret";
    const token = await createTonalliSessionToken({ address: "ecash:qbuyer" });
    const request = new Request("http://localhost/api/orders", {
      headers: {
        cookie: `${TONALLI_SESSION_COOKIE_NAME}=${token}`,
      },
    });

    await expect(
      requireTonalliUser(request, async (authenticatedUser) => ({
        ...authenticatedUser,
        userId: "internal-buyer-id",
      })),
    ).resolves.toMatchObject({
      userId: "internal-buyer-id",
      address: "ecash:qbuyer",
    });
  });

  it("requires auth in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(isProductionAuthRequired()).toBe(true);
  });

  it("allows legacy dev mode unless TONALLI_REQUIRE_AUTH is true", () => {
    vi.stubEnv("NODE_ENV", "development");

    expect(isProductionAuthRequired()).toBe(false);

    process.env.TONALLI_REQUIRE_AUTH = "true";

    expect(isProductionAuthRequired()).toBe(true);
  });

  it("parses arbitrator and moderator allowlists", () => {
    process.env.TONALLI_ARBITRATOR_USER_IDS = "ecash:qarb, ecash:qarb2";
    process.env.TONALLI_MODERATOR_USER_IDS = "ecash:qmod";

    expect(getAuthorizedArbitratorUserIds()).toEqual([
      "ecash:qarb",
      "ecash:qarb2",
    ]);
    expect(getAuthorizedModeratorUserIds()).toEqual(["ecash:qmod"]);
  });
});
