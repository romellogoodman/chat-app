// The sealed page a model's HTML or SVG is previewed in (src/components/chat/html-preview.tsx).
// The code comes from a model, so it is treated as hostile.
//
// Two frames, both `sandbox="allow-scripts"` (never allow-same-origin):
//   the app → an outer frame holding only our own markup → an inner frame holding the model's page.
// The outer one is what keeps the page off the network. A document can't stop itself being
// navigated (location=, a meta refresh), but the `frame-src 'none'` of the document around it can.
// And a srcdoc frame inherits its parent's policy, so nothing the model writes, however oddly it
// starts, can get ahead of these rules.

export type PreviewKind = "html" | "svg";

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data: blob:",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const HEAD =
  '<!doctype html><meta charset="utf-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
  '<meta http-equiv="x-dns-prefetch-control" content="off">';

/** Runs before anything of the page's. None of the sealing depends on it (the policy above and the
 *  sandbox do that); it makes links do nothing, reports what was blocked and measures the height.
 *  Taking WebRTC away is only a speed bump: CSP doesn't cover it, and a frame made by the page
 *  gets its own copy. */
const GUARD = `(function(){
var up=window.parent,told=false;
function blocked(){if(!told){told=true;up.postMessage({preview:"blocked"},"*")}}
addEventListener("securitypolicyviolation",function(e){if(/^(https?|wss?)\\b/.test(e.blockedURI))blocked()},true);
["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(n){try{Object.defineProperty(window,n,{value:function(){blocked();throw new Error("Previews stay offline.")}})}catch(e){}});
function link(e){return e.composedPath().find(function(t){return t&&t.matches&&t.matches("a,area")})}
function stop(e){var a=link(e);if(!a)return;var h=a.getAttribute("href")||a.getAttribute("xlink:href");if(h===null)return;e.preventDefault();
if(e.type==="click"&&h.charAt(0)==="#"){var t=document.getElementById(h.slice(1));if(t)t.scrollIntoView();else scrollTo(0,0)}}
["click","auxclick","contextmenu","dragstart"].forEach(function(n){addEventListener(n,stop,true)});
var last;
function measure(){var r=document.documentElement;if(!r)return;var h=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height);if(h!==last){last=h;up.postMessage({preview:"height",height:h},"*")}}
var o=new ResizeObserver(measure);o.observe(document.documentElement);
addEventListener("DOMContentLoaded",function(){if(document.body)o.observe(document.body);measure()});
addEventListener("load",measure);
})();`;

/** Whether a page paints its own colours (or draws with its own). One that does gets a white page
 *  even in dark mode, so its dark text doesn't land on a dark background. */
export function setsOwnColors(code: string): boolean {
  return /(?<![\w-])(?:color|background(?:-color)?|color-scheme|fill|stroke)\s*[:=]|\bbgcolor\b|<canvas|getContext\s*\(/i.test(
    code,
  );
}

/** The page's colour scheme. SVG drawings are black by default, so they stay on white. */
export function previewScheme(code: string, kind: PreviewKind, dark: boolean): "light" | "dark" {
  return dark && kind === "html" && !setsOwnColors(code) ? "dark" : "light";
}

export function pageDocument(code: string, kind: PreviewKind, scheme: "light" | "dark"): string {
  const base = `:root{color-scheme:${scheme};font-family:system-ui,sans-serif}`;
  const style =
    kind === "svg"
      ? `${base}body{margin:0;padding:12px}svg{display:block;margin:auto;max-width:100%;max-height:616px;height:auto}`
      : base;
  // Ours is written first, whatever the page starts with: a doctype or <head> of its own that
  // comes later is ignored, and a policy of its own can only add to ours.
  return `${HEAD}<style>${style}</style><script>${GUARD}</script>${code}`;
}

const RELAY = `addEventListener("message",function(e){var f=document.querySelector("iframe");if(f&&e.source===f.contentWindow)parent.postMessage(e.data,"*")});
addEventListener("securitypolicyviolation",function(){parent.postMessage({preview:"blocked"},"*")});`;

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The `srcdoc` of the outer frame, with the page in a frame inside it. */
export function previewDocument(code: string, kind: PreviewKind, scheme: "light" | "dark"): string {
  return (
    HEAD +
    `<style>:root{color-scheme:${scheme}}html,body{margin:0;height:100%;overflow:hidden}` +
    "iframe{display:block;border:0;width:100%;height:100%;background:Canvas}</style>" +
    `<script>${RELAY}</script>` +
    `<iframe title="Preview" sandbox="allow-scripts" allow="" srcdoc="${attribute(pageDocument(code, kind, scheme))}"></iframe>`
  );
}

export const MIN_HEIGHT = 80;
export const MAX_HEIGHT = 640;
export const FIRST_HEIGHT = 240;

export type FrameMessage = { blocked: true } | { height: number };

/** The only two things listened to from a frame: that something was blocked, and a height, kept
 *  within bounds. Anything else is null. The caller checks which window sent it. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const { preview, height } = data as { preview?: unknown; height?: unknown };
  if (preview === "blocked") return { blocked: true };
  if (preview !== "height" || typeof height !== "number" || !Number.isFinite(height) || height <= 0)
    return null;
  return { height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height))) };
}
