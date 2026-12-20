import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateAddress, replayableHeaders, assertPublicTarget } from "../netlify/lib/replay.mjs";

test("private and local addresses are blocked", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.9", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test("public addresses are allowed", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700::1111"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test("rejects non-http targets and literal private IPs", async () => {
  await assert.rejects(assertPublicTarget("ftp://example.com"), /http and https/);
  await assert.rejects(assertPublicTarget("http://127.0.0.1:8080/x"), /private or local/);
  await assert.rejects(assertPublicTarget("http://[::1]/x"), /private or local/);
  await assert.rejects(assertPublicTarget("https://user:pw@example.com"), /credentials/);
  await assert.rejects(assertPublicTarget("not a url"), /full URL/);
});

test("hop and hosting headers are stripped before replay", () => {
  const out = replayableHeaders({
    Host: "a", "Content-Length": "3", "X-Forwarded-For": "1.2.3.4", "x-nf-request-id": "z",
    "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=abc",
  });
  assert.deepEqual(out, { "content-type": "application/json", "x-hub-signature-256": "sha256=abc" });
});
