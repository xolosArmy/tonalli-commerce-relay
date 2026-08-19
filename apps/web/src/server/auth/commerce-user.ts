import type { AuthenticatedTonalliUser } from "./session";

export interface AuthenticatedCommerceUser extends AuthenticatedTonalliUser {
  userId: string;
}

interface PersistedCommerceUser {
  id: string;
  address: string;
  alias: string | null;
}

export type CommerceUserLookup = (
  address: string,
) => Promise<PersistedCommerceUser | null>;

export async function resolveAuthenticatedCommerceUser(
  sessionUser: AuthenticatedTonalliUser,
  lookup: CommerceUserLookup = findPrismaUserByAddress,
): Promise<AuthenticatedCommerceUser | null> {
  if (getCommerceUserStore() === "memory") {
    return {
      ...sessionUser,
      userId: sessionUser.address,
    };
  }

  const persistedUser = await lookup(sessionUser.address);

  if (persistedUser === null) {
    if (
      process.env.NODE_ENV !== "production" &&
      process.env.TONALLI_AUTH_DEV_BYPASS === "true"
    ) {
      return {
        ...sessionUser,
        userId: sessionUser.address,
      };
    }

    return null;
  }

  return {
    ...sessionUser,
    userId: persistedUser.id,
    address: persistedUser.address,
    alias: persistedUser.alias ?? undefined,
  };
}

function getCommerceUserStore(): "memory" | "prisma" {
  const configuredStore = process.env.TONALLI_USER_STORE;
  const store =
    configuredStore === undefined || configuredStore.trim().length === 0
      ? process.env.TONALLI_AUTH_STORE
      : configuredStore;

  if (store === undefined || store === "" || store === "memory") {
    return "memory";
  }

  if (store === "prisma") {
    return "prisma";
  }

  throw new Error(`Unsupported TONALLI_USER_STORE value: ${store}`);
}

async function findPrismaUserByAddress(
  address: string,
): Promise<PersistedCommerceUser | null> {
  const { prisma } = await import("@xolosarmy/db");

  return prisma.user.findUnique({
    where: { address },
    select: {
      id: true,
      address: true,
      alias: true,
    },
  });
}
