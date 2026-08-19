import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedTonalliUser } from "./session";
import { resolveAuthenticatedCommerceUser } from "./commerce-user";

const sessionUser: AuthenticatedTonalliUser = {
  address: "ecash:qbuyer",
  alias: "untrusted-session-alias",
  network: "eCash",
  version: "TonalliAuth-v1",
  issuedAt: "2026-06-15T00:00:00.000Z",
};

describe("commerce user identity resolution", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.TONALLI_AUTH_STORE;
    delete process.env.TONALLI_AUTH_DEV_BYPASS;
    delete process.env.TONALLI_USER_STORE;
  });

  it("preserves address-based ids for memory stores", async () => {
    const lookup = vi.fn();

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, lookup),
    ).resolves.toEqual({
      ...sessionUser,
      userId: "ecash:qbuyer",
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("resolves the internal Prisma user id from the authenticated address", async () => {
    process.env.TONALLI_AUTH_STORE = "prisma";
    const lookup = vi.fn(async () => ({
      id: "c0f9fbc9-df7d-4fb3-8bf0-70aed45a79ca",
      address: "ecash:qbuyer",
      alias: "buyer.xec",
    }));

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, lookup),
    ).resolves.toEqual({
      ...sessionUser,
      userId: "c0f9fbc9-df7d-4fb3-8bf0-70aed45a79ca",
      alias: "buyer.xec",
    });
    expect(lookup).toHaveBeenCalledWith("ecash:qbuyer");
  });

  it("does not authorize an authenticated address without a Prisma user", async () => {
    process.env.TONALLI_AUTH_STORE = "prisma";

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, async () => null),
    ).resolves.toBeNull();
  });

  it("preserves existing non-production dev-bypass Prisma smokes", async () => {
    vi.stubEnv("NODE_ENV", "development");
    process.env.TONALLI_AUTH_STORE = "prisma";
    process.env.TONALLI_AUTH_DEV_BYPASS = "true";

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, async () => null),
    ).resolves.toMatchObject({
      userId: "ecash:qbuyer",
      address: "ecash:qbuyer",
    });
  });

  it("never applies the dev fallback in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.TONALLI_AUTH_STORE = "prisma";
    process.env.TONALLI_AUTH_DEV_BYPASS = "true";

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, async () => null),
    ).resolves.toBeNull();
  });

  it("allows an explicit user store to override the auth challenge store", async () => {
    process.env.TONALLI_AUTH_STORE = "memory";
    process.env.TONALLI_USER_STORE = "prisma";

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, async () => ({
        id: "internal-user-id",
        address: "ecash:qbuyer",
        alias: null,
      })),
    ).resolves.toMatchObject({
      userId: "internal-user-id",
      address: "ecash:qbuyer",
      alias: undefined,
    });
  });

  it("rejects unsupported commerce user stores", async () => {
    process.env.TONALLI_USER_STORE = "redis";

    await expect(
      resolveAuthenticatedCommerceUser(sessionUser, async () => null),
    ).rejects.toThrow("Unsupported TONALLI_USER_STORE value: redis");
  });
});
