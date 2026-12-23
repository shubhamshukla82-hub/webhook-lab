// Turns a rewritten Vercel request back into the one the sender made.
// Headers and cookies added by Vercel are removed: some hold tokens, and captured requests are public.
// The last two come from the "headers" rules in vercel.json, not from the sender.
const PLATFORM = /^(x-vercel-|(x-matched-path|x-invocation-id|forwarded|x-content-type-options|referrer-policy)$)/i;

export async function toOriginal(req, base) {
  const url = new URL(req.url);
  const path = url.searchParams.get("__path");
  if (!url.pathname.startsWith(`${base}/`) || path !== null) {
    if (path !== null) url.pathname = `${base}/${path}`;
    url.searchParams.delete("__path");
    url.searchParams.delete("wlpath"); // Vercel also adds the rewrite's own parameter
  }
  const headers = new Headers();
  for (const [name, value] of req.headers) {
    if (PLATFORM.test(name)) continue;
    if (name === "cookie") {
      const kept = value.split(/;\s*/).filter((c) => !/^_vercel/i.test(c)).join("; ");
      if (kept) headers.set(name, kept);
    } else headers.set(name, value);
  }
  const hasBody = !["GET", "HEAD"].includes(req.method);
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;
  return {
    request: new Request(url, { method: req.method, headers, body: hasBody ? await req.arrayBuffer() : undefined }),
    context: { ip },
  };
}
