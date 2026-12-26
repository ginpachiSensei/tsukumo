// What the brain does around the model: the prompt, memory, reminders and tools.
import { until } from "../app.mjs";

export default async function ({ app, mock, test, assert }) {
  const phone = await app.body("phone");
  const system = () => mock.chats.at(-1).messages[0].content;
  const facts = async () => (await app.invoke("list_facts")).map((f) => f.text);
  const reminders = () => app.invoke("list_reminders");
  const minutesAway = (r) => ((r.dueTs ?? r.due_ts) - Date.now()) / 60000;

  await test("persona settings and the date reach the prompt", async () => {
    await app.configure({ companionName: "Rin", userName: "Sam", replyLength: "short" });
    await phone.say("hi");
    assert.match(system(), /You are Rin/);
    assert.match(system(), /The user's name is Sam/);
    assert.match(system(), /1-2 short sentences/);
    assert.ok(system().includes(String(new Date().getFullYear())));
  });

  await test("earlier messages are sent, with their emotion tags", async () => {
    mock.next({ text: "Teal is lovely", emotion: "happy" });
    await phone.say("my favourite colour is teal");
    await phone.say("what did I say?");
    const sent = mock.chats.at(-1).messages;
    assert.ok(sent.some((m) => m.role === "user" && m.content === "my favourite colour is teal"));
    assert.ok(sent.some((m) => m.role === "assistant" && m.content === "Teal is lovely\n[emotion: happy]"));
    assert.equal(sent.at(-1).content, "what did I say?");
  });

  await test("bad settings are refused", async () => {
    await assert.rejects(app.configure({ quietStart: "late" }), /Quiet hours need times/);
    await assert.rejects(app.configure({ model: " " }), /Pick a model/);
  });

  await test("'remember that' is saved, and survives clearing the chat", async () => {
    await phone.say("remember that my sister is called Priya");
    assert.match(system(), /You just saved this/);
    assert.ok((await facts()).some((f) => f.includes("sister is called Priya")));
    await app.invoke("clear_history");
    await phone.say("who is my sister?");
    assert.match(system(), /Things you remember about Sam[\s\S]*Priya/);
  });

  await test("'forget' removes that memory only", async () => {
    await phone.say("remember that I like mango juice");
    await phone.say("forget about mango juice");
    assert.match(system(), /You just deleted this memory/);
    const left = await facts();
    assert.ok(!left.some((f) => f.includes("mango")) && left.some((f) => f.includes("Priya")), left.join("; "));
  });

  await test("forgetting something unknown deletes nothing", async () => {
    const before = await facts();
    await phone.say("forget about my submarine");
    assert.match(system(), /no memory matched/);
    assert.deepEqual(await facts(), before);
  });

  await test("facts are learned in the background every 4 messages", async () => {
    await app.configure({ memoryLearning: true });
    mock.facts = ["The user plays the violin on weekends."];
    for (const t of ["one", "two", "three", "four"]) await phone.say(t);
    await until("the learned fact", async () => (await facts()).some((f) => f.includes("violin")));
    await app.configure({ memoryLearning: false });
  });

  await test("'remind me in 20 minutes' sets a reminder without the model", async () => {
    await phone.say("remind me in 20 minutes to stretch");
    const [r] = await reminders();
    assert.equal(r.text, "stretch");
    assert.ok(Math.abs(minutesAway(r) - 20) < 1, JSON.stringify(r));
    assert.match(system(), /You just set a reminder/);
    await app.invoke("delete_reminder", { id: r.id });
  });

  await test("a saved reminder is confirmed even if the model says nothing", async () => {
    mock.next({ raw: "" }, { raw: "" });
    assert.match((await phone.say("remind me in 20 minutes to stretch")).at(-1).text, /^Okay, reminder set for .*: stretch\.$/);
    const [r] = await reminders();
    await app.invoke("delete_reminder", { id: r.id });
  });

  await test("the model can set one with its tool", async () => {
    mock.next({ tool: "set_reminder", args: { text: "call mom", in_minutes: 45 } }, { text: "Done, set for 99:99!" });
    // The model gave a wrong time, so the app confirms it itself
    assert.match((await phone.say("nudge me about mom in 45")).at(-1).text, /^Okay, reminder set for .*: call mom\.$/)
    const [r] = await reminders();
    assert.equal(r.text, "call mom");
    assert.ok(Math.abs(minutesAway(r) - 45) < 1);
    const result = mock.chats.at(-1).messages.at(-1);
    assert.deepEqual([result.role, result.tool_name], ["tool", "set_reminder"]);
    await app.invoke("delete_reminder", { id: r.id });
  });

  // Aimed at localhost, which the guard refuses, so no test here goes online
  const lookup = { tool: "fetch_page", args: { url: `http://127.0.0.1:${app.info.http}/` } };

  await test("a lookup is announced, and can't reach this PC", async () => {
    mock.next(lookup, { text: "Couldn't open it" });
    const got = await phone.say("read that page");
    assert.equal(got.find((m) => m.type === "tool").label, "reading 127.0.0.1");
    assert.match(mock.chats.at(-1).messages.at(-1).content, /lookup failed/);
  });

  await test("after 3 rounds of tools the model has to answer", async () => {
    mock.next(lookup, lookup, lookup, { text: "Fine, I'll answer" });
    const before = mock.chats.length;
    assert.equal((await phone.say("keep looking")).at(-1).text, "Fine, I'll answer");
    const calls = mock.chats.slice(before);
    assert.deepEqual(calls.map((c) => !!c.tools), [true, true, true, false]);
  });

  await test("ask first: no means no lookup", async () => {
    await app.configure({ askBeforeLookup: true });
    mock.next(lookup, { text: "Okay, I won't" });
    const from = phone.messages.length;
    phone.send({ text: "look it up" });
    const ask = await phone.wait("ask", from);
    await until("the question in the panel", async () => (await app.panel.text("main")).includes(ask.text));
    await until("the question on the pet", async () => (await app.pet.text(".bubble"))?.includes(ask.text));
    phone.send({ type: "answer", id: ask.id, yes: false });
    await phone.wait("reply", from);
    assert.ok(!phone.messages.slice(from).some((m) => m.type === "tool"));
    assert.match(mock.chats.at(-1).messages.at(-1).content, /said not to look this up/);
  });

  await test("ask first: the pet's Yes button allows it", async () => {
    mock.next(lookup, { text: "Looked" });
    const from = phone.messages.length;
    phone.send({ text: "look it up now" });
    await phone.wait("ask", from);
    await until("the button", () => app.pet.click(".ask-buttons button", "Yes").then(() => true));
    await phone.wait("tool", from);
    await phone.wait("reply", from);
    await app.configure({ askBeforeLookup: false });
  });

  await test("with internet off, only the reminder tool is offered", async () => {
    await app.configure({ internetAccess: false });
    await phone.say("any news?");
    assert.deepEqual(mock.chats.at(-1).tools.map((t) => t.function.name), ["set_reminder"]);
    assert.match(system(), /no internet access/);
    await app.configure({ internetAccess: true });
  });

  // Last: the app remembers this about the model until it restarts
  await test("a model without tool support gets plain chat", async () => {
    mock.next({ error: "registry.ollama.ai/library/x does not support tools", status: 400 }, { text: "Plain answer" });
    assert.equal((await phone.say("hello")).at(-1).text, "Plain answer");
    await phone.say("again");
    assert.equal(mock.chats.at(-1).tools, undefined);
  });
}
