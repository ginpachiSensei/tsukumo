# Test harness

Runs the **real app** and checks it from the outside: the Rust backend, both windows, the
WebSocket, the phone page and, if you want, the real model. It's made for coding agents, but
works the same by hand. Windows only (it drives WebView2), Node 22.13 or newer, nothing to install.

Everything happens in a *test instance* ([instance.rs](../src-tauri/src/instance.rs)): its own
empty database, logs, ports and off-screen windows. It can run while you use the real app, and
it never sees your chats or memories.

## Which one to run

| Command | What it answers | Time |
|---|---|---|
| `cd src-tauri && cargo test` | Do the parsers, guards and storage work? | seconds |
| `npm run test:app` | Does the app work around the model? Same result every time. | ~45 s |
| `npm run test:live` | Does the companion answer properly, with the real model? | 1-2 min |

After changing code, add `-- --build`: the harness tests the last build, not your source files.

```sh
npm run test:app -- --build          # rebuild, then every suite
npm run test:app -- chat phone       # only these suites
npm run test:live -- --repeat 5      # a pass rate, for judging a prompt or model change
npm run test:live -- memory weather  # only scenarios whose name contains one of these
npm run test:live -- --model qwen2.5:1.5b
```

**`test:app`** ([suites/](suites/)) replaces Ollama with a scripted stand-in
([mock-ollama.mjs](mock-ollama.mjs)), so a test decides what "the model" says, garbled tags and
crashes included, and can read the exact prompt the brain sent. Suites run side by side. A
failure prints the reason, screenshots of both windows and the end of the app's log.

**`test:live`** ([live.mjs](live.mjs)) uses the bundled Ollama and the model you've downloaded.
Models are random: one miss isn't a bug, a low rate is. Every reply is also held to fixed rules
(no emotion tag showing, no emoji, ...); those are listed but don't fail the run. Read the
conversations file it prints before calling the companion's behaviour good, because code can't
judge tone. The weather scenario goes online, and the model may look other things up too.

## Poking at it by hand

```sh
node harness/cli.mjs start --mock        # or without --mock, for the real model
node harness/cli.mjs say "hello there"
node harness/cli.mjs shot panel panel.png
node harness/cli.mjs invoke list_facts
node harness/cli.mjs next '{"text":"Oh no","emotion":"sad"}'   # script the next reply (--mock)
node harness/cli.mjs prompt              # what the brain last sent the model (--mock)
node harness/cli.mjs log
node harness/cli.mjs stop
```

`node harness/cli.mjs` lists every command. Use Git Bash for the ones that take JSON, since
PowerShell 5 eats the quotes. Always `stop` when you're done.

## Adding a test

Put it in the suite it belongs to, or add `suites/<name>.mjs` (it's picked up by itself, and gets
its own app). `app`, `mock`, `test` and `assert` are passed in:

```js
await test("what should be true", async () => {
  mock.next({ text: "Hi!", emotion: "happy" });
  assert.equal((await phone.say("hello")).at(-1).text, "Hi!");
});
```

Wait with `until("what", check)`, never a fixed sleep. For states that take too long to reach
(a reminder coming due), write them into the instance's database with `app.sql`.

## Not covered

- The microphone, push-to-talk key, tray, autostart, mDNS and pairing codes from another device:
  a test instance leaves these off, or they need real hardware.
- Screen awareness, auto-pause and speaking first are off by default, since they depend on what's
  open on the PC. Turn them on with `settings` to try them.
- The ESP32 firmware (use Wokwi). Its GIF downloads are checked.
