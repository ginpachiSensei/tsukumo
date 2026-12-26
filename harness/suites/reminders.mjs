// Reminders coming due. The app checks every 20s, so each test waits for one check.
import { until } from "../app.mjs";

export default async function ({ app, mock, test, assert }) {
  const phone = await app.body("phone");
  const due = (text) =>
    app.sql("INSERT INTO reminders (due_ts, text, created) VALUES (?, ?, ?)", Date.now() - 1000, text, Date.now());
  const spoken = (word) =>
    until(`the ${word} reminder`, () => phone.messages.find((m) => m.type === "reply" && m.text.includes(word)), 30000);

  await test("due reminders are spoken once; if the model talks around one, it's said plainly", async () => {
    mock.next({ text: "Time to water the plants!", emotion: "excited" }, { text: "Sure, all good!" });
    due("plants");
    due("laundry");
    assert.equal((await spoken("plants")).text, "Time to water the plants!");
    assert.equal((await spoken("laundry")).text, "Hey, reminder: laundry!");
    assert.deepEqual(await app.invoke("list_reminders"), []);
  });

  await test("while paused they're said without the model", async () => {
    await app.invoke("set_paused", { paused: true });
    const before = mock.chats.length;
    due("medicine");
    assert.equal((await spoken("medicine")).text, "Hey, reminder: medicine!");
    assert.equal(mock.chats.length, before);
    const own = (await app.invoke("get_history")).filter((m) => m.source === "proactive");
    assert.equal(own.length, 3, "each reminder should be said exactly once");
  });
}
