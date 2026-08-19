import { NextResponse } from "next/server";

import {
  resolveAuthenticatedCommerceUser,
  type AuthenticatedCommerceUser,
} from "./commerce-user";
import {
  getAuthenticatedTonalliUser,
  type AuthenticatedTonalliUser,
} from "./session";

type CommerceUserResolver = (
  sessionUser: AuthenticatedTonalliUser,
) => Promise<AuthenticatedCommerceUser | null>;

export async function requireTonalliUser(
  request: Request,
  resolveUser: CommerceUserResolver = resolveAuthenticatedCommerceUser,
): Promise<AuthenticatedCommerceUser | null> {
  const sessionUser = await getAuthenticatedTonalliUser(request);

  if (sessionUser === null) {
    return null;
  }

  return resolveUser(sessionUser);
}

export function unauthorizedResponse(): NextResponse {
  return NextResponse.json({ error: "Authentication required" }, { status: 401 });
}

export function forbiddenResponse(): NextResponse {
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export function assertSameUser(
  sessionUser: AuthenticatedCommerceUser,
  expectedUserId: string,
): boolean {
  return getSessionUserId(sessionUser) === expectedUserId;
}

export function assertSameAddress(
  sessionUser: AuthenticatedCommerceUser,
  expectedAddress: string,
): boolean {
  return sessionUser.address === expectedAddress;
}

export function getSessionUserId(
  sessionUser: AuthenticatedCommerceUser,
): string {
  return sessionUser.userId;
}

export function isProductionAuthRequired(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.TONALLI_REQUIRE_AUTH === "true"
  );
}

export function getAuthorizedArbitratorUserIds(): string[] {
  return getConfiguredUserIds(process.env.TONALLI_ARBITRATOR_USER_IDS);
}

export function getAuthorizedModeratorUserIds(): string[] {
  return getConfiguredUserIds(process.env.TONALLI_MODERATOR_USER_IDS);
}

function getConfiguredUserIds(value: string | undefined): string[] {
  if (value === undefined) {
    return [];
  }

  return value
    .split(",")
    .map((userId) => userId.trim())
    .filter((userId) => userId.length > 0);
}
