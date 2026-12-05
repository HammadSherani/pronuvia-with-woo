// Sends an email through the WordPress site (WP plugin "Pronuvia Mail"):
// WordPress hands it to wp_mail(), so it goes out through WP Mail SMTP from
// the address set there, the same way as the site's own emails. On when
// WP_MAIL_KEY is set (the same value as PRONUVIA_MAIL_KEY in wp-config.php);
// the site is WOO_URL.

export type WordPressMail = {
  /** Same id on every attempt: WordPress sends it once even if an answer was lost and it is tried again */
  id:          string;
  to:          string;
  cc?:         string[];
  bcc?:        string[];
  subject:     string;
  html:        string;
  from:        { email: string; name?: string };
  replyTo?:    string;
  attachments: { filename: string; content: string /* base64 */; type?: string }[];
};

export type WordPressMailResult =
  | { ok: true; blocked: boolean; status: number }
  | { ok: false; error: string; status: number };

export function wordpressMailActive(): boolean {
  return !!process.env.WP_MAIL_KEY?.trim();
}

const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function endpoint(): string {
  const raw = process.env.WOO_URL;
  if (!raw) throw new Error("WOO_URL is not set: no WordPress site to send email through.");
  const base = new URL(raw);
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
  // The key travels in a header: never over plain HTTP
  if (base.protocol !== "https:" && !local) throw new Error("WOO_URL must use https.");
  return `${base.origin}${base.pathname.replace(/\/$/, "")}/wp-json/pronuvia/v1/mail`;
}

/**
 * One email to WordPress. Network errors, timeouts, 429 and 5xx (the site
 * busy or down for a moment) are tried again, up to 3 times in all; a
 * refusal (wrong key, bad request) is not.
 */
export async function sendViaWordPress(mail: WordPressMail): Promise<WordPressMailResult> {
  const key = process.env.WP_MAIL_KEY?.trim();
  if (!key) return { ok: false, error: "WP_MAIL_KEY is not set.", status: 0 };
  let url: string;
  try { url = endpoint(); } catch (e) { return { ok: false, error: (e as Error).message, status: 0 }; }

  let last: WordPressMailResult = { ok: false, error: "not sent", status: 0 };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(attempt === 2 ? 1000 : 3000);
    try {
      const res = await fetch(url, {
        method:  "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Pronuvia-Mail-Key": key },
        body:    JSON.stringify(mail),
        signal:  AbortSignal.timeout(TIMEOUT_MS),
        cache:   "no-store",
      });
      const text = await res.text();
      let body: { sent?: boolean; blocked?: boolean; message?: string; code?: string } = {};
      try { body = JSON.parse(text); } catch { /* an HTML error page from the host */ }
      if (res.ok && body.sent) return { ok: true, blocked: !!body.blocked, status: res.status };
      last = { ok: false, status: res.status, error: body.message ? `${body.code ?? "error"}: ${body.message}` : `WordPress answered HTTP ${res.status}` };
      if (res.status !== 429 && res.status < 500) return last;   // refused: trying again won't help
    } catch (e) {
      const timedOut = e instanceof Error && e.name === "TimeoutError";
      last = { ok: false, status: 0, error: timedOut ? `WordPress did not answer within ${TIMEOUT_MS / 1000}s` : `Could not reach WordPress: ${(e as Error).message}` };
    }
  }
  return last;
}
