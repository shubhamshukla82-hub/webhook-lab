// HMAC signature helpers for common webhook providers. Runs entirely in the browser.
(function (global) {
  const enc = new TextEncoder();

  function toHex(buf) {
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  function toBase64(buf) {
    let s = "";
    for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
    return btoa(s);
  }
  function fromBase64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function concat(...parts) {
    const arrays = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
    const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
    let o = 0;
    for (const a of arrays) { out.set(a, o); o += a.length; }
    return out;
  }
  async function hmac(keyBytes, data) {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return crypto.subtle.sign("HMAC", key, data);
  }
  // Constant-time-ish comparison; good enough for a debugging tool.
  function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }
  function bodyBytes(req) {
    return req.encoding === "base64" ? fromBase64(req.body || "") : enc.encode(req.body || "");
  }
  const h = (req, name) => req.headers[name.toLowerCase()];

  function detectScheme(headers) {
    if (headers["stripe-signature"]) return "stripe";
    if (headers["x-hub-signature-256"]) return "github";
    if (headers["x-shopify-hmac-sha256"]) return "shopify";
    if (headers["x-slack-signature"]) return "slack";
    if (headers["webhook-signature"] || headers["svix-signature"]) return "standard";
    return null;
  }

  async function verify(scheme, req, secret, opts = {}) {
    if (!secret) return { ok: false, message: "Enter the signing secret first." };
    const body = bodyBytes(req);
    const secretBytes = enc.encode(secret);

    if (scheme === "github") {
      const got = h(req, "x-hub-signature-256");
      if (!got) return { ok: false, message: "No X-Hub-Signature-256 header on this request." };
      const expected = "sha256=" + toHex(await hmac(secretBytes, body));
      return result(safeEqual(got.trim(), expected), got, expected, "HMAC-SHA256 of the raw body, hex, prefixed with sha256=");
    }

    if (scheme === "stripe") {
      const got = h(req, "stripe-signature");
      if (!got) return { ok: false, message: "No Stripe-Signature header on this request." };
      const parts = Object.fromEntries(got.split(",").map((kv) => kv.trim().split("=")).filter((p) => p.length === 2).map(([k, v]) => [k, v]));
      const sigs = got.split(",").map((kv) => kv.trim()).filter((kv) => kv.startsWith("v1=")).map((kv) => kv.slice(3));
      if (!parts.t || sigs.length === 0) return { ok: false, message: "The header is missing t= or v1= values." };
      const expected = toHex(await hmac(secretBytes, concat(parts.t, ".", body)));
      const ok = sigs.some((s) => safeEqual(s, expected));
      const age = Math.round(Date.now() / 1000 - Number(parts.t));
      return result(ok, sigs.join(", "), expected, `HMAC-SHA256 of "timestamp.body", hex. Signed ${formatAge(age)}.`);
    }

    if (scheme === "shopify") {
      const got = h(req, "x-shopify-hmac-sha256");
      if (!got) return { ok: false, message: "No X-Shopify-Hmac-Sha256 header on this request." };
      const expected = toBase64(await hmac(secretBytes, body));
      return result(safeEqual(got.trim(), expected), got, expected, "HMAC-SHA256 of the raw body, base64.");
    }

    if (scheme === "slack") {
      const got = h(req, "x-slack-signature");
      const ts = h(req, "x-slack-request-timestamp");
      if (!got || !ts) return { ok: false, message: "Needs both X-Slack-Signature and X-Slack-Request-Timestamp headers." };
      const expected = "v0=" + toHex(await hmac(secretBytes, concat("v0:", ts, ":", body)));
      return result(safeEqual(got.trim(), expected), got, expected, 'HMAC-SHA256 of "v0:timestamp:body", hex, prefixed with v0=');
    }

    if (scheme === "standard") {
      const id = h(req, "webhook-id") || h(req, "svix-id");
      const ts = h(req, "webhook-timestamp") || h(req, "svix-timestamp");
      const got = h(req, "webhook-signature") || h(req, "svix-signature");
      if (!id || !ts || !got) return { ok: false, message: "Needs webhook-id, webhook-timestamp and webhook-signature headers." };
      let key;
      try {
        key = secret.startsWith("whsec_") ? fromBase64(secret.slice(6)) : fromBase64(secret);
      } catch {
        return { ok: false, message: "The secret should be base64, usually starting with whsec_." };
      }
      const expected = toBase64(await hmac(key, concat(id, ".", ts, ".", body)));
      const sigs = got.split(" ").map((s) => s.split(",")[1]).filter(Boolean);
      return result(sigs.some((s) => safeEqual(s, expected)), got, "v1," + expected, 'HMAC-SHA256 of "id.timestamp.body" with the base64-decoded secret.');
    }

    if (scheme === "generic") {
      const name = (opts.header || "").trim().toLowerCase();
      if (!name) return { ok: false, message: "Enter the header that carries the signature." };
      let got = h(req, name);
      if (!got) return { ok: false, message: `No ${name} header on this request.` };
      got = got.trim().replace(/^sha256=/i, "");
      const mac = await hmac(secretBytes, body);
      const expected = opts.encoding === "base64" ? toBase64(mac) : toHex(mac);
      const ok = opts.encoding === "base64" ? safeEqual(got, expected) : safeEqual(got.toLowerCase(), expected);
      return result(ok, got, expected, `HMAC-SHA256 of the raw body, ${opts.encoding === "base64" ? "base64" : "hex"}.`);
    }
    return { ok: false, message: "Unknown format." };
  }

  function formatAge(sec) {
    if (!Number.isFinite(sec)) return "at an unknown time";
    if (Math.abs(sec) < 90) return `${sec} seconds ago`;
    if (Math.abs(sec) < 5400) return `${Math.round(sec / 60)} minutes ago`;
    return `${Math.round(sec / 3600)} hours ago`;
  }

  function result(ok, received, expected, how) {
    return {
      ok,
      message: ok ? "Signature is valid. This payload was signed with that secret." : "Signature does not match. Check the secret, or whether the body was changed on the way.",
      received,
      expected,
      how,
    };
  }

  // Used by the "Send test" button to produce correctly signed sample webhooks.
  async function sign(scheme, secret, body) {
    const b = enc.encode(body);
    if (scheme === "github") return { "X-Hub-Signature-256": "sha256=" + toHex(await hmac(enc.encode(secret), b)) };
    if (scheme === "stripe") {
      const t = Math.floor(Date.now() / 1000);
      return { "Stripe-Signature": `t=${t},v1=${toHex(await hmac(enc.encode(secret), concat(String(t), ".", b)))}` };
    }
    return {};
  }

  global.WebhookSignatures = { verify, detectScheme, sign, _test: { toHex, toBase64, fromBase64, hmac } };
})(typeof window !== "undefined" ? window : globalThis);
