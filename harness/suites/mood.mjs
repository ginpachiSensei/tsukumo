// The pet's animation follows what's going on: each state shows the GIF the manifest names for it.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, RUNS, until } from "../app.mjs";

export default async function ({ app, mock, test, assert }) {
  const phone = await app.body("phone");
  // Private art in gifs/local/ wins over the committed manifest, like in the app
  const file = ["local/manifest.json", "manifest.json"].map((f) => path.join(ROOT, "gifs", f)).find(existsSync);
  const { states } = JSON.parse(readFileSync(file, "utf8"));
  const shows = (state) =>
    until(`the ${state} GIF`, () => app.pet.eval(`(() => {
      const i = document.querySelector(".figure img");
      return i.src.endsWith(${JSON.stringify("/" + states[state])}) && i.complete && i.naturalWidth > 0;
    })()`), 5000);

  await test("the mic button says why it can't listen", async () => {
    await app.pet.eval(`(() => { const b = document.querySelector('button[title="Hold to talk"]');
      b.setPointerCapture = () => {};
      b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 })); })()`);
    await until("the reason", async () => (await app.pet.text(".bubble"))?.includes("Voice input is off"));
  });

  await test("idle at first", () => shows("idle"));

  for (const emotion of ["happy", "sad", "excited", "thinking", "neutral"]) {
    await test(`a ${emotion} reply looks ${emotion}`, async () => {
      mock.next({ text: `Feeling ${emotion}`, emotion });
      await phone.say("how do you feel?");
      await shows(emotion);
      await app.pet.screenshot(path.join(RUNS, `mood-${emotion}.png`));
    });
  }

  await test("it thinks, then talks while the reply streams", async () => {
    mock.next({ text: "A fairly long answer that takes a moment to say", delay: 150 });
    const reply = phone.say("tell me something");
    await shows("talking");
    await reply;
  });

  // Without its own art, searching looks like thinking and there is no change to see
  if (states.searching) await test("a lookup shows searching", async () => {
    mock.next({ tool: "fetch_page", args: { url: "http://localhost/" } }, { text: "Couldn't", delay: 1 });
    // The lookup is refused at once, so watch for the change instead of polling for it
    await app.pet.eval(`(() => { const i = document.querySelector(".figure img"); window.seen = [];
      new MutationObserver(() => window.seen.push(i.src)).observe(i, { attributes: true }); })()`);
    await phone.say("look it up");
    const seen = await app.pet.eval("window.seen");
    assert.ok(seen.some((s) => s.endsWith(states.searching)), seen.join("\n"));
  });
}
