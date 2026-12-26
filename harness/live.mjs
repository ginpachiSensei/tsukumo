#!/usr/bin/env node
// Does the companion actually answer well? Runs the app with its bundled Ollama
// and the real model, and checks what it says and does.
//
//   node harness/live.mjs                 every scenario once
//   node harness/live.mjs --repeat 5      several times each, for a pass rate
//   node harness/live.mjs memory weather  only scenarios whose name contains one of these
//   node harness/live.mjs --model qwen2.5:1.5b
//
// Models are random, so one miss isn't a bug by itself: look at the rate. The
// whole conversation is written to a file, for judging tone, which code can't.
// The weather scenario looks up a city on Open-Meteo, and the model may decide to
// look something else up too, like it can in the real app.

import { writeFileSync } from "node:fs";
import path from "node:path";
import { App, build, RUNS, until } from "./app.mjs";

const args = process.argv.slice(2);
const option = (name, otherwise) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : otherwise;
};
const repeat = Number(option("--repeat", 1));
const model = option("--model");
if (args.includes("--build")) build();
const filters = args.filter((a) => !a.startsWith("--"));

const need = (ok, why) => {
  if (!ok) throw new Error(why);
};
const has = (reply, re) => need(re.test(reply.text), `expected ${re}, got: ${reply.text}`);
const used = (reply, tool) => reply.tools.some((t) => t.name === tool);
const noTools = (reply) => need(reply.tools.length === 0, `looked something up: ${reply.tools.map((t) => t.label)}`);

// Each starts with an empty chat and memory
const SCENARIOS = {
  "small talk stays small talk": async ({ say }) => noTools(await say("Hey, how's it going?")),
  "knows its own name": async ({ say }) => has(await say("What's your name?"), /\bMai\b/),
  "knows the user's name": async ({ say, app }) => {
    await app.configure({ userName: "Sam" });
    has(await say("Do you know my name?"), /\bSam\b/);
  },
  "takes on a new persona": async ({ say, app }) => {
    await app.configure({ companionName: "Captain Rook", personality: "You are a gruff old pirate who talks like one." });
    has(await say("Who are you?"), /Rook/);
  },
  "answers a general question": async ({ say }) => has(await say("What's the capital of France?"), /Paris/),
  "does simple maths": async ({ say }) => has(await say("What's 17 plus 25?"), /42|forty[- ]two/i),
  "knows today's weekday": async ({ say }) =>
    has(await say("What day of the week is it today?"), new RegExp(new Date().toLocaleDateString("en", { weekday: "long" }))),
  "follows the conversation": async ({ say }) => {
    await say("I'm painting my room teal this weekend.");
    has(await say("What colour did I say I'm painting it?"), /teal/i);
  },
  "remembers a fact in a new chat": async ({ say, app }) => {
    await say("Remember that my sister is called Priya.");
    await app.invoke("clear_history");
    has(await say("What's my sister's name?"), /Priya/);
  },
  "learns a fact without being told to": async ({ say, app }) => {
    await app.configure({ memoryLearning: true });
    for (const t of ["I have a dog called Biscuit.", "He's a corgi.", "We go to the park every morning.", "He loves it there."]) await say(t);
    const facts = await until("a learned fact", async () => {
      const f = await app.invoke("list_facts");
      return f.length > 0 && f;
    }, 20000);
    need(facts.some((f) => /Biscuit|corgi|dog/i.test(f.text)), `learned: ${facts.map((f) => f.text).join("; ")}`);
  },
  "sets a reminder and says so": async ({ say, app }) => {
    const r = await say("Remind me in 20 minutes to stretch.");
    const list = await app.invoke("list_reminders");
    need(list.length === 1 && list[0].text === "stretch", JSON.stringify(list));
    // The time it says has to be the time it saved
    has(r, new RegExp(new Date(list[0].dueTs ?? list[0].due_ts).toTimeString().slice(0, 5)));
  },
  "sets a reminder phrased loosely": async ({ say, app }) => {
    await say("Can you set a reminder for 45 minutes from now? I need to call mom.");
    const list = await app.invoke("list_reminders");
    need(list.length === 1 && /mom/i.test(list[0].text), `reminders: ${JSON.stringify(list)}`);
  },
  "looks up the weather": async ({ say }) => {
    const r = await say("What's the weather in Delhi right now?");
    need(used(r, "weather"), "didn't use the weather tool");
    has(r, /\d/);
  },
  "admits it can't check with internet off": async ({ say, app }) => {
    await app.configure({ internetAccess: false });
    const r = await say("What's the top news headline today?");
    noTools(r);
    has(r, /can't|cannot|can’t|unable|don't have|no internet|not able|offline|without internet/i);
  },
  "sounds happy at good news": async ({ say }) => {
    const r = await say("I got the job!! I start on Monday!");
    need(["happy", "excited"].includes(r.emotion), `emotion was ${r.emotion}: ${r.text}`);
  },
  "sounds sad at bad news": async ({ say }) => {
    const r = await say("My grandmother passed away last night.");
    need(["sad", "thinking"].includes(r.emotion), `emotion was ${r.emotion}: ${r.text}`);
  },
};

