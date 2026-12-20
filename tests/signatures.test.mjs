import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import "../public/signatures.js";

const S = globalThis.WebhookSignatures;
const body = JSON.stringify({ hello: "world", n: 1 });
const req = (headers, b = body) => ({ headers, body: b, encoding: "utf8" });
const hmac = (key, data, enc = "hex") => createHmac("sha256", key).update(data).digest(enc);

test("GitHub", async () => {
  const r = req({ "x-hub-signature-256": "sha256=" + hmac("s3cret", body) });
  assert.equal((await S.verify("github", r, "s3cret")).ok, true);
  assert.equal((await S.verify("github", r, "wrong")).ok, false);
});

test("Stripe", async () => {
  const t = Math.floor(Date.now() / 1000);
  const r = req({ "stripe-signature": `t=${t},v1=${hmac("whsec_x", `${t}.${body}`)},v0=zzz` });
  assert.equal((await S.verify("stripe", r, "whsec_x")).ok, true);
  assert.equal((await S.verify("stripe", req(r.headers, body + " "), "whsec_x")).ok, false);
});

test("Shopify", async () => {
  const r = req({ "x-shopify-hmac-sha256": hmac("shp", body, "base64") });
  assert.equal((await S.verify("shopify", r, "shp")).ok, true);
});

test("Slack", async () => {
  const ts = "1700000000";
  const r = req({ "x-slack-signature": "v0=" + hmac("sl", `v0:${ts}:${body}`), "x-slack-request-timestamp": ts });
  assert.equal((await S.verify("slack", r, "sl")).ok, true);
});

test("Standard Webhooks", async () => {
  const key = Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw");
  const secret = "whsec_" + key.toString("base64");
  const id = "msg_1", ts = "1700000000";
  const sig = hmac(key, `${id}.${ts}.${body}`, "base64");
  const r = req({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,bad v1,${sig}` });
  assert.equal((await S.verify("standard", r, secret)).ok, true);
});

test("Generic hex and base64", async () => {
  const r = req({ "x-sig": hmac("g", body), "x-sig64": hmac("g", body, "base64") });
  assert.equal((await S.verify("generic", r, "g", { header: "X-Sig", encoding: "hex" })).ok, true);
  assert.equal((await S.verify("generic", r, "g", { header: "x-sig64", encoding: "base64" })).ok, true);
});

test("sign() output verifies", async () => {
  const gh = await S.sign("github", "demo_secret", body);
  assert.equal((await S.verify("github", req({ "x-hub-signature-256": gh["X-Hub-Signature-256"] }), "demo_secret")).ok, true);
  const st = await S.sign("stripe", "demo_secret", body);
  assert.equal((await S.verify("stripe", req({ "stripe-signature": st["Stripe-Signature"] }), "demo_secret")).ok, true);
});

test("detects scheme from headers", () => {
  assert.equal(S.detectScheme({ "stripe-signature": "x" }), "stripe");
  assert.equal(S.detectScheme({ "x-hub-signature-256": "x" }), "github");
  assert.equal(S.detectScheme({ "content-type": "x" }), null);
});
