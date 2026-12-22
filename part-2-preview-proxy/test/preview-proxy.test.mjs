import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createPreviewProxy, signPreviewToken } from "../../dist/part-2-preview-proxy/src/index.js";

const key = randomBytes(32);
const publicOrigin = "https://preview.example.test";

function token(appId, workspaceId, expiresIn = 30) {
  return signPreviewToken({ appId, workspaceId, exp: Math.floor(Date.now() / 1000) + expiresIn }, key);
}

function bearer(value) {
  return { Authorization: "Bearer " + value };
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function fixture(t, { timeout = 500 } = {}) {
  const requests = [];
  const upgrades = [];
  const backgroundSockets = new Set();
  const wsServer = new WebSocketServer({ noServer: true });
  wsServer.on("connection", socket => {
    backgroundSockets.add(socket);
    socket.once("close", () => backgroundSockets.delete(socket));
    socket.on("message", text => socket.send("update:" + text));
  });

  function sandbox(id) {
    const server = createServer((req, res) => {
      requests.push({ id, path: req.url, headers: req.headers });
      if (req.url === "/waiting") return;
      if (req.url === "/go") {
        res.writeHead(302, { Location: "/next?ready=1" });
        res.end();
        return;
      }
      if (req.method === "POST") {
        req.pipe(res);
        return;
      }
      res.end(id);
    });
    server.on("upgrade", (req, socket, head) => {
      upgrades.push({ id, path: req.url, headers: req.headers });
      wsServer.handleUpgrade(req, socket, head, ws => wsServer.emit("connection", ws));
    });
    return server;
  }

  const alpha = sandbox("alpha");
  const beta = sandbox("beta");
  const closed = createServer();
  const unavailable = await listen(closed);
  await close(closed);
  const apps = new Map([
    ["alpha", { workspaceId: "one", origin: await listen(alpha) }],
    ["beta", { workspaceId: "two", origin: await listen(beta) }],
    ["cold", { workspaceId: "one", origin: unavailable }],
  ]);
  const gateway = createPreviewProxy({ apps, signingKeys: [key], publicOrigin, upstreamTimeoutMs: timeout });
  const origin = await listen(gateway);
  t.after(async () => {
    for (const ws of backgroundSockets) ws.terminate();
    wsServer.close();
    await Promise.all([close(gateway), close(alpha), close(beta)]);
  });

  return { origin, requests, upgrades };
}

function wsUrl(origin, path) {
  return origin.replace(/^http:/, "ws:") + path;
}

function upgradeDenied(url, headers) {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(url, { headers, handshakeTimeout: 2_000 });
    client.once("unexpected-response", (request, response) => {
      response.resume();
      resolve(response.statusCode);
      request.destroy();
    });
    client.once("error", reject);
    client.once("open", () => {
      client.terminate();
      reject(new Error("The endpoint unexpectedly upgraded."));
    });
  });
}

test("HTTP authorizes both app and workspace before an upstream request", async t => {
  const { origin, requests } = await fixture(t);
  const alpha = token("alpha", "one");
  const otherWorkspace = token("beta", "one");
  const betaUrl = origin + "/preview/beta/";
  for (const credential of [alpha, otherWorkspace]) {
    const response = await fetch(betaUrl, { headers: bearer(credential) });
    assert.equal(response.status, 403);
    await response.text();
  }
  const expired = await fetch(betaUrl, { headers: bearer(token("beta", "two", -1)) });
  assert.equal(expired.status, 401);
  await expired.text();
  assert.deepEqual(requests, []);

  const allowed = await fetch(betaUrl, { headers: bearer(token("beta", "two")) });
  assert.equal(await allowed.text(), "beta");
  assert.equal(requests[0].id, "beta");
  assert.equal(requests[0].headers.authorization, undefined);
});

test("HTTP forwards the app-relative path and rewrites its redirect", async t => {
  const { origin, requests } = await fixture(t);
  const auth = { ...bearer(token("alpha", "one")), "X-Forwarded-Host": "browser.example.test" };
  const location = await fetch(origin + "/preview/alpha/go", { headers: auth, redirect: "manual" });
  assert.equal(location.status, 302);
  assert.equal(location.headers.get("location"), "/preview/alpha/next?ready=1");
  await location.text();
  assert.equal(requests[0].path, "/go");
  assert.equal(requests[0].headers["x-forwarded-host"], "preview.example.test");
  assert.equal(requests[0].headers["x-forwarded-prefix"], "/preview/alpha");

  const echo = await fetch(origin + "/preview/alpha/upload", {
    headers: auth, method: "POST", body: "preview upload",
  });
  assert.equal(await echo.text(), "preview upload");
});

test("HTTP distinguishes an unavailable sandbox from an upstream timeout", async t => {
  const { origin } = await fixture(t, { timeout: 200 });
  const cold = await fetch(origin + "/preview/cold/", { headers: bearer(token("cold", "one")) });
  assert.equal(cold.status, 502);
  await cold.text();

  const waiting = await fetch(origin + "/preview/alpha/waiting", { headers: bearer(token("alpha", "one")) });
  assert.equal(waiting.status, 504);
  await waiting.text();
});

test("a WebSocket upgrade needs a valid token for the selected app", async t => {
  const { origin, upgrades } = await fixture(t);
  const url = wsUrl(origin, "/preview/beta/hmr");
  assert.equal(await upgradeDenied(url, {}), 401);
  assert.equal(await upgradeDenied(url, bearer(token("alpha", "one"))), 403);
  assert.equal(await upgradeDenied(url, bearer(token("beta", "one"))), 403);
  assert.equal(await upgradeDenied(url, bearer(token("beta", "two", -1))), 401);
  assert.deepEqual(upgrades, []);
});

test("a cookie-authenticated WebSocket relays messages and closes at expiry", async t => {
  const { origin, upgrades } = await fixture(t);
  const signed = token("alpha", "one", 3);
  const cookie = "__Secure-preview=" + signed;
  const client = new WebSocket(wsUrl(origin, "/preview/alpha/hmr"), {
    headers: { Cookie: cookie }, origin: publicOrigin, handshakeTimeout: 2_000,
  });
  t.after(() => client.terminate());
  await once(client, "open");
  const closed = once(client, "close", { signal: AbortSignal.timeout(5_000) });
  const echo = once(client, "message");
  client.send("ready");
  assert.equal((await echo)[0].toString(), "update:ready");
  assert.equal(upgrades[0].path, "/hmr");
  assert.equal(upgrades[0].headers.cookie, undefined);
  await closed;
});
