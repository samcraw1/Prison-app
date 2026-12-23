import { createServer, type Server } from "node:http";

export type Call = { method: string; path: string; body: unknown };
// Runs before the fake answers, so a test can make something happen in the middle of a request.
export type Hooks = { before?: (call: Call) => Promise<void> | void; failDelete?: boolean };

// Minimal stand-in for the Daily REST API, so the join/end routes can be tested without a real key.
export function startFakeDaily(port = 4999): Promise<{ server: Server; calls: Call[]; hooks: Hooks }> {
  const calls: Call[] = [];
  const hooks: Hooks = {};
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const body = raw ? JSON.parse(raw) : undefined;
      const call = { method: req.method!, path: req.url!, body };
      calls.push(call);
      await hooks.before?.(call);
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/rooms") return res.end(JSON.stringify({ name: body.name, url: `https://fake.daily.test/${body.name}` }));
      if (req.method === "POST" && req.url === "/meeting-tokens") return res.end(JSON.stringify({ token: `fake-token-${calls.length}` }));
      if (req.method === "DELETE") {
        if (hooks.failDelete) res.statusCode = 500;
        return res.end("{}");
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, calls, hooks })));
}
