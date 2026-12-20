import { getStore } from "@netlify/blobs";

export const MAX_REQUESTS = 100;
export const MAX_BODY_BYTES = 512 * 1024;
const BIN_RE = /^[a-z0-9]{8,32}$/;
const MAX_TS = 9999999999999;

export function isValidBin(bin) {
  return typeof bin === "string" && BIN_RE.test(bin);
}

export function requestsStore() {
  return getStore({ name: "requests", consistency: "strong" });
}

export function configStore() {
  return getStore({ name: "config", consistency: "strong" });
}

// Keys sort newest first: the timestamp is inverted so a plain string sort works.
export function newRequestKey(bin, now = Date.now()) {
  const inverted = String(MAX_TS - now).padStart(13, "0");
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  return `${bin}/${inverted}-${rand}`;
}

export function requestIdFromKey(key) {
  return key.split("/")[1];
}

export async function listRequestKeys(bin) {
  const store = requestsStore();
  const { blobs } = await store.list({ prefix: `${bin}/` });
  return blobs.map((b) => b.key).sort();
}

export async function pruneRequests(bin) {
  const keys = await listRequestKeys(bin);
  const extra = keys.slice(MAX_REQUESTS);
  if (extra.length === 0) return 0;
  const store = requestsStore();
  await Promise.all(extra.map((k) => store.delete(k)));
  return extra.length;
}

export const DEFAULT_CONFIG = Object.freeze({
  status: 200,
  contentType: "application/json",
  body: '{"ok":true}',
});

export async function getConfig(bin) {
  const saved = await configStore().get(bin, { type: "json" });
  return { ...DEFAULT_CONFIG, ...(saved || {}) };
}

export function sanitizeConfig(input) {
  const status = Number.parseInt(input?.status, 10);
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    throw new Error("Status must be a number from 200 to 599.");
  }
  const contentType = String(input?.contentType ?? DEFAULT_CONFIG.contentType).slice(0, 100);
  const body = String(input?.body ?? "");
  if (body.length > 8192) throw new Error("Response body must be 8 KB or less.");
  return { status, contentType, body };
}

export function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(init.headers || {}),
    },
  });
}
