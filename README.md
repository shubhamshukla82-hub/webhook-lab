# Webhook Lab

**Live demo:** https://luminous-lolly-420455.netlify.app

Catch, inspect, verify and replay webhooks. Get a unique URL in one click, point any webhook provider at it, and watch each request arrive live with its method, path, headers, query string and body.

## What it does

- **Unique endpoint URLs.** `https://<your-site>/h/<id>` accepts any method and any sub-path, so `/h/<id>/stripe` and `/h/<id>/github` can share one inspector.
- **Live request feed.** The inspector polls every two seconds and shows the newest requests first, with event type hints pulled from common payload fields.
- **Readable payloads.** JSON is pretty-printed with syntax colors, URL-encoded forms become a key/value table, and binary bodies are stored as base64 so nothing is mangled.
- **Signature verification in the browser.** Check HMAC-SHA256 signatures in the formats used by GitHub (`X-Hub-Signature-256`), Stripe (`Stripe-Signature`), Shopify (`X-Shopify-Hmac-Sha256`), Slack (`X-Slack-Signature`), Standard Webhooks / Svix (`webhook-signature`), or any custom header in hex or base64. The secret never leaves the page.
- **Replay.** Re-send a captured request from the server to any public URL, optionally editing its method, headers or body first, and see the status, headers, body and timing of the response.
- **Custom responses.** Choose the status code, content type and body your endpoint answers with, to test how a provider handles errors and retries.
- **Copy as cURL** for any captured request, plus one-click signed sample webhooks to try everything without an external sender.

## How it's built

A static front end (plain HTML, CSS and JavaScript, no build step) and two Netlify Functions backed by Netlify Blobs.

```
public/                 front end: index.html, app.js, signatures.js, styles.css
netlify/functions/
  hook.mjs              receives requests on /h/:id and /h/:id/*
  api.mjs               JSON API for the inspector on /api/*
netlify/lib/
  store.mjs             Netlify Blobs helpers, retention and config
  replay.mjs            server-side replay with SSRF guards
dev/server.mjs          local dev server with an on-disk Blobs store
tests/                  node:test unit tests
```

### API

| Method | Path | Purpose |
| --- | --- | --- |
| any | `/h/:id[/*]` | Capture a request. Answers with the endpoint's configured response. |
| GET | `/api/bins/:id/requests?after=<requestId>` | List captured requests, newest first, optionally only those newer than a given id. |
| DELETE | `/api/bins/:id/requests` | Clear an endpoint. |
| DELETE | `/api/bins/:id/requests/:requestId` | Delete one request. |
| GET / PUT | `/api/bins/:id/config` | Read or set the custom response (`status`, `contentType`, `body`). |
| POST | `/api/replay` | `{ bin, requestId, target, method?, headers?, body? }` replays a request to `target`. |

### Design choices

- **Ordering without an index.** Each request is stored under `<endpoint>/<inverted timestamp>-<random>`, so a plain string sort of the keys returns newest first and "newer than X" is a string comparison.
- **Bounded storage.** Each endpoint keeps its newest 100 requests; older ones are pruned after every write. Bodies are stored up to 512 KB.
- **Safe replay.** Only `http` and `https` targets are allowed. Hostnames are resolved and rejected if any address is private, loopback, link-local or otherwise internal. Redirects are not followed, requests time out after 10 seconds, responses are capped at 64 KB, and hosting and hop-by-hop headers are stripped before sending.
- **Privacy by obscurity, stated plainly.** Endpoint ids are 16 random characters. Anyone with the URL can read its requests, so don't send real secrets or personal data.

## Run it locally

```bash
npm install
npm run dev:local     # http://localhost:8888, stores data in .blobs-local/
npm test              # signature and replay guard tests
```

`npm run dev` uses `netlify dev` instead, if you have the Netlify CLI installed.

## Deploy

```bash
npx netlify-cli deploy --prod
```

Netlify bundles the functions in `netlify/functions` and serves `public/`. Blobs need no setup.

### Vercel

**Live:** https://webhook-lab-delta.vercel.app

This branch also runs on Vercel, with Upstash Redis in place of Netlify Blobs. The front end is the same.

```
vercel.json             rewrites and headers
api/hook.mjs            entry point for /h/*
api/inspector.mjs       entry point for /api/*
lib/                    the Netlify function code, plus:
  redis.mjs             storage over the Upstash REST API
  vercel.mjs            restores the original request and removes Vercel's own headers
```

1. Create a Vercel project from this branch.
2. In **Storage**, add **Upstash for Redis** and connect it to the project. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Deploy to production. Preview URLs sit behind a Vercel login by default, so outside services can't reach them.

Check a deployed site with `node dev/live-check.mjs https://<your-site>`.

## License

MIT
