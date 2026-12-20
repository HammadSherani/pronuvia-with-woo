import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIN_KEY_LENGTH = 32;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const sha256 = (s: string) => createHash("sha256").update(s).digest();

function keyAccepted(req: NextRequest): boolean {
  const expected = process.env.SPEED_TO_LEAD_API_KEY?.trim() ?? "";
  if (expected.length < MIN_KEY_LENGTH) {
    console.error(`[speed-to-lead] SPEED_TO_LEAD_API_KEY is missing or shorter than ${MIN_KEY_LENGTH} characters`);
    return false;
  }
  const given = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1].trim() ?? "";
  return timingSafeEqual(sha256(given), sha256(expected));
}

// "2026-12-20" or a full time with a zone, "2026-12-20T15:00:00Z"
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;
function parseDate(value: string): Date | null {
  if (!ISO_DATE.test(value)) return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

// Read-only list of practitioners and their sign-up consents for the client's
// CRM (Speed to Lead). Only GET exists, and only the fields selected below
// leave the system. Guide for the client: docs/SPEED-TO-LEAD-API.md
export async function GET(req: NextRequest) {
  if (!keyAccepted(req)) return reply({ error: "Unauthorized" }, 401);

  const params = req.nextUrl.searchParams;

  const dates: { since?: Date; updatedSince?: Date } = {};
  for (const name of ["since", "updatedSince"] as const) {
    const value = params.get(name);
    if (value === null) continue;
    const date = parseDate(value);
    if (!date) return reply({ error: `${name} must be a date like 2026-12-20 or 2026-12-20T15:00:00Z` }, 400);
    dates[name] = date;
  }

  const limit = Number(params.get("limit") ?? DEFAULT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return reply({ error: `limit must be a whole number from 1 to ${MAX_LIMIT}` }, 400);
  }

  const cursor = params.get("cursor");
  if (cursor !== null && !/^[0-9a-f]{24}$/i.test(cursor)) {
    return reply({ error: "cursor must be the nextCursor value from the previous page" }, 400);
  }

  try {
    const rows = await prisma.partneringPhysician.findMany({
      where: {
        ...(dates.since && { createdAt: { gte: dates.since } }),
        ...(dates.updatedSince && { updatedAt: { gte: dates.updatedSince } }),
        ...(cursor && { id: { gt: cursor } }),
      },
      orderBy: { id: "asc" },
      take: limit + 1, // one extra row tells whether there is a next page
      select: {
        id: true, firstName: true, lastName: true, email: true, phone: true, mobilePhone: true,
        isApproved: true, createdAt: true, updatedAt: true,
        consentProfessional: true, consentAccountMessages: true, consentMarketing: true, consentAt: true,
      },
    });

    const page = rows.slice(0, limit);
    return reply({
      data: page.map((p) => ({
        id:          p.id,
        firstName:   p.firstName,
        lastName:    p.lastName,
        email:       p.email,
        phone:       p.phone,
        mobilePhone: p.mobilePhone,
        status:      p.isApproved,
        signedUpAt:  p.createdAt,
        updatedAt:   p.updatedAt,
        // null = never asked (signed up before the checkboxes, or added by staff)
        consents: {
          professional:    p.consentAt ? p.consentProfessional : null,
          accountMessages: p.consentAt ? p.consentAccountMessages : null,
          marketing:       p.consentAt ? p.consentMarketing : null,
          answeredAt:      p.consentAt,
        },
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    });
  } catch (e) {
    console.error("[speed-to-lead] read failed:", e);
    return reply({ error: "Could not read the data, please try again" }, 500);
  }
}
