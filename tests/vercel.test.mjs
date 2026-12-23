import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
const db = new Map(); let n = 0;
const srv = createServer(async (q, r) => {
  let b = ""; for await (const c of q) b += c;
  assert.equal(q.headers.authorization, "Bearer t"); n++;
  const [c, k, f, v] = JSON.parse(b); const h = db.get(k) || new Map(); let result;
  if (c === "HSET") { result = h.has(f) ? 0 : 1; h.set(f, v); db.set(k, h); }
  else if (c === "HGET") result = h.get(f) ?? null;
  else if (c === "HDEL") result = h.delete(f) ? 1 : 0;
  else if (c === "HKEYS") result = [...h.keys()];
  r.end(JSON.stringify({ result }));
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
process.env.KV_REST_API_URL = `http://127.0.0.1:${srv.address().port}`; process.env.KV_REST_API_TOKEN = "t";
test.after(() => srv.close());
const hook = (await import("../api/hook.mjs")).default, api = (await import("../api/inspector.mjs")).default;
const bin = "abcdefgh12345678", H = "https://x.test";
const call = (p, o) => api.fetch(new Request(`${H}/api/inspector?__path=${p}`, o)).then((r) => r.json());

test("captures via rewritten and original URLs, without platform secrets", async () => {
  const headers = { "x-vercel-oidc-token": "SECRET", "x-invocation-id": "SECRET", cookie: "a=1; _vercel_jwt=SECRET", "x-forwarded-for": "1.2.3.4", "x-github-event": "push" };
  let r = await hook.fetch(new Request(`${H}/api/hook?__path=${bin}/stripe&wlpath=${bin}/stripe&q=1&path=mine`, { method: "POST", headers, body: '{"a":1}' }));
  assert.equal(r.status, 200); assert.equal(await r.text(), '{"ok":true}');
  r = await hook.fetch(new Request(`${H}/h/${bin}/two?q=2`, { method: "GET" })); assert.equal(r.status, 200);
  const { requests, total } = await call(`bins/${bin}/requests`);
  assert.equal(total, 2);
  const s = requests.find((x) => x.path === "/stripe");
  assert.deepEqual(s.query, { q: "1", path: "mine" }); assert.equal(s.body, '{"a":1}'); assert.equal(s.ip, "1.2.3.4");
  assert.equal(s.headers.cookie, "a=1"); assert.equal(s.headers["x-github-event"], "push");
  assert.ok(!JSON.stringify(requests).includes("SECRET"));
  assert.ok(requests.some((x) => x.path === "/two" && x.query.q === "2"));
});
test("idle poll costs one command", async () => {
  const { requests } = await call(`bins/${bin}/requests`); n = 0;
  const newest = requests.map((r) => r.id).sort()[0];
  const r = await call(`bins/${bin}/requests&after=${newest}`);
  assert.equal(r.requests.length, 0); assert.equal(n, 1);
});
test("custom response, binary body, HEAD, delete, bad ids, private replay", async () => {
  await call(`bins/${bin}/config`, { method: "PUT", body: JSON.stringify({ status: 503, contentType: "text/plain", body: "no" }) });
  let r = await hook.fetch(new Request(`${H}/api/hook?__path=${bin}`, { method: "POST", body: new Uint8Array([255, 0, 254]) }));
  assert.equal(r.status, 503); assert.equal(await r.text(), "no");
  r = await hook.fetch(new Request(`${H}/api/hook?__path=${bin}`, { method: "HEAD" })); assert.equal(r.status, 503);
  const { requests } = await call(`bins/${bin}/requests`);
  assert.ok(requests.some((x) => x.encoding === "base64"));
  assert.equal((await hook.fetch(new Request(`${H}/api/hook?__path=BAD`))).status, 404);
  const bad = await call("replay", { method: "POST", body: JSON.stringify({ bin, requestId: requests[0].id, target: "http://169.254.169.254/" }) });
  assert.match(bad.error, /private/);
  assert.equal((await call(`bins/${bin}/requests/${requests[0].id}`, { method: "DELETE" })).deleted, 1);
  assert.equal((await call(`bins/${bin}/requests`, { method: "DELETE" })).deleted, 3);
  assert.equal((await call(`bins/${bin}/requests`)).total, 0);
});
test("keeps the newest 100", async () => {
  for (let i = 0; i < 103; i++) await hook.fetch(new Request(`${H}/h/${bin}`, { method: "POST", body: String(i) }));
  assert.equal((await call(`bins/${bin}/requests`)).total, 100);
});
test("reports missing storage", async () => {
  const u = process.env.KV_REST_API_URL; delete process.env.KV_REST_API_URL;
  assert.equal((await hook.fetch(new Request(`${H}/h/${bin}`))).status, 503); process.env.KV_REST_API_URL = u;
});
