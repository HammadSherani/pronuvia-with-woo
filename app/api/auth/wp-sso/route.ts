import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { prisma } from "@/lib/db/prisma";
import { createSession } from "@/lib/auth/session";
import { ApprovalStatus, Role } from "@/generated/prisma/enums";
import { duplicateKeyField } from "@/lib/db/prisma-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/auth/wp-sso?token=… → signs a doctor or Medical Rep in here after
// they signed in on WordPress (login2.pronuvia.com), so they keep using that
// address. WordPress checked the password; the WP plugin "Pronuvia SSO" then
// sends them here with an HS256 token signed with WOO_SSO_SECRET (the same as
// PRONUVIA_SSO_SECRET in wp-config.php), valid for 60 seconds and usable once.
// The token names the account here and its WordPress account, which must be
// linked to each other. Anything wrong → the normal sign-in page.

const AUDIENCE = "pronuvia-portal-sso";
const DASHBOARD = { [Role.SALES_REP]: "/sales/shop", [Role.PHYSICIAN]: "/physician/shop" } as const;

type Claims = { sub?: string; role?: string; wp?: number; email?: string; jti?: string };

export async function GET(req: NextRequest) {
  const toLogin = (why: string) => {
    console.warn("[wp-sso] refused:", why);
    return NextResponse.redirect(new URL("/login", req.url));
  };

  const secret = process.env.WOO_SSO_SECRET ?? "";
  if (secret.length < 32) return toLogin("WOO_SSO_SECRET is not set");
  const token = req.nextUrl.searchParams.get("token");
  if (!token) return toLogin("no token");

  let claims: Claims;
  try {
    ({ payload: claims } = await jwtVerify<Claims>(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"], audience: AUDIENCE, maxTokenAge: "90s", clockTolerance: 30,
    }));
  } catch (e) {
    return toLogin(`bad token (${e instanceof Error ? e.message : e})`);
  }
  const { sub, role, wp, email, jti } = claims;
  if (!sub || !/^[a-f0-9]{24}$/i.test(sub) || !jti || !Number.isInteger(wp) || !email) return toLogin("incomplete token");
  if (role !== Role.SALES_REP && role !== Role.PHYSICIAN) return toLogin(`role ${role}`);

  // Each token works once
  try {
    await prisma.ssoTokenUse.create({ data: { id: jti.slice(0, 100) } });
  } catch (e) {
    if (duplicateKeyField(e) !== null) return toLogin("token already used");
    throw e;
  }
  prisma.ssoTokenUse.deleteMany({ where: { usedAt: { lt: new Date(Date.now() - 24 * 3600_000) } } }).catch(() => {});

  const user = role === Role.SALES_REP
    ? await prisma.salesRepresentative.findUnique({ where: { id: sub }, select: { id: true, email: true, wooCustomerId: true } })
    : await prisma.partneringPhysician.findUnique({ where: { id: sub }, select: { id: true, email: true, wooCustomerId: true, isApproved: true } });
  if (!user) return toLogin(`no ${role} ${sub}`);
  if (user.wooCustomerId !== wp) return toLogin(`${sub} is not linked to WordPress #${wp}`);
  if (user.email.toLowerCase() !== email.toLowerCase()) return toLogin(`${sub}: email differs`);
  if ("isApproved" in user && user.isApproved !== ApprovalStatus.APPROVED) return toLogin(`${sub} is ${user.isApproved}`);

  await createSession(user.id, role, user.email);
  return NextResponse.redirect(new URL(DASHBOARD[role], req.url));
}
