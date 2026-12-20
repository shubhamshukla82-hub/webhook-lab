// Webhook Lab front end. Plain JavaScript, no build step.
(() => {
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const POLL_MS = 2000;
  const DEMO_SECRET = "demo_secret";
  const PLATFORM_HEADER = /^(x-nf-|x-forwarded-|x-bb-|x-datadog-|x-country$|x-language$|client-ip$|via$|x-real-ip$|cdn-loop$|traceparent$|tracestate$|x-amzn-|accept-encoding$|connection$|forwarded$)/i;

  const state = {
    bin: null,
    requests: [],
    selectedId: null,
    filter: "",
    bodyView: "pretty",
    showPlatform: false,
    tab: "body",
    pollTimer: null,
    polling: false,
    lastError: null,
  };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function toast(msg, kind = "") {
    const t = $("#toast");
    t.textContent = msg;
    t.className = `toast show ${kind}`;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = "toast"), 2400);
  }

  async function copy(text, label = "Copied") {
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast(label);
    }
  }

  function newBinId() {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
  }

  const endpointUrl = (bin = state.bin) => `${location.origin}/h/${bin}`;

  function timeAgo(iso) {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 5) return "just now";
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }

  function highlightJson(text) {
    return esc(text).replace(
      /(&quot;(?:\\.|(?!&quot;).)*&quot;)(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      (m, str, colon, bool) => {
        if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
        if (bool) return `<span class="j-bool">${m}</span>`;
        if (m === "null") return `<span class="j-null">${m}</span>`;
        return `<span class="j-num">${m}</span>`;
      }
    );
  }

  function shellQuote(s) {
    return `'${String(s).replace(/'/g, `'\\''`)}'`;
  }

  function toCurl(r) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(r.query || {})) [].concat(v).forEach((x) => qs.append(k, x));
    const url = endpointUrl() + (r.path === "/" ? "" : r.path) + (qs.toString() ? `?${qs}` : "");
    const lines = [`curl -X ${r.method} ${shellQuote(url)}`];
    for (const [k, v] of Object.entries(r.headers || {})) {
      if (PLATFORM_HEADER.test(k) || /^(host|content-length|user-agent)$/i.test(k)) continue;
      lines.push(`  -H ${shellQuote(`${k}: ${v}`)}`);
    }
    if (r.body && r.encoding !== "base64") lines.push(`  --data-raw ${shellQuote(r.body)}`);
    else if (r.body) lines.push(`  --data-binary @body.bin  # body was binary (${fmtBytes(r.size)})`);
    return lines.join(" \\\n");
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { "content-type": "application/json", ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---------- recent endpoints ----------
  function getRecent() {
    try { return JSON.parse(localStorage.getItem("wl-recent") || "[]"); } catch { return []; }
  }
  function remember(bin) {
    const list = getRecent().filter((x) => x.bin !== bin);
    list.unshift({ bin, at: new Date().toISOString() });
    try { localStorage.setItem("wl-recent", JSON.stringify(list.slice(0, 5))); } catch {}
  }

  // ---------- routing ----------
  function route() {
    const m = location.pathname.match(/^\/b\/([a-z0-9]{8,32})\/?$/);
    if (m) openInspector(m[1]);
    else openLanding();
  }

  function openLanding() {
    stopPolling();
    state.bin = null;
    $("#landing").hidden = false;
    $("#inspector").hidden = true;
    $("#endpointBar").hidden = true;
    $("#settingsBtn").hidden = true;
    $("#newEndpointTop").hidden = true;
    document.body.classList.remove("in-app");
    const recent = getRecent();
    $("#recentEndpoints").hidden = recent.length === 0;
    $("#recentList").innerHTML = recent
      .map((r) => `<a class="recent-item" href="/b/${esc(r.bin)}"><code>/h/${esc(r.bin.slice(0, 6))}…</code><span>${timeAgo(r.at)}</span></a>`)
      .join("");
    $("#terminalPre").innerHTML = `<span class="t-dim">$</span> curl -X POST ${esc(location.origin)}/h/<span class="t-acc">k3x9…</span> \\
    -H <span class="t-str">"Content-Type: application/json"</span> \\
    -d <span class="t-str">'{"event":"order.paid","amount":4999}'</span>
<span class="t-ok">{"ok":true}</span>`;
  }

  function openInspector(bin) {
    const changed = state.bin !== bin;
    state.bin = bin;
    if (changed) {
      state.requests = [];
      state.selectedId = null;
    }
    remember(bin);
    document.body.classList.add("in-app");
    $("#landing").hidden = true;
    $("#inspector").hidden = false;
    $("#endpointBar").hidden = false;
    $("#settingsBtn").hidden = false;
    $("#newEndpointTop").hidden = false;
    $("#endpointUrl").textContent = endpointUrl();
    $("#curlSnippet").textContent = `curl -X POST ${endpointUrl()} \\\n  -H "Content-Type: application/json" \\\n  -d '{"hello":"world"}'`;
    renderList();
    renderDetail();
    startPolling();
  }

  function go(path) {
    history.pushState({}, "", path);
    route();
  }

  // ---------- polling ----------
  async function poll() {
    if (!state.bin || state.polling) return;
    state.polling = true;
    const bin = state.bin;
    try {
      const newest = state.requests[0]?.id;
      const data = await api(`/api/bins/${bin}/requests${newest ? `?after=${newest}` : ""}`);
      if (bin !== state.bin) return;
      if (data.requests.length) {
        const known = new Set(state.requests.map((r) => r.id));
        const fresh = data.requests.filter((r) => !known.has(r.id));
        state.requests = [...fresh, ...state.requests].sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, 100);
        if (newest && fresh.length) {
          fresh.forEach((r) => (r._new = true));
          if (fresh.length === 1) toast(`New ${fresh[0].method} request`);
          else toast(`${fresh.length} new requests`);
        }
        renderList();
        if (!state.selectedId && window.innerWidth > 860) select(state.requests[0].id);
      }
      state.lastError = null;
      $("#pollState").textContent = "Listening · updates every 2s";
      $("#liveDot").classList.remove("off");
    } catch (err) {
      state.lastError = err.message;
      $("#pollState").textContent = "Reconnecting…";
      $("#liveDot").classList.add("off");
    } finally {
      state.polling = false;
    }
  }

  function startPolling() {
    stopPolling();
    poll();
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") poll();
      renderTimes();
    }, POLL_MS);
  }
  function stopPolling() {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  // ---------- list ----------
  function matches(r) {
    if (!state.filter) return true;
    const q = state.filter.toLowerCase();
    return (
      r.method.toLowerCase().includes(q) ||
      r.path.toLowerCase().includes(q) ||
      (r.encoding !== "base64" && (r.body || "").toLowerCase().includes(q))
    );
  }

  function eventHint(r) {
    try {
      if (r.encoding === "base64" || !r.body) return "";
      const j = JSON.parse(r.body);
      const v = j.type || j.event || j.event_type || j.action || j.topic;
      return typeof v === "string" ? v : "";
    } catch { return ""; }
  }

  function renderList() {
    const list = $("#reqList");
    const items = state.requests.filter(matches);
    $("#reqCount").textContent = state.requests.length;
    $("#emptyList").hidden = state.requests.length > 0;
    list.innerHTML = items
      .map((r) => {
        const hint = eventHint(r) || r.headers["x-github-event"] || "";
        return `<li>
          <button class="req ${r.id === state.selectedId ? "active" : ""} ${r._new ? "is-new" : ""}" data-id="${esc(r.id)}">
            <span class="method m-${esc(r.method.toLowerCase())}">${esc(r.method)}</span>
            <span class="req-main">
              <span class="req-path">${esc(r.path)}${Object.keys(r.query || {}).length ? '<span class="q">?…</span>' : ""}</span>
              <span class="req-sub">${hint ? `<b>${esc(hint)}</b> · ` : ""}${fmtBytes(r.size)}</span>
            </span>
            <time data-iso="${esc(r.receivedAt)}">${timeAgo(r.receivedAt)}</time>
          </button>
        </li>`;
      })
      .join("");
    if (state.requests.length && items.length === 0) {
      list.innerHTML = `<li class="no-match">No requests match “${esc(state.filter)}”.</li>`;
    }
    state.requests.forEach((r) => delete r._new);
  }

  function renderTimes() {
    $$("time[data-iso]").forEach((t) => (t.textContent = timeAgo(t.dataset.iso)));
  }

  function select(id) {
    state.selectedId = id;
    $$(".req").forEach((b) => b.classList.toggle("active", b.dataset.id === id));
    document.body.classList.add("show-detail");
    renderDetail(true);
  }

  // ---------- detail ----------
  const current = () => state.requests.find((r) => r.id === state.selectedId);

  function renderDetail(fresh = false) {
    const r = current();
    $("#detailEmpty").hidden = !!r;
    $("#detailBody").hidden = !r;
    if (!r) {
      document.body.classList.remove("show-detail");
      return;
    }
    $("#dMethod").textContent = r.method;
    $("#dMethod").className = `method m-${r.method.toLowerCase()}`;
    $("#dPath").textContent = r.path + (Object.keys(r.query).length ? "?" + new URLSearchParams(Object.entries(r.query).flatMap(([k, v]) => [].concat(v).map((x) => [k, x]))).toString() : "");
    const ct = r.headers["content-type"] || "no content type";
    $("#dMeta").innerHTML = [
      `<span>${esc(new Date(r.receivedAt).toLocaleString())}</span>`,
      `<span>${esc(ct)}</span>`,
      `<span>${fmtBytes(r.size)}${r.truncated ? " (stored first 512 KB)" : ""}</span>`,
      r.ip ? `<span>from ${esc(r.ip)}</span>` : "",
      `<span class="mono">id ${esc(r.id)}</span>`,
    ].join("");

    renderBody(r);
    renderHeaders(r);
    renderQuery(r);

    if (fresh) {
      const scheme = window.WebhookSignatures.detectScheme(r.headers);
      if (scheme) $("#vScheme").value = scheme;
      toggleGeneric();
      $("#verifyOut").innerHTML = "";
      $("#rMethod").value = ["POST", "PUT", "PATCH", "DELETE", "GET"].includes(r.method) ? r.method : "POST";
      const hdrs = {};
      for (const [k, v] of Object.entries(r.headers)) if (!PLATFORM_HEADER.test(k) && !/^(host|content-length)$/i.test(k)) hdrs[k] = v;
      $("#rHeaders").value = JSON.stringify(hdrs, null, 2);
      $("#rBody").value = r.encoding === "base64" ? "" : r.body;
      $("#rBody").disabled = r.encoding === "base64";
      $("#rBody").placeholder = r.encoding === "base64" ? "Binary body: it will be replayed as received." : "";
      $("#replayOut").innerHTML = "";
      $("#rTarget").value = localStorage.getItem("wl-replay-target") || "";
    }
  }

  function renderBody(r) {
    const out = $("#bodyOut");
    if (!r.body) {
      out.innerHTML = `<div class="muted-box">This request had no body.</div>`;
      return;
    }
    if (r.encoding === "base64") {
      out.innerHTML = `<div class="muted-box">Binary body (${fmtBytes(r.size)}), shown as base64.</div><pre class="code">${esc(r.body)}</pre>`;
      return;
    }
    const ct = (r.headers["content-type"] || "").toLowerCase();
    if (state.bodyView === "pretty") {
      try {
        const parsed = JSON.parse(r.body);
        out.innerHTML = `<pre class="code">${highlightJson(JSON.stringify(parsed, null, 2))}</pre>`;
        return;
      } catch {}
      if (ct.includes("application/x-www-form-urlencoded")) {
        const rows = [...new URLSearchParams(r.body)];
        out.innerHTML = `<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;
        return;
      }
    }
    out.innerHTML = `<pre class="code">${esc(r.body)}</pre>`;
  }

  function renderHeaders(r) {
    const all = Object.entries(r.headers).sort(([a], [b]) => a.localeCompare(b));
    const shown = state.showPlatform ? all : all.filter(([k]) => !PLATFORM_HEADER.test(k));
    $("#hCount").textContent = shown.length;
    $("#headersTable").innerHTML = shown.length
      ? shown.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")
      : `<tr><td class="muted">No headers.</td></tr>`;
  }

  function renderQuery(r) {
    const rows = Object.entries(r.query).flatMap(([k, v]) => [].concat(v).map((x) => [k, x]));
    $("#qCount").textContent = rows.length || "";
    $("#queryTable").innerHTML = rows.length
      ? rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")
      : `<tr><td class="muted">No query parameters.</td></tr>`;
  }

  function setTab(tab) {
    state.tab = tab;
    $$(".tabs [role=tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    $$(".tab-panel").forEach((p) => (p.hidden = p.dataset.panel !== tab));
  }

  function toggleGeneric() {
    const generic = $("#vScheme").value === "generic";
    $$(".generic-only").forEach((el) => (el.hidden = !generic));
  }

  // ---------- actions ----------
  async function sendTest(kind) {
    const url = endpointUrl();
    const id = Math.random().toString(36).slice(2, 10);
    let body, headers, path = "";
    if (kind === "payment") {
      body = JSON.stringify({
        id: `evt_${id}`,
        type: "payment_intent.succeeded",
        created: Math.floor(Date.now() / 1000),
        data: { object: { id: `pi_${id}`, amount: 4999, currency: "usd", status: "succeeded", customer: "cus_demo_123", metadata: { order_id: "ORD-1042" } } },
        livemode: false,
      });
      headers = { "Content-Type": "application/json", ...(await window.WebhookSignatures.sign("stripe", DEMO_SECRET, body)) };
      path = "/payments";
    } else if (kind === "push") {
      body = JSON.stringify({
        ref: "refs/heads/main",
        before: "6113728f27ae82c7b1a177c8d03f9e96e0adf246",
        after: "59b20b8d5c6ff8d09518454d4dd8b7b30f095ab5",
        repository: { full_name: "acme/payments-api", private: false },
        pusher: { name: "octo-dev" },
        commits: [{ id: "59b20b8", message: "Retry failed webhook deliveries with backoff", added: [], modified: ["src/webhooks/retry.ts"] }],
      });
      headers = { "Content-Type": "application/json", "X-GitHub-Event": "push", "X-GitHub-Delivery": crypto.randomUUID(), ...(await window.WebhookSignatures.sign("github", DEMO_SECRET, body)) };
      path = "/github";
    } else {
      body = new URLSearchParams({ name: "Ada Lovelace", email: "ada@example.com", plan: "team", seats: "12" }).toString();
      headers = { "Content-Type": "application/x-www-form-urlencoded" };
      path = "/forms/signup";
    }
    try {
      await fetch(url + path + (kind === "form" ? "?source=landing&utm_campaign=demo" : ""), { method: "POST", headers, body });
      toast("Test webhook sent");
      setTimeout(poll, 300);
    } catch {
      toast("Couldn't send the test request", "error");
    }
  }

  async function runVerify() {
    const r = current();
    if (!r) return;
    const btn = $("#verifyBtn");
    btn.disabled = true;
    try {
      const res = await window.WebhookSignatures.verify($("#vScheme").value, r, $("#vSecret").value, {
        header: $("#vHeader").value,
        encoding: $("#vEncoding").value,
      });
      $("#verifyOut").innerHTML = `<div class="result ${res.ok ? "ok" : "bad"}">
        <div class="result-title">${res.ok ? "✓" : "✕"} ${esc(res.message)}</div>
        ${res.how ? `<div class="result-row"><span>How it's computed</span><code>${esc(res.how)}</code></div>` : ""}
        ${res.received ? `<div class="result-row"><span>Received</span><code>${esc(res.received)}</code></div>` : ""}
        ${res.expected ? `<div class="result-row"><span>Expected</span><code>${esc(res.expected)}</code></div>` : ""}
      </div>`;
    } catch (err) {
      $("#verifyOut").innerHTML = `<div class="result bad"><div class="result-title">✕ ${esc(err.message)}</div></div>`;
    } finally {
      btn.disabled = false;
    }
  }

  async function runReplay() {
    const r = current();
    if (!r) return;
    const target = $("#rTarget").value.trim();
    if (!target) return toast("Enter a target URL first", "error");
    let headers;
    try {
      headers = JSON.parse($("#rHeaders").value || "{}");
      if (typeof headers !== "object" || Array.isArray(headers)) throw new Error();
    } catch {
      return toast("Headers must be a JSON object", "error");
    }
    localStorage.setItem("wl-replay-target", target);
    const payload = { bin: state.bin, requestId: r.id, target, method: $("#rMethod").value, headers };
    if (r.encoding !== "base64" && $("#rBody").value !== r.body) payload.body = $("#rBody").value;
    const btn = $("#replayBtn");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const res = await api("/api/replay", { method: "POST", body: JSON.stringify(payload) });
      let pretty = res.body;
      let isJson = false;
      try { pretty = JSON.stringify(JSON.parse(res.body), null, 2); isJson = true; } catch {}
      const cls = res.status < 300 ? "ok" : res.status < 400 ? "warn" : "bad";
      $("#replayOut").innerHTML = `<div class="result ${cls}">
        <div class="result-title"><span class="status s-${cls}">${res.status} ${esc(res.statusText || "")}</span> in ${res.durationMs} ms</div>
        <details><summary>Response headers (${Object.keys(res.headers).length})</summary>
          <table class="kv">${Object.entries(res.headers).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>
        </details>
        <pre class="code">${pretty ? (isJson ? highlightJson(pretty) : esc(pretty)) : '<span class="muted">Empty response body</span>'}</pre>
        ${res.truncated ? '<p class="hint small">Response cut at 64 KB.</p>' : ""}
      </div>`;
    } catch (err) {
      $("#replayOut").innerHTML = `<div class="result bad"><div class="result-title">✕ ${esc(err.message)}</div></div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Replay request";
    }
  }

  async function openSettings() {
    try {
      const cfg = await api(`/api/bins/${state.bin}/config`);
      $("#cStatus").value = cfg.status;
      $("#cType").value = cfg.contentType;
      $("#cBody").value = cfg.body;
      $("#settingsDialog").showModal();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function saveSettings(e) {
    e.preventDefault();
    try {
      await api(`/api/bins/${state.bin}/config`, {
        method: "PUT",
        body: JSON.stringify({ status: $("#cStatus").value, contentType: $("#cType").value, body: $("#cBody").value }),
      });
      $("#settingsDialog").close();
      toast(`Your URL now answers with ${$("#cStatus").value}`);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ---------- wire up ----------
  function bind() {
    $("#createEndpoint").addEventListener("click", () => go(`/b/${newBinId()}`));
    $("#newEndpointTop").addEventListener("click", () => go(`/b/${newBinId()}`));
    $("#copyEndpoint").addEventListener("click", () => copy(endpointUrl(), "URL copied"));
    $("#endpointUrl").addEventListener("click", () => copy(endpointUrl(), "URL copied"));
    $("#copySnippet").addEventListener("click", () => copy($("#curlSnippet").textContent, "Command copied"));

    $("#themeToggle").addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("wl-theme", next); } catch {}
    });

    $("#reqList").addEventListener("click", (e) => {
      const b = e.target.closest(".req");
      if (b) select(b.dataset.id);
    });
    $("#search").addEventListener("input", (e) => {
      state.filter = e.target.value.trim();
      renderList();
    });
    $("#backBtn").addEventListener("click", () => document.body.classList.remove("show-detail"));

    $$(".tabs [role=tab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
    $$("#bodyView button").forEach((b) =>
      b.addEventListener("click", () => {
        state.bodyView = b.dataset.view;
        $$("#bodyView button").forEach((x) => x.classList.toggle("active", x === b));
        const r = current();
        if (r) renderBody(r);
      })
    );
    $("#showPlatform").addEventListener("change", (e) => {
      state.showPlatform = e.target.checked;
      const r = current();
      if (r) renderHeaders(r);
    });
    $("#copyBody").addEventListener("click", () => {
      const r = current();
      if (r) copy(r.body || "", "Body copied");
    });
    $("#copyCurl").addEventListener("click", () => {
      const r = current();
      if (r) copy(toCurl(r), "cURL copied");
    });
    $("#deleteReq").addEventListener("click", async () => {
      const r = current();
      if (!r) return;
      try {
        await api(`/api/bins/${state.bin}/requests/${r.id}`, { method: "DELETE" });
        state.requests = state.requests.filter((x) => x.id !== r.id);
        state.selectedId = null;
        renderList();
        renderDetail();
        toast("Request deleted");
      } catch (err) {
        toast(err.message, "error");
      }
    });
    $("#clearAll").addEventListener("click", async () => {
      if (!state.requests.length) return;
      const btn = $("#clearAll");
      if (btn.dataset.armed !== "1") {
        btn.dataset.armed = "1";
        btn.textContent = "Tap to confirm";
        setTimeout(() => { btn.dataset.armed = ""; btn.textContent = "Clear"; }, 3000);
        return;
      }
      btn.dataset.armed = "";
      btn.textContent = "Clear";
      try {
        await api(`/api/bins/${state.bin}/requests`, { method: "DELETE" });
        state.requests = [];
        state.selectedId = null;
        renderList();
        renderDetail();
        toast("All requests cleared");
      } catch (err) {
        toast(err.message, "error");
      }
    });

    const menu = $("#sendTestMenu");
    $("#sendTestBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
    });
    menu.addEventListener("click", (e) => {
      const b = e.target.closest("[data-sample]");
      if (!b) return;
      menu.hidden = true;
      sendTest(b.dataset.sample);
    });
    document.addEventListener("click", () => (menu.hidden = true));

    $("#vScheme").addEventListener("change", toggleGeneric);
    $("#verifyBtn").addEventListener("click", runVerify);
    $("#vSecret").addEventListener("keydown", (e) => e.key === "Enter" && runVerify());
    $("#replayBtn").addEventListener("click", runReplay);

    $("#settingsBtn").addEventListener("click", openSettings);
    $("#settingsForm").addEventListener("submit", (e) => {
      if (e.submitter?.value === "save") saveSettings(e);
    });
    $$(".chip[data-status]").forEach((c) =>
      c.addEventListener("click", () => {
        const s = Number(c.dataset.status);
        $("#cStatus").value = s;
        if ($("#cType").value.includes("json")) {
          $("#cBody").value = s < 400 ? '{"ok":true}' : JSON.stringify({ ok: false, error: s >= 500 ? "Server error (simulated)" : "Bad request (simulated)" });
        }
      })
    );

    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && poll());
    window.addEventListener("popstate", route);
  }

  bind();
  route();
})();
