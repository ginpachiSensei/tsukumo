// A scripted stand-in for Ollama, so the app around the model can be tested
// quickly and with the same result every time. Replies come from a queue; with
// nothing queued it echoes. Every request is kept, so a test can check the
// exact prompt the brain built.
//
// Run on its own (`node harness/mock-ollama.mjs <port>`) it also takes
//   POST /mock/next  {"text": "...", "emotion": "happy"}   and   GET /mock/requests

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/** Words hashed into a vector, so texts that share words are "similar". */
function embed(text) {
  const v = new Array(256).fill(0);
  for (const w of text.replace(/^search_\w+: /, "").toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    let h = 7;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % 256] += 1;
  }
  if (v.every((x) => x === 0)) v[0] = 1;
  return v;
}

export class MockOllama {
  queue = [];
  requests = [];
  models = ["qwen2.5:3b", "nomic-embed-text:latest"];
  /** Answers to background JSON requests (fact learning) */
  facts = [];
  down = false;

  static async start(port = 0) {
    const m = new MockOllama();
    m.server = createServer((req, res) => m.#handle(req, res).catch((e) => res.destroy(e)));
    await new Promise((ok) => m.server.listen(port, "127.0.0.1", ok));
    m.port = m.server.address().port;
    return m;
  }

  /**
   * Queues what the model does next. One of:
   *   {text, emotion?}  reply; `raw` instead sends it with no tag added
   *   {tool, args}      ask for a tool
   *   {error, status?}  fail
   * `delay`: ms before each streamed piece.
   */
  next(...steps) {
    this.queue.push(...steps);
  }

  /** Chat requests made by the brain, oldest first (not background jobs) */
  get chats() {
    return this.requests.filter((r) => r.path === "/api/chat" && r.body.stream).map((r) => r.body);
  }

  async #handle(req, res) {
    let data = "";
    for await (const c of req) data += c;
    if (this.down) return req.socket.destroy();
    const body = data ? JSON.parse(data) : {};
    const json = (v, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.url === "/mock/next") {
      this.next(...[body].flat());
      return json({ queued: this.queue.length });
    }
    if (req.url === "/mock/requests") return json(this.requests);

    if (req.url !== "/api/tags") this.requests.push({ path: req.url, body });
    if (req.url === "/api/tags") return json({ models: this.models.map((name) => ({ name, size: 1e9 })) });
    if (req.url === "/api/embed") return json({ embeddings: body.input.map(embed) });
    if (req.url !== "/api/chat") return json({ done: true });
    if (!body.stream) {
      const content = body.format === "json" ? JSON.stringify({ facts: this.facts }) : "They chatted.";
      return json({ message: { role: "assistant", content }, done: true });
    }

    const last = body.messages.findLast((m) => m.role === "user")?.content ?? "";
    const step = this.queue.shift() ?? { text: `You said: ${last}` };
    if (step.error) return json({ error: step.error }, step.status ?? 500);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const line = (v) => res.write(JSON.stringify(v) + "\n");
    if (step.tool) {
      line({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: step.tool, arguments: step.args ?? {} } }] } });
    } else {
      const raw = step.raw ?? `${step.text}\n[emotion: ${step.emotion ?? "happy"}]`;
      // Small odd-sized pieces, so the emotion tag arrives split up like it really does
      for (const piece of raw.match(/[\s\S]{1,5}/g) ?? []) {
        if (step.delay) await new Promise((r) => setTimeout(r, step.delay));
        line({ message: { role: "assistant", content: piece } });
      }
    }
    line({ message: { role: "assistant", content: "" }, done: true });
    res.end();
  }

  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const m = await MockOllama.start(Number(process.argv[2]) || 0);
  console.log(m.port);
}
