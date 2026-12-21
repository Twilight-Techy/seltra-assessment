import {
  createServer, request, STATUS_CODES,
  type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { parsePreviewRoute, rewriteLocation, type PreviewRoute } from "./routing.js";
import { appIdPattern, createTokenVerifier } from "./token.js";

export interface PreviewApp {
  workspaceId: string;
  origin: string;
}

export interface PreviewOptions {
  apps: ReadonlyMap<string, PreviewApp>;
  signingKeys: readonly Uint8Array[];
  publicOrigin: string;
  upstreamTimeoutMs?: number;
}

type Denial = { status: 400 | 401 | 403 | 404 };
type Preview = { origin: URL; route: PreviewRoute; exp: number };

const hopByHop = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
];
const wsRequestHeaders = [
  "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions",
];
const wsResponseHeaders = ["sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"];
const gatewayCookie = "__Secure-preview";

function headerTokens(value: string | string[] | undefined): string[] {
  return (Array.isArray(value) ? value.join(",") : value ?? "")
    .split(",").map(token => token.trim().toLowerCase());
}

function copyEndToEnd(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const hidden = new Set([...hopByHop, ...headerTokens(headers.connection)]);
  const result: OutgoingHttpHeaders = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    if (!hidden.has(name) && name !== "forwarded" && !name.startsWith("x-forwarded-")) {
      result[name] = value;
    }
  }
  return result;
}

function validFraming(req: IncomingMessage): boolean {
  const headers = req.headersDistinct;
  const hosts = headers.host ?? [];
  const lengths = headers["content-length"] ?? [];
  const encodings = headers["transfer-encoding"] ?? [];
  return hosts.length === 1 && /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(hosts[0])
    && lengths.length <= 1 && encodings.length <= 1
    && (lengths.length === 0 || /^\d+$/.test(lengths[0]))
    && (encodings.length === 0 || (lengths.length === 0 && encodings[0].toLowerCase() === "chunked"));
}

