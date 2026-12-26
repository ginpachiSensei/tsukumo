#!/usr/bin/env node
// Lets an agent (or a person) poke at a running test instance, one command at a time.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { App, build, kill, RUNS } from "./app.mjs";

const HELP = `node harness/cli.mjs <command>

  start [--mock] [--build]   start a test instance (--mock: scripted model, instant replies)
  stop                       end it
  status                     Ollama, pause, settings, ports, page errors
  say <text> [--as phone]    talk to it as a body; prints the reply and what led to it
  invoke <command> [json]    call any Tauri command, e.g. invoke list_facts
  settings <json>            change settings, e.g. '{"companionName":"Rin"}'
  text [panel|pet]           what the window shows, as text
  shot [panel|pet] <file>    screenshot as PNG
  tab <name>                 switch the panel's tab
  eval [panel|pet] <js>      run JavaScript in a window
  sql <query>                query the instance's own database
  next <json>                --mock only: script the next reply, e.g. '{"text":"Hi","emotion":"sad"}'
                             or '{"tool":"web_search","args":{"query":"x"}}' or '{"error":"boom"}'
  prompt                     --mock only: the last prompt the brain sent
  log [lines]                the app's log`;

const STATE = path.join(RUNS, "cli.json");
const [cmd, ...args] = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && !!args.splice(i, 1);
};
const option = (name, otherwise) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : otherwise;
};
const show = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const state = () => {
  if (!existsSync(STATE)) throw new Error("Nothing is running. Start it with: node harness/cli.mjs start");
  return JSON.parse(readFileSync(STATE, "utf8"));
};
const mock = async (route, body) => {
  const s = state();
  if (!s.mockPid) throw new Error("This needs an instance started with --mock");
  return (await fetch(`http://127.0.0.1:${s.ollama}${route}`, body && { method: "POST", body })).json();
};

function stop() {
  if (!existsSync(STATE)) return;
  const s = state();
  kill(s.pid);
  if (s.mockPid) {
    try {
      process.kill(s.mockPid);
    } catch {
      /* already gone */
    }
  }
  rmSync(STATE);
}

async function main() {
  if (!cmd || cmd === "help") return show(HELP);
  if (cmd === "stop") return stop();
  if (cmd === "next") return show(await mock("/mock/next", args.join(" ")));
  if (cmd === "prompt") {
    const chats = (await mock("/mock/requests")).filter((r) => r.path === "/api/chat" && r.body.stream);
    return show(chats.at(-1)?.body.messages ?? "Nothing sent yet");
  }
  if (cmd === "start") {
    stop();
    if (flag("--build")) build();
    let mockPid, ollamaPort;
    if (flag("--mock")) {
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "mock-ollama.mjs");
      const child = spawn(process.execPath, [file], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
      ollamaPort = Number(await new Promise((ok) => child.stdout.once("data", ok)));
      child.stdout.destroy();
      child.unref();
      mockPid = child.pid;
    }
    let app;
    try {
      app = await App.start("cli", { ollamaPort, detached: true });
    } catch (e) {
      if (mockPid) process.kill(mockPid);
      throw e;
    }
    mkdirSync(RUNS, { recursive: true });
    writeFileSync(STATE, JSON.stringify({ ...app.info, mockPid }));
    show(app.info);
    app.panel.close();
    app.pet.close();
    return;
  }

  const app = await App.attach(state());
  const window = () => app[["panel", "pet"].includes(args[0]) ? args.shift() : "panel"];
  try {
    switch (cmd) {
      case "status":
        show({
          ollama: await app.invoke("get_ollama_status"),
          pause: await app.invoke("get_pause_state"),
          settings: await app.invoke("get_settings"),
          pageErrors: { panel: app.panel.errors, pet: app.pet.errors },
          instance: app.info,
        });
        break;
      case "say": {
        const body = await app.body(option("--as", "phone"));
        const got = await body.say(args.join(" "));
        for (const m of got.filter((m) => m.type === "tool" || m.type === "ask")) show(`(${m.type}) ${m.label ?? m.text}`);
        show(got.at(-1));
        body.close();
        break;
      }
      case "invoke":
        show((await app.invoke(args[0], args[1] ? JSON.parse(args[1]) : {})) ?? "ok");
        break;
      case "settings":
        show(await app.configure(JSON.parse(args.join(" "))));
        break;
      case "text":
        show(await window().text());
        break;
      case "shot": {
        const w = window();
        show(await w.screenshot(args[0] ?? path.join(RUNS, "shot.png")));
        break;
      }
      case "tab":
        await app.tab(args[0]);
        break;
      case "eval": {
        const w = window();
        show((await w.eval(args.join(" "))) ?? "undefined");
        break;
      }
      case "sql":
        show(app.sql(args.join(" ")));
        break;
      case "log":
        show(app.log(Number(args[0]) || 40));
        break;
      default:
        throw new Error(`Unknown command "${cmd}"\n\n${HELP}`);
    }
  } finally {
    app.panel.close();
    app.pet.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
