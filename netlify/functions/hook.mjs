// Receives any HTTP request sent to /h/<endpoint>[/anything] and stores it.
import {
  MAX_BODY_BYTES,
  getConfig,
  isValidBin,
  newRequestKey,
  pruneRequests,
  requestIdFromKey,
  requestsStore,
} from "../lib/store.mjs";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
  "access-control-allow-headers": "*",
  "access-control-max-age": "86400",
};

export function decodeBody(bytes) {
  if (bytes.byteLength === 0) return { body: "", encoding: "utf8" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { body: text, encoding: "utf8" };
  } catch {
    return { body: Buffer.from(bytes).toString("base64"), encoding: "base64" };
  }
}

export default async (req, context) => {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean); // ["h", bin, ...rest]
  const bin = parts[1];

  if (!isValidBin(bin)) {
    return new Response("Unknown endpoint", { status: 404, headers: CORS });
  }

  // Answer CORS preflights so browser-based senders work too, but still log them.
  const isPreflight =
    req.method === "OPTIONS" && req.headers.has("access-control-request-method");

  const raw = new Uint8Array(await req.arrayBuffer());
  const truncated = raw.byteLength > MAX_BODY_BYTES;
  const { body, encoding } = decodeBody(truncated ? raw.slice(0, MAX_BODY_BYTES) : raw);

  const headers = {};
  for (const [name, value] of req.headers) headers[name] = value;

  const query = {};
  for (const [name, value] of url.searchParams) {
    query[name] = name in query ? [].concat(query[name], value) : value;
  }

  const key = newRequestKey(bin);
  const record = {
    id: requestIdFromKey(key),
    receivedAt: new Date().toISOString(),
    method: req.method,
    path: "/" + parts.slice(2).join("/"),
    query,
    headers,
    body,
    encoding,
    size: raw.byteLength,
    truncated,
    ip: context?.ip || headers["x-nf-client-connection-ip"] || null,
  };

  await requestsStore().setJSON(key, record);
  // Keep storage bounded: drop anything beyond the newest MAX_REQUESTS.
  context?.waitUntil ? context.waitUntil(pruneRequests(bin)) : await pruneRequests(bin);

  if (isPreflight) return new Response(null, { status: 204, headers: CORS });

  const cfg = await getConfig(bin);
  const noBody = req.method === "HEAD" || [204, 205, 304].includes(cfg.status);
  return new Response(noBody ? null : cfg.body, {
    status: cfg.status,
    headers: {
      ...CORS,
      "content-type": cfg.contentType,
      "x-webhook-lab-request-id": record.id,
      "cache-control": "no-store",
    },
  });
};

export const config = {
  path: ["/h/:bin", "/h/:bin/*"],
};
