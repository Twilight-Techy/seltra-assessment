# Part 2: Tenant-safe preview proxy

`createPreviewProxy` is exported from `dist/part-2-preview-proxy/src/index.js` after a build. It returns a Node HTTP server; call `listen` to run it. The registry is a trusted configuration mapping each app ID to a workspace and an HTTP sandbox origin. Public host and scheme used for forwarding are configured, not copied from inbound requests. Preview HTML is streamed unchanged; the sandbox must configure its asset and HMR URLs to use the preview prefix.

```ts
import { createPreviewProxy } from "./dist/part-2-preview-proxy/src/index.js";

const gateway = createPreviewProxy({
  apps: new Map([["store", { workspaceId: "merchant", origin: "http://127.0.0.1:4001" }]]),
  signingKeys: [currentKey, previousKey], // If there is no previous key, omit it.
  publicOrigin: "https://previews.example.test",
});
```

A trusted issuer can use `signPreviewToken` with the current key and a short Unix expiry in seconds. A non-browser caller can send it as a Bearer token. This example expects a TLS edge and a trusted same-site bootstrap to set the `__Secure-preview` cookie with `Secure`, `HttpOnly`, `SameSite=Strict`, a matching expiry and a path scoped to the app. The proxy does not mint cookies or accept tokens in query strings. Browser upgrades and state-changing requests authenticated by cookie must carry the configured preview Origin. A cookie path is not a browser security boundary, and this setup does not assume that third-party cookies work inside cross-site iframes.

## Walkthrough

1. **Authorize first.** Both transports make the same token, app and workspace decision before opening an upstream socket. The test asks for app beta with alpha's token and with a beta token for the wrong workspace. Beta sees no requests. Only the configured registry chooses the destination.
2. **Forward HTTP.** Node parses the request with strict HTTP parsing; the gateway checks request framing and accepts only canonical app-relative paths. It drops hop-by-hop headers and inbound forwarding headers and adds its own. Credentials and cookies are not forwarded. Request and response bodies are streamed. Redirects on the same upstream origin are rewritten under the app's prefix. Redirects outside that origin are not forwarded. A refused connection returns 502; an upstream that never sends headers returns 504. Once response headers are sent, a stalled body closes the stream instead of producing a second HTTP status.
3. **Bound WebSocket access.** The gateway checks the upgrade before dialing the sandbox, forwards the standard handshake headers, and relays bytes in both directions with stream backpressure. The test receives a message from a local mock HMR socket, then observes the connection close when the token expires. This is not a test against a deployed bundler or browser. At expiry the proxy closes the transport rather than emitting a WebSocket close frame itself.

## Verification and limits

Run `npm test`. The local suite covers token rotation, invalid and expired credentials, tenant and app binding, forwarding and redirects, sandbox refusal and timeout, upgrade authorization, message delivery, and live expiry. It does not contain request-smuggling or traversal reproduction tests, so it does not claim attack-suite coverage.

The registry is an in-memory configuration snapshot. It does not discover sandboxes or wake a cold sandbox. The principal production gap is origin isolation for untrusted app content: path prefixes isolate routing, not browser origins. Start with a dedicated origin boundary, a trusted session-issuance flow and explicit framing policy, then verify those assumptions in real browsers.

## Assumptions

- The registry and public origin are trusted configuration. Each sandbox serves one app, and the app uses the preview prefix for assets and HMR.
- A TLS edge and a trusted same-site bootstrap handle browser session issuance. This proxy checks credentials; it does not mint browser cookies.
- A URL path prefix separates routes, not browser origins. Real browser isolation and hot reload are not established by the local mocks.

## With another day

I would put a real HMR app behind the proxy on a dedicated preview origin. In a real iframe, I would verify that assets load under the preview prefix, an authorized HMR update reaches the app, and the live socket closes when its credential expires. I would also check the browser's cookie and framing behavior before relying on this setup.

## Code and tests

- [Proxy server](src/server.ts), [route parsing and redirects](src/routing.ts), and [credential verification](src/token.ts)
- [Local HTTP and WebSocket tests](test/preview-proxy.test.mjs) and [routing and token checks](test/preview-boundary.test.mjs)
- [Focused walkthrough](../docs/walkthrough.md#part-2-deny-before-opening-a-connection)
