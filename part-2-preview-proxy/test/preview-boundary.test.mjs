import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createTokenVerifier, signPreviewToken } from "../../dist/part-2-preview-proxy/src/token.js";
import { parsePreviewRoute, rewriteLocation } from "../../dist/part-2-preview-proxy/src/routing.js";

test("tokens signed by either active key are accepted during rotation", () => {
  const current = randomBytes(32);
  const previous = randomBytes(32);
  const retired = randomBytes(32);
  const claims = { workspaceId: "one", appId: "store", exp: 100 };
  const verify = createTokenVerifier([current, previous]);
  assert.deepEqual(verify(signPreviewToken(claims, current), 99_999), claims);
  assert.deepEqual(verify(signPreviewToken(claims, previous), 99_999), claims);
  assert.equal(verify(signPreviewToken(claims, retired), 99_999), undefined);
  assert.equal(verify(signPreviewToken(claims, current), 100_000), undefined);
  assert.equal(verify("not-a-token", 99_999), undefined);
});

test("preview routing keeps the app ID, path and query separate", () => {
  const route = parsePreviewRoute("/preview/store/assets/logo%20wide.svg?v=2");
  assert.deepEqual(route, {
    appId: "store", prefix: "/preview/store", upstreamPath: "/assets/logo%20wide.svg?v=2",
  });
  assert.equal(parsePreviewRoute("/preview/store").upstreamPath, "/");
  assert.equal(parsePreviewRoute("/health"), undefined);
});

test("same-app redirects keep the preview prefix", () => {
  const route = parsePreviewRoute("/preview/store/catalog/list");
  const origin = new URL("http://127.0.0.1:3001");
  assert.equal(rewriteLocation("/checkout?cart=1#pay", origin, route), "/preview/store/checkout?cart=1#pay");
  assert.equal(rewriteLocation("next", origin, route), "/preview/store/catalog/next");
  assert.equal(rewriteLocation(origin.origin + "/help", origin, route), "/preview/store/help");
  assert.equal(rewriteLocation("https://example.org/", origin, route), undefined);
});
