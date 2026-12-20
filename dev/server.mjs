// Local dev server that mimics Netlify: static files, the two functions and a local Blobs store.
// Usage: npm run dev:local   (then open http://localhost:8888)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { BlobsServer } from "@netlify/blobs/server";
import { setEnvironmentContext } from "@netlify/blobs";

const root = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.PORT || 8888);
const BLOBS_PORT = PORT + 1;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

const blobs = new BlobsServer({ directory: join(root, ".blobs-local"), port: BLOBS_PORT, token: "local" });
await blobs.start();
setEnvironmentContext({ siteID: "local-site", token: "local", edgeURL: `http://localhost:${BLOBS_PORT}`, uncachedEdgeURL: `http://localhost:${BLOBS_PORT}` });

const { default: hook } = await import("../netlify/functions/hook.mjs");
const { default: api } = await import("../netlify/functions/api.mjs");

function toRequest(req, body) {
  const url = `http://${req.headers.host}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const hasBody = !["GET", "HEAD"].includes(req.method);
  return new Request(url, { method: req.method, headers, body: hasBody ? body : undefined });
}

async function send(res, response) {
  const headers = {};
  response.headers.forEach((v, k) => (headers[k] = v));
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const path = new URL(req.url, "http://x").pathname;
  try {
    const ctx = { ip: req.socket.remoteAddress, waitUntil: (p) => p.catch(console.error) };
    if (path.startsWith("/h/")) return send(res, await hook(toRequest(req, body), ctx));
    if (path.startsWith("/api/")) return send(res, await api(toRequest(req, body), ctx));
    let file = path.startsWith("/b/") || path === "/" ? "/index.html" : path;
    file = normalize(file).replace(/^(\.\.[/\\])+/, "");
    const data = await readFile(join(root, "public", file));
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch (err) {
    if (err.code !== "ENOENT") console.error(err);
    res.writeHead(err.code === "ENOENT" ? 404 : 500);
    res.end(err.code === "ENOENT" ? "Not found" : "Server error");
  }
}).listen(PORT, () => console.log(`Webhook Lab running at http://localhost:${PORT}`));
