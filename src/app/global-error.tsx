"use client"; // Error boundaries must be Client Components.

// The last net, for a failure in the layout itself. It replaces the layout, so it brings its own
// document and styles; with no theme attribute to read, it follows the system's light or dark.
const css = `
body{margin:0;height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:0 24px;text-align:center;font:14px/1.5 system-ui,sans-serif;background:#fff;color:#0d0d0d}
h1{margin:0 0 6px;font-size:18px;font-weight:500}
p{margin:0;max-width:24rem;color:#5d5d5d}
button{height:32px;padding:0 12px;border:0;border-radius:8px;background:#0d0d0d;color:#fff;font:500 14px system-ui,sans-serif;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:#212121;color:#ececec}p{color:#afafaf}button{background:#ececec;color:#0d0d0d}}
`;

export default function GlobalError() {
  return (
    <html lang="en">
      <body>
        <title>Chat</title>
        <style>{css}</style>
        <div role="alert">
          <h1>Chat hit a problem</h1>
          <p>It couldn’t start. Your saved chats haven’t been touched.</p>
        </div>
        <button onClick={() => location.reload()}>Reload</button>
      </body>
    </html>
  );
}
