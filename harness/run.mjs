#!/usr/bin/env node
// Runs test suites against the real app. Each suite gets its own instance (own
// ports and database), so they run side by side.
//
//   node harness/run.mjs              every scripted suite (no model needed)
//   node harness/run.mjs chat phone   only these
//   node harness/run.mjs --build      rebuild the app first (do this after changing code)

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { App, build, ROOT, RUNS } from "./app.mjs";
import { MockOllama } from "./mock-ollama.mjs";

const args = process.argv.slice(2);
const dir = path.join(ROOT, "harness", "suites");
const all = readdirSync(dir).map((f) => path.basename(f, ".mjs"));
const names = args.filter((a) => !a.startsWith("--"));
for (const n of names) if (!all.includes(n)) throw new Error(`No suite "${n}". There are: ${all.join(", ")}`);

async function runSuite(name) {
  const results = [];
  const suite = await import(pathToFileURL(path.join(dir, `${name}.mjs`)));
  const mock = await MockOllama.start();
  let app;
  const test = async (title, fn) => {
    const started = Date.now();
    mock.queue = [];
    try {
      await fn();
      results.push({ title, ok: true, ms: Date.now() - started });
    } catch (e) {
      const shots = [];
      for (const w of ["panel", "pet"]) {
        const file = path.join(RUNS, `failed-${name}-${results.length + 1}-${w}.png`);
        await app[w].screenshot(file).then((f) => shots.push(f), () => {});
      }
      results.push({ title, ok: false, ms: Date.now() - started, error: e.message, shots, log: app.log(12) });
    }
  };
  try {
    app = await App.start(`suite-${name}`, { ollamaPort: mock.port, settings: suite.settings });
    await suite.default({ app, mock, test, assert });
    await test("no errors in either window", () => {
      assert.deepEqual({ panel: app.panel.errors, pet: app.pet.errors }, { panel: [], pet: [] });
    });
  } catch (e) {
    results.push({ title: "(suite)", ok: false, ms: 0, error: e.stack, shots: [], log: "" });
  } finally {
    app?.stop();
    mock.stop();
  }
  return { name, results };
}

if (args.includes("--build")) build();
const started = Date.now();
const suites = await Promise.all((names.length ? names : all).map(runSuite));

let failed = 0;
for (const { name, results } of suites) {
  console.log(`\n${name}`);
  for (const r of results) {
    console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.title} (${r.ms} ms)`);
    if (r.ok) continue;
    failed++;
    console.log(`       ${r.error.replaceAll("\n", "\n       ")}`);
    for (const s of r.shots) console.log(`       screenshot: ${s}`);
    if (r.log) console.log(`       log:\n         ${r.log.replaceAll("\n", "\n         ")}`);
  }
}
const total = suites.reduce((n, s) => n + s.results.length, 0);
console.log(`\n${total - failed}/${total} passed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
