// A minimal OpenAI-compatible server that streams a scripted reply as SSE, as fast as a quick
// local model would. The benchmark sets `next` before each run.
import http from "node:http";

export function startFakeServer(port) {
  const ctl = { next: { content: [], reasoning: [] }, tokensPerTick: 2, tickMs: 1, doneAt: 0 };
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
    if (req.url.endsWith("/models")) {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "bench" }] }));
    }
    if (req.url.endsWith("/chat/completions")) {
      await new Promise((r) => req.on("end", r).resume());
      res.writeHead(200, { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const events = [
        ...ctl.next.reasoning.map((t) => ({ reasoning_content: t })),
        ...ctl.next.content.map((t) => ({ content: t })),
      ];
      let closed = false;
      req.on("close", () => (closed = true));
      for (let i = 0; i < events.length && !closed; i += ctl.tokensPerTick) {
        let chunk = "";
        for (const delta of events.slice(i, i + ctl.tokensPerTick))
          chunk += `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
        res.write(chunk);
        await new Promise((r) => setTimeout(r, ctl.tickMs));
      }
      if (!closed) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
      ctl.doneAt = Date.now();
      return;
    }
    res.writeHead(404, cors).end();
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, ctl })));
}
