// JSON API used by the inspector UI.
//   GET    /api/bins/:bin/requests?after=<id>   newest first, only newer than <id> if given
//   DELETE /api/bins/:bin/requests              clear the endpoint
//   DELETE /api/bins/:bin/requests/:id          delete one request
//   GET    /api/bins/:bin/config                custom response settings
//   PUT    /api/bins/:bin/config
//   POST   /api/replay                          { bin, requestId, target, method?, headers?, body? }
import {
  configStore,
  getConfig,
  isValidBin,
  json,
  listRequestKeys,
  requestIdFromKey,
  requestsStore,
  sanitizeConfig,
} from "../lib/store.mjs";
import { replay } from "../lib/replay.mjs";

const PAGE = 100;
const ID_RE = /^\d{13}-[a-z0-9]{6}$/;

async function listRequests(bin, after) {
  let keys = await listRequestKeys(bin);
  const total = keys.length;
  if (after) keys = keys.filter((k) => requestIdFromKey(k) < after);
  keys = keys.slice(0, PAGE);
  const store = requestsStore();
  const records = await Promise.all(keys.map((k) => store.get(k, { type: "json" })));
  return { requests: records.filter(Boolean), total };
}

async function readJson(req) {
  try {
    return await req.json();
  } catch {
    throw Object.assign(new Error("Request body must be JSON."), { status: 400 });
  }
}

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  try {
    if (parts[1] === "replay" && req.method === "POST") {
      const input = await readJson(req);
      if (!isValidBin(input.bin) || !ID_RE.test(input.requestId || "")) {
        return json({ error: "Unknown request." }, { status: 404 });
      }
      const original = await requestsStore().get(`${input.bin}/${input.requestId}`, { type: "json" });
      if (!original) return json({ error: "That request no longer exists." }, { status: 404 });
      const result = await replay({
        target: input.target,
        method: input.method || original.method,
        headers: input.headers || original.headers,
        body: input.body ?? original.body,
        encoding: input.body !== undefined ? "utf8" : original.encoding,
      });
      return json(result);
    }

    if (parts[1] !== "bins" || !isValidBin(parts[2])) {
      return json({ error: "Not found." }, { status: 404 });
    }
    const bin = parts[2];
    const resource = parts[3];

    if (resource === "requests" && parts.length === 4) {
      if (req.method === "GET") {
        const after = url.searchParams.get("after");
        return json(await listRequests(bin, after && ID_RE.test(after) ? after : null));
      }
      if (req.method === "DELETE") {
        const keys = await listRequestKeys(bin);
        const store = requestsStore();
        await Promise.all(keys.map((k) => store.delete(k)));
        return json({ deleted: keys.length });
      }
    }

    if (resource === "requests" && parts.length === 5 && req.method === "DELETE") {
      if (!ID_RE.test(parts[4])) return json({ error: "Not found." }, { status: 404 });
      await requestsStore().delete(`${bin}/${parts[4]}`);
      return json({ deleted: 1 });
    }

    if (resource === "config" && parts.length === 4) {
      if (req.method === "GET") return json(await getConfig(bin));
      if (req.method === "PUT") {
        const cfg = sanitizeConfig(await readJson(req));
        await configStore().setJSON(bin, cfg);
        return json(cfg);
      }
    }

    return json({ error: "Not found." }, { status: 404 });
  } catch (err) {
    return json({ error: err.message || "Something went wrong." }, { status: err.status || 400 });
  }
};

export const config = { path: "/api/*" };
