import { createHmac, timingSafeEqual } from "node:crypto";

export interface PreviewClaims {
  workspaceId: string;
  appId: string;
  exp: number;
}

export const appIdPattern = /^[A-Za-z0-9_-]{1,100}$/;
const maxTokenLength = 4096;
const base64urlPattern = /^[A-Za-z0-9_-]+$/;

function mac(payload: string, key: Uint8Array): Buffer {
  return createHmac("sha256", key).update(payload, "ascii").digest();
}

function isClaims(value: unknown): value is PreviewClaims {
  if (!value || typeof value !== "object") return false;
  const { workspaceId, appId, exp } = value as Partial<PreviewClaims>;
  return typeof workspaceId === "string" && workspaceId.length > 0 && workspaceId.length <= 200
    && typeof appId === "string" && appIdPattern.test(appId)
    && typeof exp === "number" && Number.isSafeInteger(exp) && exp > 0;
}

function assertKey(key: Uint8Array): void {
  if (key.byteLength < 32) throw new Error("Preview signing keys need at least 32 bytes.");
}

export function signPreviewToken(claims: PreviewClaims, key: Uint8Array): string {
  assertKey(key);
  if (!isClaims(claims)) throw new TypeError("Invalid preview claims.");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return [payload, mac(payload, key).toString("base64url")].join(".");
}

export function createTokenVerifier(keys: readonly Uint8Array[]) {
  if (keys.length < 1 || keys.length > 2) {
    throw new Error("Configure one signing key or a current and previous key.");
  }
  const active = keys.map(key => {
    assertKey(key);
    return Buffer.from(key);
  });

  return (token: string, now = Date.now()): PreviewClaims | undefined => {
    if (token.length > maxTokenLength) return undefined;
    const [payload, signature, extra] = token.split(".");
    if (extra !== undefined || !base64urlPattern.test(payload)
      || !signature || !base64urlPattern.test(signature)) return undefined;

    const supplied = Buffer.from(signature, "base64url");
    if (supplied.byteLength !== 32 || supplied.toString("base64url") !== signature) return undefined;
    let matched = false;
    for (const key of active) {
      if (timingSafeEqual(mac(payload, key), supplied)) matched = true;
    }
    if (!matched) return undefined;

    try {
      const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return isClaims(claims) && claims.exp > Math.floor(now / 1000) ? claims : undefined;
    } catch {
      return undefined;
    }
  };
}
