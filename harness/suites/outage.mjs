// Ollama going away and coming back. The watchdog checks every 15s and gives up after two misses.
import { until } from "../app.mjs";

export default async function ({ app, mock, test, assert }) {
  const phone = await app.body("phone");
  const pill = (text, ms) => until(`"${text}"`, async () => (await app.panel.text(".pills")).includes(text), ms);

  await test("the panel shows Ollama going down and coming back, and chat works again", async () => {
    mock.down = true;
    assert.equal((await phone.say("anyone?")).at(-1).emotion, "sad");
    await pill("Ollama failed", 45000);
    mock.down = false;
    await pill("Ollama ready", 30000);
    mock.next({ text: "Recovered" });
    assert.equal((await phone.say("there?")).at(-1).text, "Recovered");
  });
}
