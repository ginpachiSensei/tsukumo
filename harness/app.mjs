// Starts and drives a test instance of the real app (src-tauri/src/instance.rs).
// No dependencies: WebView2 exposes the Chrome DevTools Protocol, and Node has
// WebSocket and SQLite built in.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUNS = path.join(os.tmpdir(), "diy-waifu-test");
// Its own target folder, so building and testing works while the dev app is open
export const TARGET = path.join(ROOT, "src-tauri", "target", "lint");
// COMPANION_EXE tests another build, e.g. the installed app
export const EXE = process.env.COMPANION_EXE ?? path.join(TARGET, "debug", "diy-waifu.exe");
const MARKER = "test-instance";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `check` until it returns something truthy, and returns that. */
export async function until(what, check, ms = 15000, every = 50) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      const v = await check();
      if (v) return v;
      last = undefined;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}${last ? ` (${last.message})` : ""}`);
    await sleep(every);
  }
}

/** Builds the app the way `make debug` does (the pages are compiled in). */
export function build() {
  console.log("Building the app...");
  // One command string, not an args array: npx is a .cmd file and needs the shell
  const r = spawnSync("npx tauri build --debug --no-bundle", {
    cwd: ROOT,
    shell: true,
    encoding: "utf8",
    env: { ...process.env, CARGO_TARGET_DIR: TARGET },
  });
  if (r.status !== 0) throw new Error(`Build failed:\n${r.stdout}\n${r.stderr}`);
}

/** `n` free ports, held open together so none repeats. */
async function freePorts(n) {
  const servers = await Promise.all(
    Array.from({ length: n }, () => new Promise((ok, fail) => {
      const s = createServer().once("error", fail);
      s.listen(0, "127.0.0.1", () => ok(s));
    })),
  );
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((ok) => s.close(ok))));
  return ports;
}

/** One page, driven over the DevTools protocol. */
export class Page {
  static async connect(cdpPort, match) {
    const target = await until(`a page matching ${match}`, async () => {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      return list.find((t) => t.type === "page" && match.test(t.url));
    }, 30000);
    const page = new Page();
    page.errors = [];
    page.pending = new Map();
    page.id = 0;
    page.ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, fail) => {
      page.ws.onopen = ok;
      page.ws.onerror = () => fail(new Error("Couldn't attach to the page"));
    });
    page.ws.onmessage = (e) => page.#message(JSON.parse(e.data));
    page.ws.onclose = () => {
      for (const { fail } of page.pending.values()) fail(new Error("The page went away (did the app crash?)"));
      page.pending.clear();
    };
    await page.send("Runtime.enable");
    return page;
  }

  #message(m) {
    if (m.id) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.fail(new Error(m.error.message));
      else p?.ok(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      this.errors.push(d.exception?.description ?? d.text);
    } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      this.errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
    }
  }

  send(method, params = {}) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("The page is closed"));
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluates JavaScript in the page (promises are awaited). */
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description ?? String(d.exception?.value ?? d.text));
    }
    return r.result.value;
  }

  text(selector = "body") {
    return this.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`);
  }

  /** Clicks the first visible match, optionally the one with exactly this text. */
  click(selector, label) {
    return this.eval(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) =>
        e.offsetParent !== null && (${JSON.stringify(label ?? null)} === null || e.textContent.trim() === ${JSON.stringify(label ?? "")}));
      if (!el) throw new Error("Nothing to click: " + ${JSON.stringify(`${selector} ${label ?? ""}`)});
      if (el.disabled) throw new Error("It's disabled: " + ${JSON.stringify(`${selector} ${label ?? ""}`)});
      el.click();
    })()`);
  }

  /** Types into a field with real input events, then presses Enter if asked. */
  async type(selector, text, { enter = false } = {}) {
    await this.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select?.(); })()`);
    await this.send("Input.insertText", { text });
    if (enter) {
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    }
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    writeFileSync(file, Buffer.from(data, "base64"));
    return path.resolve(file);
  }

  close() {
    this.ws.close();
  }
}