function previewCredential(req: IncomingMessage): { token: string; cookie: boolean } | undefined {
  const auth = req.headersDistinct.authorization ?? [];
  const cookies = (req.headers.cookie ?? "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(gatewayCookie + "="));
  if (auth.length > 1 || cookies.length > 1 || (auth.length && cookies.length)) return undefined;
  if (auth.length === 1) {
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(auth[0]);
    return match ? { token: match[1], cookie: false } : undefined;
  }
  return cookies.length ? { token: cookies[0].slice(gatewayCookie.length + 1), cookie: true } : undefined;
}

function upstreamHeaders(req: IncomingMessage, preview: Preview, publicOrigin: URL): OutgoingHttpHeaders {
  const headers = copyEndToEnd(req.headers);
  delete headers.authorization;
  delete headers.cookie;
  headers.host = preview.origin.host;
  headers["x-forwarded-host"] = publicOrigin.host;
  headers["x-forwarded-proto"] = publicOrigin.protocol.slice(0, -1);
  headers["x-forwarded-prefix"] = preview.route.prefix;
  return headers;
}

function writeStatus(res: ServerResponse, status: number): void {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(STATUS_CODES[status]);
}

function rejectUpgrade(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end("HTTP/1.1 " + status + " " + STATUS_CODES[status]
    + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}

function copySocketHeaders(source: IncomingHttpHeaders, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of allowed) {
    const value = source[name];
    if (typeof value === "string") headers[name] = value;
  }
  return headers;
}

function handshake(headers: Record<string, string>): string {
  return "HTTP/1.1 101 Switching Protocols\r\n"
    + Object.entries(headers).map(([name, value]) => name + ": " + value + "\r\n").join("")
    + "\r\n";
}

function expireSocket(exp: number, close: () => void): () => void {
  let timer: NodeJS.Timeout | undefined;
  function schedule(): void {
    const left = exp * 1000 - Date.now();
    if (left <= 0) close();
    else timer = setTimeout(schedule, Math.min(left, 2_147_483_647));
  }
  schedule();
  return () => clearTimeout(timer);
}

export function createPreviewProxy(options: PreviewOptions) {
  const verify = createTokenVerifier(options.signingKeys);
  const publicOrigin = new URL(options.publicOrigin);
  const timeout = options.upstreamTimeoutMs ?? 5_000;

  if (!["http:", "https:"].includes(publicOrigin.protocol) || publicOrigin.href !== publicOrigin.origin + "/") {
    throw new Error("publicOrigin must be an HTTP or HTTPS origin.");
  }
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
    throw new Error("Configure a positive upstream timeout in milliseconds.");
  }

  const apps = new Map([...options.apps].map(([id, app]) => {
    const origin = new URL(app.origin);
    if (!appIdPattern.test(id) || !app.workspaceId || origin.protocol !== "http:"
      || origin.href !== origin.origin + "/") {
      throw new Error("Invalid preview registry entry.");
    }
    return [id, { origin, workspaceId: app.workspaceId }] as const;
  }));

  function authorize(req: IncomingMessage, upgrade: boolean): Preview | Denial {
    if (!validFraming(req)) return { status: 400 };
    const route = parsePreviewRoute(req.url ?? "");
    if (!route) return { status: req.url?.startsWith("/") ? 404 : 400 };
    const credential = previewCredential(req);
    const claims = credential && verify(credential.token);
    if (!claims) return { status: 401 };

    const app = apps.get(route.appId);
    if (claims.appId !== route.appId || !app || claims.workspaceId !== app.workspaceId) {
      return { status: 403 };
    }
    const changesState = !["GET", "HEAD", "OPTIONS"].includes(req.method ?? "");
    if (credential.cookie && (upgrade || changesState) && req.headers.origin !== publicOrigin.origin) {
      return { status: 403 };
    }
    return { route, origin: app.origin, exp: claims.exp };
  }

  const server = createServer({ insecureHTTPParser: false }, (req, res) => {
    const preview = authorize(req, false);
    if ("status" in preview) {
      req.resume();
      writeStatus(res, preview.status);
      return;
    }

    const outgoing = request(preview.origin, {
      method: req.method,
      path: preview.route.upstreamPath,
      headers: upstreamHeaders(req, preview, publicOrigin),
    });

    function fail(status: number): void {
      req.unpipe(outgoing);
      req.resume();
      outgoing.destroy();
      writeStatus(res, status);
    }

    const deadline = setTimeout(() => fail(504), timeout);
    outgoing.once("response", response => {
      clearTimeout(deadline);
      const headers = copyEndToEnd(response.headers);
      delete headers["set-cookie"];
      headers["cache-control"] = "no-store";
      if (response.headers.location) {
        const location = rewriteLocation(response.headers.location, preview.origin, preview.route);
        if (!location) {
          response.destroy();
          fail(502);
          return;
        }
        headers.location = location;
      }
      response.setTimeout(timeout, () => response.destroy(new Error("Upstream response timed out.")));
      response.once("error", () => fail(502));
      res.writeHead(response.statusCode ?? 502, headers);
      response.pipe(res);
    });
    outgoing.once("error", () => {
      clearTimeout(deadline);
      if (!res.writableEnded) fail(502);
    });
    req.once("aborted", () => outgoing.destroy());
    req.once("error", () => outgoing.destroy());
    res.once("close", () => {
      clearTimeout(deadline);
      if (!res.writableEnded) outgoing.destroy();
    });
    req.pipe(outgoing);
  });

  server.on("upgrade", (req, client, firstClientBytes) => {
    client.on("error", () => client.destroy());
    const preview = authorize(req, true);
    if ("status" in preview) return rejectUpgrade(client, preview.status);
    if (req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket"
      || !req.headers["sec-websocket-key"] || req.headers["sec-websocket-version"] !== "13"
      || req.headers["content-length"] !== undefined || req.headers["transfer-encoding"] !== undefined) {
      return rejectUpgrade(client, 400);
    }

    const headers = {
      ...upstreamHeaders(req, preview, publicOrigin),
      ...copySocketHeaders(req.headers, wsRequestHeaders),
      connection: "Upgrade",
      upgrade: "websocket",
    };
    const outgoing = request(preview.origin, { method: "GET", path: preview.route.upstreamPath, headers });
    function fail(status: number): void {
      if (client.destroyed || client.writableEnded) return;
      rejectUpgrade(client, status);
      outgoing.destroy();
    }

    const deadline = setTimeout(() => fail(504), timeout);
    client.once("close", () => {
      clearTimeout(deadline);
      outgoing.destroy();
    });
    outgoing.once("error", () => {
      clearTimeout(deadline);
      fail(502);
    });
    outgoing.once("response", response => {
      clearTimeout(deadline);
      response.resume();
      fail(502);
    });

    outgoing.once("upgrade", (response, upstream, firstUpstreamBytes) => {
      clearTimeout(deadline);
      if (client.destroyed || client.writableEnded || preview.exp * 1000 <= Date.now()
        || response.headers.upgrade?.toLowerCase() !== "websocket"
        || !response.headers["sec-websocket-accept"]) {
        upstream.destroy();
        if (!client.destroyed && !client.writableEnded) rejectUpgrade(client, 401);
        return;
      }

      function close(): void {
        client.destroy();
        upstream.destroy();
      }
      const cancelExpiry = expireSocket(preview.exp, close);
      for (const socket of [client, upstream]) {
        socket.once("error", close);
        socket.once("close", () => {
          cancelExpiry();
          close();
        });
      }

      client.write(handshake({
        connection: "Upgrade", upgrade: "websocket",
        ...copySocketHeaders(response.headers, wsResponseHeaders),
      }));
      if (firstUpstreamBytes.length) client.write(firstUpstreamBytes);
      if (firstClientBytes.length) upstream.write(firstClientBytes);
      client.pipe(upstream).pipe(client);
    });
    outgoing.end();
  });

  return server;
}
