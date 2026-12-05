// Emails through WordPress (WP_MAIL_KEY) and the refund buttons. Runs against a
// local stand-in for the WP route; nothing leaves this machine and no database
// is written (DATABASE_URL points nowhere, so the Email Log write just fails).
//   DATABASE_URL="mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=300" tsx --conditions=react-server scripts/wp-mail.spec.mts
import { createServer } from "node:http";

if (!/127\.0\.0\.1:1\//.test(process.env.DATABASE_URL ?? "")) throw new Error("run with the dummy DATABASE_URL from the header");

type Seen = { key?: string; body: Record<string, unknown> };
const seen: Seen[] = [];
let plan: number[] = [];               // HTTP statuses to answer with, in turn (then 200)
let blocked = false;
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    seen.push({ key: req.headers["x-pronuvia-mail-key"] as string | undefined, body: JSON.parse(raw || "{}") });
    const status = plan.shift() ?? 200;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(status === 200
      ? JSON.stringify({ sent: true, blocked })
      : JSON.stringify({ code: status === 401 ? "pronuvia_mail_forbidden" : "pronuvia_mail_failed", message: status === 401 ? "Wrong or missing key." : "SMTP connect() failed." }));
  });
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;
process.env.WOO_URL = `http://localhost:${port}`;
process.env.WP_MAIL_KEY = "k_0123456789abcdefghijKLMN";
process.env.SENDGRID_API_KEY = "SG.should-never-be-used";
process.env.SMTP_USER = "never@example.com"; process.env.SMTP_PASS = "x";
delete process.env.EMAIL_ALLOWLIST;

const { sendMail, sendMailQuietly } = await import("@/lib/email/mailer");
const { wooRefundKind } = await import("@/lib/orders/refunds");

let failed = 0;
const check = (n: string, p: boolean, d: unknown = "") => { if (!p) failed++; console.log(p ? "PASS" : "FAIL", n, p ? "" : JSON.stringify(d)); };

// 1. A normal email with cc / bcc and a PDF
await sendMail({
  to: "patient@example.com", cc: ["doctor@example.com", "patient@example.com"], bcc: ["office@example.com"],
  subject: "Order #13760 confirmed", html: '<img src="cid:pronuvia-logo"><p>Hi</p>',
  attachments: [{ filename: "invoice-13760.pdf", content: Buffer.from("%PDF-1.4 test"), type: "application/pdf" }],
  type: "Order Confirmation", relatedId: "13760",
});
const a = seen.at(-1)!;
check("one request to WordPress", seen.length === 1, seen.length);
check("key header sent", a.key === "k_0123456789abcdefghijKLMN");
check("to / cc (without the To address) / bcc", a.body.to === "patient@example.com" && JSON.stringify(a.body.cc) === '["doctor@example.com"]' && JSON.stringify(a.body.bcc) === '["office@example.com"]', a.body);
check("from Pronuvia <info@pronuvia.com>", JSON.stringify(a.body.from) === JSON.stringify({ name: "Pronuvia", email: "info@pronuvia.com" }), a.body.from);
check("logo swapped for its public URL", typeof a.body.html === "string" && !a.body.html.includes("cid:") && a.body.html.includes("/assets/logo.png"));
const att = (a.body.attachments as { filename: string; content: string; type: string }[])[0];
check("PDF as base64", att?.filename === "invoice-13760.pdf" && Buffer.from(att.content, "base64").toString() === "%PDF-1.4 test" && att.type === "application/pdf", att);
check("has an id", typeof a.body.id === "string" && (a.body.id as string).length > 10);

// 2. WordPress busy twice, then OK: tried again with the same id
seen.length = 0; plan = [503, 500];
const ok = await sendMailQuietly({ to: "patient@example.com", subject: "Retry test", html: "<p>x</p>" });
check("sent after two retries", ok && seen.length === 3, { ok, n: seen.length });
check("same id on every attempt", new Set(seen.map((s) => s.body.id)).size === 1);

// 3. Wrong key: not retried, reported as failed
seen.length = 0; plan = [401];
let threw = "";
try { await sendMail({ to: "patient@example.com", subject: "Key test", html: "<p>x</p>" }); } catch (e) { threw = (e as Error).message; }
check("refusal not retried", seen.length === 1, seen.length);
check("failure thrown with the reason", /Wrong or missing key/.test(threw), threw);

// 4. Down for good: 3 attempts, then failed (sendMailQuietly → false)
seen.length = 0; plan = [502, 502, 502];
check("down: sendMailQuietly gives false", (await sendMailQuietly({ to: "p@example.com", subject: "Down", html: "<p>x</p>" })) === false && seen.length === 3, seen.length);

// 5. Stopped by the staging guard on the copy: not counted as sent
seen.length = 0; blocked = true;
check("guard stop → not counted as sent", (await sendMailQuietly({ to: "realdoctor@example.com", subject: "Guard", html: "<p>x</p>" })) === false);
blocked = false;

// 6. Refund buttons (same as login2)
check('"manually" on a card order: record only', wooRefundKind({ refunded_payment: false }, { wallet: false, stripe: true }) === "manual");
check('"manually" (field missing): record only', wooRefundKind({}, { wallet: false, stripe: true }) === "manual");
check('"via Stripe" on a card order: card', wooRefundKind({ refunded_payment: true }, { wallet: false, stripe: true }) === "card");
check('"via Stripe" without a Stripe payment: team told', wooRefundKind({ refunded_payment: true }, { wallet: false, stripe: false }) === "no-card");
check("wallet order: wallet", wooRefundKind({ refunded_payment: true }, { wallet: true, stripe: false }) === "wallet");

server.close();
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
