// The chat loop: panel, pet and bodies all see the same conversation.
import { until } from "../app.mjs";

const tokens = (msgs) => msgs.filter((m) => m.type === "token").map((m) => m.text).join("");

export default async function ({ app, mock, test, assert }) {
  const phone = await app.body("phone");
  const esp32 = await app.body("esp32");

  await test("typing in the panel gets a reply in the panel and the pet", async () => {
    mock.next({ text: "Hey, good to see you!", emotion: "excited" });
    await app.panel.type(".chat-bar input", "hello from the panel");
    await app.panel.click(".chat-bar button", "Send");
    await until("the reply in the panel", async () => (await app.panel.text(".chat-log")).includes("Hey, good to see you!"));
    // The mood label comes with the finished reply, just after the streamed text
    await until("the mood label", async () => (await app.panel.text(".chat-log")).includes("excited"));
    assert.match(await app.panel.text(".chat-log"), /hello from the panel/);
    await until("the pet's bubble", async () => (await app.pet.text(".bubble")) === "Hey, good to see you!");
  });

  await test("a body's message is answered on every body, in protocol order", async () => {
    mock.next({ text: "Sure, I'm listening. What's up?", emotion: "thinking" });
    const from = esp32.messages.length;
    const got = await phone.say("can we talk?");
    assert.deepEqual([...new Set(got.map((m) => m.type))], ["user", "thinking", "token", "reply"]);
    assert.deepEqual(got[0], { type: "user", text: "can we talk?", source: "phone" });
    assert.deepEqual(got.at(-1), { type: "reply", emotion: "thinking", text: "Sure, I'm listening. What's up?" });
    await esp32.wait("reply", from);
    assert.deepEqual(esp32.messages.slice(from), got);
  });

  await test("the emotion tag never shows while streaming", async () => {
    mock.next({ text: "One [two] three", emotion: "sad" });
    const got = await phone.say("tag check");
    assert.equal(tokens(got).trim(), "One [two] three");
    assert.equal(got.at(-1).emotion, "sad");
  });

  await test("garbled tags (what qwen2.5:3b really writes) don't show either", async () => {
    mock.next({ raw: "Congrats! [happy: happy] When do you start? [emotion: excited:]" });
    const got = await phone.say("I got the job");
    assert.deepEqual(got.at(-1), { type: "reply", emotion: "excited", text: "Congrats! When do you start?" });
    assert.equal(tokens(got).trim(), "Congrats! When do you start?");
  });

  await test("replies without a usable tag still work", async () => {
    mock.next({ raw: "No tag at all" }, { raw: "Short form [happy]" });
    assert.deepEqual((await phone.say("a")).at(-1), { type: "reply", emotion: "neutral", text: "No tag at all" });
    assert.deepEqual((await phone.say("b")).at(-1), { type: "reply", emotion: "happy", text: "Short form" });
  });

  await test("two people talking at once get answered one at a time", async () => {
    mock.next({ text: "First answer", delay: 30 }, { text: "Second answer", delay: 5 });
    const from = phone.messages.length;
    phone.send({ text: "first" });
    await phone.wait("thinking", from);
    esp32.send({ text: "second" });
    await until("both replies", () => phone.messages.slice(from).filter((m) => m.type === "reply").length === 2);
    const order = phone.messages.slice(from).filter((m) => ["user", "reply"].includes(m.type)).map((m) => m.text);
    assert.deepEqual(order, ["first", "First answer", "second", "Second answer"]);
  });

  await test("junk from a body is ignored", async () => {
    for (const junk of ["not json", "[]", '{"type":"nope"}', '{"text":"   "}']) phone.ws.send(junk);
    mock.next({ text: "Still here" });
    assert.equal((await phone.say("alive?")).at(-1).text, "Still here");
  });

  await test("a model failure ends the wait and shows the reason in the panel", async () => {
    mock.next({ error: "llama runner process has terminated" });
    const got = await phone.say("break please");
    assert.equal(got.at(-1).emotion, "sad");
    await until("the error", async () => (await app.panel.text(".error"))?.includes("llama runner process has terminated"));
    mock.next({ text: "Back to normal" });
    assert.equal((await phone.say("again")).at(-1).text, "Back to normal");
  });

  await test("a missing model says how to get it", async () => {
    mock.next({ error: "model 'qwen2.5:3b' not found", status: 404 });
    await phone.say("hello?");
    await until("the hint", async () => (await app.panel.text(".error"))?.includes("Model tab"));
  });

  await test("an empty reply is retried once, then counts as a failure, not a blank bubble", async () => {
    mock.next({ raw: "" }, { text: "Second try" });
    assert.equal((await phone.say("hm?")).at(-1).text, "Second try");
    for (const raw of ["  ", "[emotion: happy]"]) {
      mock.next({ raw }, { raw });
      assert.equal((await phone.say("say nothing")).at(-1).text, "Sorry, I couldn't think of a reply.");
    }
  });

  await test("pausing answers without the model; resuming brings it back", async () => {
    await app.invoke("set_paused", { paused: true });
    const before = mock.chats.length;
    assert.match((await phone.say("hello?")).at(-1).text, /paused/);
    assert.equal(mock.chats.length, before);
    await until("the paused pill", async () => (await app.panel.text(".pills")).includes("paused"));
    await until("the model to unload", () => mock.requests.some((r) => r.path === "/api/generate" && r.body.keep_alive === 0));
    await app.invoke("set_paused", { paused: false });
    mock.next({ text: "I'm back" });
    assert.equal((await phone.say("hello?")).at(-1).text, "I'm back");
  });

  await test("every tab opens", async () => {
    for (const t of ["Persona", "Memory", "Voice", "Model", "Activity", "Bodies", "System", "Chat"]) {
      await app.tab(t);
      assert.ok((await app.panel.text("main")).trim().length > 20, `${t} tab is empty`);
    }
  });

  await test("history is saved, and Clear (clicked twice) empties it", async () => {
    const saved = await app.invoke("get_history");
    assert.ok(saved.some((m) => m.text === "Hey, good to see you!" && m.emotion === "excited"));
    await app.panel.click(".chat-bar button", "Clear");
    await app.panel.click(".chat-bar button", "Sure?");
    await until("an empty history", async () => (await app.invoke("get_history")).length === 0);
    assert.match(await app.panel.text(".chat-log"), /Say hi/);
  });
}
