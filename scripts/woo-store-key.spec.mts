// The Store API key header: sent on guest-cart (anonymous) calls only, never
// with the REST API keys' calls, and not at all when WOO_STORE_API_KEY is unset.
// Runs against a local echo server, nothing leaves this machine.
//   tsx --conditions=react-server scripts/woo-store-key.spec.mts
import { createServer } from "node:http";

const seen: Record<string, string | undefined>[] = [];
const server = createServer((req, res) => {
  seen.push({ path: req.url, key: req.headers["x-pronuvia-store-key"] as string | undefined, auth: req.headers.authorization });
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cart-Token", "t");
  res.end("{}");
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;
process.env.WOO_URL = `http://localhost:${port}`;
process.env.WOO_CONSUMER_KEY = "ck_test";
process.env.WOO_CONSUMER_SECRET = "cs_test";
const { wooFetch } = await import("@/lib/woo/client");

let failed = 0;
const check = (n: string, p: boolean, d: unknown = "") => { if (!p) failed++; console.log(p ? "PASS" : "FAIL", n, p ? "" : JSON.stringify(d)); };

delete process.env.WOO_STORE_API_KEY;
await wooFetch("wc/store/v1/cart", { anonymous: true });
check("no key set: no header", seen.at(-1)!.key === undefined, seen.at(-1));

process.env.WOO_STORE_API_KEY = "s3cret-key-123";
await wooFetch("wc/store/v1/cart", { anonymous: true });
check("store API call carries the key", seen.at(-1)!.key === "s3cret-key-123", seen.at(-1));
check("…and no REST API credentials", seen.at(-1)!.auth === undefined, seen.at(-1));

await wooFetch("wc/v3/products", {});
check("REST API call: credentials, no store key", !!seen.at(-1)!.auth && seen.at(-1)!.key === undefined, seen.at(-1));

server.close();
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
