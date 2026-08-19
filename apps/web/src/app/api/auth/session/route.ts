import { NextResponse } from "next/server";

import { getAuthenticatedTonalliUser } from "@/server/auth/session";
import { resolveAuthenticatedCommerceUser } from "@/server/auth/commerce-user";

export async function GET(request: Request) {
  const user = await getAuthenticatedTonalliUser(request);

  if (user === null) {
    return NextResponse.json({ authenticated: false });
  }

  const commerceUser = await resolveAuthenticatedCommerceUser(user);

  return NextResponse.json({
    authenticated: true,
    commerceReady: commerceUser !== null,
    userId: commerceUser?.userId ?? null,
    address: commerceUser?.address ?? user.address,
    alias: commerceUser === null ? user.alias : commerceUser.alias,
  });
}