/** A fake body (phone, ESP32...) on the app's WebSocket. */
export class Body {
  static async connect(url, name) {
    const b = new Body();
    b.messages = [];
    b.ws = new WebSocket(url);
    b.ws.onmessage = (e) => b.messages.push(JSON.parse(e.data));
    await new Promise((ok, fail) => {
      b.ws.onopen = ok;
      b.ws.onerror = () => fail(new Error(`Couldn't connect to ${url}`));
    });
    if (name) b.send({ type: "hello", body: name });
    return b;
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  /** Waits for a message of this type at or after index `from`. */
  wait(type, from = 0, ms = 15000) {
    return until(`a "${type}" message`, () => this.messages.slice(from).find((m) => m.type === type), ms);
  }

  /** Says something and returns everything up to and including the reply. */
  async say(text, ms = 120000) {
    const from = this.messages.length;
    this.send({ text });
    await this.wait("reply", from, ms);
    const got = this.messages.slice(from);
    return got.slice(0, got.findIndex((m) => m.type === "reply") + 1);
  }

  close() {
    this.ws.close();
  }
}

// Quiet by default, so a test only sees what it causes: nothing unprompted, and
// nothing that depends on which window happens to be in front on this PC.
const QUIET = {
  proactive: false,
  screenAwareness: false,
  autoPause: false,
  voiceInput: false,
  memoryLearning: false,
};

export class App {
  /**
   * Starts a test instance with a new, empty data folder.
   * `ollamaPort`: use this server (the scripted one) instead of the bundled Ollama.
   */
  static async start(name, { ollamaPort, settings = {}, detached = false } = {}) {
    if (process.platform !== "win32") throw new Error("The harness drives WebView2, so it only runs on Windows");
    if (!existsSync(EXE)) build();
    const dir = path.join(RUNS, name);
    if (existsSync(dir)) {
      if (!existsSync(path.join(dir, MARKER))) throw new Error(`${dir} isn't a test instance folder; not deleting it`);
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, MARKER), "");
    // Read at startup, before e.g. auto-pause can react to a heavy app you have open
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ ...QUIET, ...settings }));

    const [cdp, ws, http, ollama, whisper] = await freePorts(5);
    const info = { name, dir, cdp, ws, http, ollama: ollamaPort ?? ollama, whisper };
    const child = spawn(EXE, [], {
      cwd: path.dirname(EXE),
      detached,
      stdio: "ignore",
      env: {
        ...process.env,
        COMPANION_TEST_DIR: dir,
        COMPANION_WS_PORT: ws,
        COMPANION_HTTP_PORT: http,
        COMPANION_OLLAMA_PORT: info.ollama,
        COMPANION_WHISPER_PORT: whisper,
        COMPANION_OLLAMA_EXTERNAL: ollamaPort ? "1" : "0",
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp}`,
      },
    });
    if (detached) child.unref();
    info.pid = child.pid;
    try {
      const app = await App.attach(info);
      await app.ready();
      return app;
    } catch (e) {
      kill(info.pid);
      throw new Error(`${e.message}\n--- app log ---\n${tail(dir, 30)}`);
    }
  }

  /** Connects to an instance that's already running. */
  static async attach(info) {
    const app = new App();
    app.info = info;
    [app.panel, app.pet] = await Promise.all([
      Page.connect(info.cdp, /^(?!.*pet\.html).*tauri/),
      Page.connect(info.cdp, /pet\.html/),
    ]);
    return app;
  }

  async ready(ms = 60000) {
    await until("the panel to render", () => this.panel.eval(`!!document.querySelector(".chat-bar input")`));
    await until("Ollama to be ready", async () => (await this.invoke("get_ollama_status")) === "ready", ms);
    await until("the pet to connect", async () => !(await this.pet.eval(`!!document.querySelector(".offline")`)));
  }

  /** Calls a Tauri command, like the panel does. */
  async invoke(cmd, args = {}) {
    try {
      return await this.panel.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
    } catch (e) {
      throw new Error(`${cmd}: ${e.message}`);
    }
  }

  async configure(changes) {
    return this.invoke("save_settings", { settings: { ...(await this.invoke("get_settings")), ...changes } });
  }

  body(name) {
    return Body.connect(`ws://127.0.0.1:${this.info.ws}`, name);
  }

  tab(name) {
    return this.panel.click("nav.tabs button", name);
  }

  /** Runs SQL on the instance's database, for states that would take too long to reach. */
  sql(query, ...params) {
    // Loaded here because Node prints an "experimental" warning when it is
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(path.join(this.info.dir, "companion.db"));
    try {
      db.exec("PRAGMA busy_timeout = 3000");
      const s = db.prepare(query);
      return /^\s*(select|pragma)/i.test(query) ? s.all(...params) : s.run(...params);
    } finally {
      db.close();
    }
  }

  log(lines = 40) {
    return tail(this.info.dir, lines);
  }

  stop() {
    this.panel.close();
    this.pet.close();
    kill(this.info.pid);
  }
}

function tail(dir, lines) {
  const f = path.join(dir, "app.log");
  return existsSync(f) ? readFileSync(f, "utf8").trimEnd().split("\n").slice(-lines).join("\n") : "(no log)";
}

/** Ends a test instance and its children (Ollama, WebView2). Only ever touches the harness's own build. */
export function kill(pid) {
  const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FI", "IMAGENAME eq diy-waifu.exe", "/NH"], { encoding: "utf8" });
  if (r.stdout.includes("diy-waifu.exe")) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"]);
}
