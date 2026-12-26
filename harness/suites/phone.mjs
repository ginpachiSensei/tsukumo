// The phone page, in a headless Edge, plus what the page server serves.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Page, until } from "../app.mjs";

async function openPage(url, profile) {
  const exe = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .map((d) => path.join(d ?? "", "Microsoft/Edge/Application/msedge.exe"))
    .find(existsSync);
  if (!exe) throw new Error("Microsoft Edge isn't installed");
  const child = spawn(exe, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=800,400", url,
  ], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  const port = await until("Edge to start", () => existsSync(portFile) && readFileSync(portFile, "utf8").split("\n")[0], 20000);
  const page = await Page.connect(port, /127\.0\.0\.1/);
  return { page, close: () => { page.close(); spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]); } };
}

export default async function ({ app, mock, test, assert }) {
  const base = `http://127.0.0.1:${app.info.http}`;
  const { page, close } = await openPage(`${base}/?ws=ws://127.0.0.1:${app.info.ws}`, path.join(app.info.dir, "edge"));
  try {
    await test("the page connects and shows a GIF", async () => {
      await until("linked", async () => (await page.text("#status")) === "linked");
      await until("the GIF", () => page.eval(`document.querySelector("#gif").naturalWidth > 0`));
    });

    await test("typing gets a reply with its emotion", async () => {
      mock.next({ text: "Hi, phone!", emotion: "excited" });
      await page.type("#input", "hello from the phone", { enter: true });
      await until("the reply", async () => (await page.text("#text")) === "Hi, phone!");
      assert.equal((await page.text("#emotion")).toLowerCase(), "excited");
      const [mine] = await app.invoke("get_history");
      assert.deepEqual([mine.text, mine.source], ["hello from the phone", "phone"]);
    });

    await test("it shows what's said elsewhere", async () => {
      mock.next({ text: "Said in the panel" });
      await app.invoke("send_chat_message", { text: "hi" });
      await until("the reply", async () => (await page.text("#text")) === "Said in the panel");
    });

    await test("the Yes button answers a question", async () => {
      await app.configure({ askBeforeLookup: true });
      mock.next({ tool: "fetch_page", args: { url: "http://localhost/" } }, { text: "Asked nicely" });
      await page.type("#input", "look it up", { enter: true });
      await until("the buttons", () => page.eval(`!document.querySelector("#ask").hidden`));
      await page.click("#ask-yes");
      await until("the reply", async () => (await page.text("#text")) === "Asked nicely");
      assert.equal(await page.eval(`document.querySelector("#ask").hidden`), true);
    });

    await test("the ESP32's GIF list matches what it can download", async () => {
      const { files } = await (await fetch(`${base}/esp32/manifest.json`)).json();
      const all = Object.entries(files);
      assert.ok(all.length > 0);
      await Promise.all(all.map(async ([name, { size }]) => {
        const gif = await (await fetch(`${base}/esp32/gifs/${name}`)).arrayBuffer();
        assert.equal(gif.byteLength, size, name);
      }));
    });

    await test("no errors on the page", () => assert.deepEqual(page.errors, []));
  } finally {
    close();
  }
}
