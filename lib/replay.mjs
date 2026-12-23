// Server-side replay of a captured request to a target URL, with SSRF guards.
import { lookup } from "node:dns/promises";
import net from "node:net";

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

// Headers that describe the original hop, not the webhook itself.
const DROP_HEADERS = new Set([
  "host", "content-length", "connection", "keep-alive", "transfer-encoding",
  "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection",
  "accept-encoding", "via", "forwarded", "x-real-ip", "client-ip", "cdn-loop",
  "traceparent", "tracestate", "x-country", "x-language", "x-amzn-trace-id",
]);
const DROP_PREFIXES = ["x-nf-", "x-forwarded-", "x-bb-", "x-datadog-", "cf-"];

export function replayableHeaders(headers = {}) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (DROP_HEADERS.has(lower)) continue;
    if (DROP_PREFIXES.some((p) => lower.startsWith(p))) continue;
    out[lower] = String(value);
  }
  return out;
}

function ipv4ToInt(ip) {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const BLOCKED_V4 = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return BLOCKED_V4.some(([base, mask]) => ((n & mask) >>> 0) === base);
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower);
  }
  return true;
}

export async function assertPublicTarget(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Enter a full URL, like https://example.com/webhooks.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https URLs can be replayed to.");
  }
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true, verbatim: true }).catch(() => {
        throw new Error(`Could not resolve ${host}.`);
      });
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error("That address points to a private or local network, so it can't be replayed to.");
  }
  return url;
}

async function readCapped(res) {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      chunks.push(value.slice(0, value.byteLength - (total - MAX_RESPONSE_BYTES)));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
  return { text, truncated };
}

export async function replay({ target, method, headers, body, encoding }) {
  const url = await assertPublicTarget(target);
  const m = String(method || "POST").toUpperCase();
  if (!/^[A-Z]{3,10}$/.test(m)) throw new Error("Invalid HTTP method.");
  const sendBody = m === "GET" || m === "HEAD" ? undefined
    : encoding === "base64" ? Buffer.from(body || "", "base64") : body ?? "";

  const started = Date.now();
  const res = await fetch(url, {
    method: m,
    headers: { ...replayableHeaders(headers), "user-agent": "WebhookLab-Replay/1.0" },
    body: sendBody,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err) => {
    const reason = err?.name === "TimeoutError" ? "timed out after 10 seconds" : err?.cause?.code || err.message;
    throw new Error(`The target did not answer: ${reason}.`);
  });
  const { text, truncated } = await readCapped(res);
  const resHeaders = {};
  for (const [k, v] of res.headers) resHeaders[k] = v;
  return {
    status: res.status,
    statusText: res.statusText,
    headers: resHeaders,
    body: text,
    truncated,
    durationMs: Date.now() - started,
  };
}
