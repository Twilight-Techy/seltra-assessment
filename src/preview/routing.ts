import { appIdPattern } from "./token.js";

export interface PreviewRoute {
  appId: string;
  prefix: string;
  upstreamPath: string;
}

function normalizeSegment(segment: string): string {
  const decoded = decodeURIComponent(segment);
  if (decoded === "." || decoded === ".." || /[/%\\\u0000-\u001f\u007f]/u.test(decoded)) {
    throw new Error("Path segment not allowed.");
  }
  return encodeURIComponent(decoded);
}

export function parsePreviewRoute(target: string): PreviewRoute | undefined {
  if (!target.startsWith("/preview/") || /[#\\\u0000-\u0020\u007f]/u.test(target)) return undefined;
  const queryStart = target.indexOf("?");
  const path = queryStart < 0 ? target : target.slice(0, queryStart);
  const query = queryStart < 0 ? "" : target.slice(queryStart);
  const [, , appId, ...segments] = path.split("/");
  if (!appId || !appIdPattern.test(appId) || path.includes("//")) return undefined;

  try {
    return {
      appId,
      prefix: "/preview/" + appId,
      upstreamPath: "/" + segments.map(normalizeSegment).join("/") + query,
    };
  } catch {
    return undefined;
  }
}

export function rewriteLocation(location: string, origin: URL, route: PreviewRoute): string | undefined {
  try {
    const destination = new URL(location, new URL(origin.origin + route.upstreamPath));
    if (destination.origin !== origin.origin || destination.username || destination.password) return undefined;
    return route.prefix + destination.pathname + destination.search + destination.hash;
  } catch {
    return undefined;
  }
}
