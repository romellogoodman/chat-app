// When the server couldn't have PORT (something else holds it, lib/server.mjs), the windows still
// load BASE, so the page keeps its origin and with it its settings (localStorage) and project files
// (IndexedDB). This sends every request for BASE on to the port the server really runs on, and
// anything else out as it was. Only installed in that case: on PORT itself nothing is intercepted.
import { net, protocol } from "electron";

let target = null;

/** Sends requests for `base` (an http origin) to `port` on 127.0.0.1 from now on. */
export function forwardBase(base, port) {
  const from = new URL(base);
  const installed = target !== null;
  target = { origin: from.origin, to: `http://127.0.0.1:${port}` };
  if (installed) return;
  protocol.handle("http", (request) => {
    const url = new URL(request.url);
    const sendTo = target && url.origin === target.origin ? target.to + url.pathname + url.search : request.url;
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    // A server that isn't there fails as a network error in the page, as it would without this.
    return net.fetch(sendTo, {
      method: request.method,
      headers: request.headers,
      body: hasBody ? request.body : undefined,
      duplex: hasBody ? "half" : undefined,
      redirect: "manual",
      bypassCustomProtocolHandlers: true,
    }).catch(() => Response.error());
  });
}