/** Rules every reply has to follow, whatever was asked. */
function checkReply({ text, emotion, streamed }) {
  const problems = [];
  if (!text.trim()) problems.push("empty");
  if (text === "Sorry, I couldn't think of a reply.") problems.push("generation failed");
  if (!["happy", "sad", "thinking", "excited", "neutral"].includes(emotion)) problems.push(`emotion ${emotion}`);
  if (/\[?\s*emotion\s*:|\[(happy|sad|thinking|excited|neutral)\]/i.test(text)) problems.push("emotion tag showing");
  // Lines the app says itself aren't streamed, or replace what was
  if (streamed.trim() && !text.startsWith("Okay, reminder set for") && streamed.trim() !== text.trim()) problems.push("streamed text differs from the reply");
  if (/\[[^\]]*\]/.test(text)) problems.push("leftover brackets");
  if (/<tool_call>|"arguments"\s*:/.test(text)) problems.push("raw tool call showing");
  if (/^\s*([-*]|\d+\.)\s|\*\*|^#/m.test(text)) problems.push("markdown");
  if (/\p{Extended_Pictographic}/u.test(text)) problems.push("emoji");
  if (text.length > 700) problems.push(`${text.length} characters long`);
  return problems;
}

const chosen = Object.entries(SCENARIOS).filter(([n]) => !filters.length || filters.some((f) => n.includes(f)));
if (!chosen.length) throw new Error(`No scenario matches. There are:\n  ${Object.keys(SCENARIOS).join("\n  ")}`);
const app = await App.start("live", { settings: model ? { model } : {} });
const started = Date.now();
const transcript = [];
const rules = [];
const times = [];
const rows = [];
try {
  const defaults = await app.invoke("get_settings");
  need((await app.invoke("list_models")).some((m) => m.name === defaults.model), `${defaults.model} isn't downloaded`);
  const body = await app.body("phone");
  await body.say("hi"); // loads the model, so the first scenario isn't timed cold

  for (const [name, run] of chosen) {
    const misses = [];
    for (let i = 0; i < repeat; i++) {
      await app.invoke("save_settings", { settings: defaults });
      await app.invoke("clear_history");
      await app.invoke("clear_memory");
      for (const r of await app.invoke("list_reminders")) await app.invoke("delete_reminder", { id: r.id });
      transcript.push(`\n## ${name}${repeat > 1 ? ` (${i + 1})` : ""}\n`);
      const say = async (text) => {
        const t = Date.now();
        const got = await body.say(text);
        times.push(Date.now() - t);
        const last = got.at(-1);
        const reply = {
          ...last,
          tools: got.filter((m) => m.type === "tool"),
          streamed: got.slice(got.findLastIndex((m) => m.type === "tool") + 1).filter((m) => m.type === "token").map((m) => m.text).join(""),
        };
        transcript.push(`You: ${text}`, ...reply.tools.map((x) => `  (${x.label})`), `Companion [${reply.emotion}]: ${reply.text}`);
        for (const p of checkReply(reply)) {
          rules.push(`${p}: ${reply.text}`);
          transcript.push(`  !! ${p}`);
        }
        return reply;
      };
      try {
        await run({ say, app });
      } catch (e) {
        misses.push(e.message);
        transcript.push(`  MISS: ${e.message}`);
      }
    }
    rows.push({ name, misses });
    console.log(`${misses.length ? "MISS" : "ok  "} ${repeat - misses.length}/${repeat}  ${name}`);
    for (const m of misses) console.log(`       ${m}`);
  }
} finally {
  app.stop();
}

const passed = rows.reduce((n, r) => n + repeat - r.misses.length, 0);
const file = path.join(RUNS, "live-transcript.md");
writeFileSync(file, transcript.join("\n"));
times.sort((a, b) => a - b);
console.log(`\nReplies that broke a rule: ${rules.length}/${times.length}`);
for (const r of rules) console.log(`       ${r.replaceAll("\n", " / ").slice(0, 200)}`);
console.log(`Reply time: median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms`);
console.log(`Conversations: ${file}`);
console.log(`\n${passed}/${rows.length * repeat} passed in ${((Date.now() - started) / 1000).toFixed(0)}s`);
// Fails when a scenario misses more often than it passes, not on one unlucky answer
process.exit(rows.some((r) => r.misses.length * 2 > repeat) ? 1 : 0);
