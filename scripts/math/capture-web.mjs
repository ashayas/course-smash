// Captures every question of the demo course "Algorithms and math" in the web app, for the before-and-after gallery:
// the stem with its options, then the verdict after answering. It drives headless Chrome over the DevTools protocol,
// with no dependencies. It only ever talks to local servers started with a demo database (scripts/demo.mjs --math).
//
//   CS_USER=... CS_PW=... node scripts/math/capture-web.mjs --base http://localhost:8801 --keys http://localhost:8803 --out data/gallery/web/after
//
//   --width 390 --height 844 --scale 2   the viewport
//   --wrong 1                            the question to answer wrong, so one wrong verdict is shown (0 for none)
//   --limit 22                           stop after this many questions
//   --no-short                           don't send the short answer (a model grades it, which can be slow)
//   --allow-own-fonts                    add 'self' to font-src in the page's CSP, for a server that doesn't send it yet
//
// It answers with the right option from the answer-key helper (scripts/demo-keys.mjs). It also reports anything that
// makes the page scroll sideways, any formula that scrolls in its own box, and every console error or blocked
// resource, and exits with 1 if the page scrolled sideways or the console had errors.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SAMPLES } from "./samples.mjs";

const arg = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : fallback; };
const base = arg("base", "http://localhost:8801");
const keys = arg("keys", "http://localhost:8803");
const out = resolve(arg("out", "data/gallery/web/after"));
const width = Number(arg("width", 390)), height = Number(arg("height", 844)), scale = Number(arg("scale", 2));
const wrong = Number(arg("wrong", 1)), limit = Number(arg("limit", SAMPLES.length));
const sendShort = !process.argv.includes("--no-short");
const title = arg("title", "Algorithms and math");
const { CS_USER, CS_PW } = process.env;
if (!CS_USER || !CS_PW) { console.error("Set CS_USER and CS_PW to the local demo login."); process.exit(1); }
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base)) { console.error("--base must be a local server."); process.exit(1); }

const chromePath = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = mkdtempSync(join(tmpdir(), "cs-capture-"));
const chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quit = (code) => { chrome.kill(); try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); };

let port;
for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
if (!port) { console.error("Chrome did not start."); quit(1); }
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
let nextId = 0;
const waiting = new Map();
const problems = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) { const [done, fail] = waiting.get(message.id); waiting.delete(message.id); message.error ? fail(new Error(message.error.message)) : done(message.result); return; }
  const p = message.params;
  if (message.method === "Fetch.requestPaused") return void ownFonts(p);
  if (message.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning")) problems.push(`console ${p.type}: ${p.args.map((a) => a.value ?? a.description).join(" ")}`);
  if (message.method === "Runtime.exceptionThrown") problems.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
  if (message.method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.level === "warning")) problems.push(`${p.entry.source} ${p.entry.level}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ""}`);
};
const send = (method, params = {}) => new Promise((done, fail) => { const id = ++nextId; waiting.set(id, [done, fail]); socket.send(JSON.stringify({ id, method, params })); });
const run = async (expression) => {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
};
const until = async (expression, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await run(expression).catch(() => false)) return true;
  throw new Error(`Timed out waiting for ${what}.`);
};

// The rest of the CSP stays as the server sent it, so a blocked style would still show up.
async function ownFonts({ requestId, responseStatusCode, responseHeaders = [] }) {
  if (responseStatusCode >= 300 && responseStatusCode < 400) return send("Fetch.continueRequest", { requestId });
  const { body, base64Encoded } = await send("Fetch.getResponseBody", { requestId });
  const headers = responseHeaders.map((h) => (h.name.toLowerCase() === "content-security-policy" && !/font-src[^;]*'self'/.test(h.value) ? { name: h.name, value: h.value.replace("font-src", "font-src 'self'") } : h));
  await send("Fetch.fulfillRequest", { requestId, responseCode: responseStatusCode, responseHeaders: headers, body: base64Encoded ? body : Buffer.from(body).toString("base64") });
}
if (process.argv.includes("--allow-own-fonts")) await send("Fetch.enable", { patterns: [{ urlPattern: `${base}/*`, resourceType: "Document", requestStage: "Response" }] });
await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: width < 700 });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

/** The reference as a learner would type it: no LaTeX delimiters or commands. */
const asTyped = (text) => text.replace(/\\[()[\]]/g, "").replace(/\\([a-zA-Z]+)/g, "$1");
/** A PNG of the question panel, across the full width of the page. */
async function shot(file) {
  await run("document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))");
  const box = await run(`(() => { const r = document.querySelector(".stage").getBoundingClientRect(); return { top: r.top + scrollY, height: r.height }; })()`);
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: Math.max(0, box.top - 16), width, height: box.height + 32, scale: 1 } });
  writeFileSync(join(out, file), Buffer.from(data, "base64"));
}
/** What is wrong with the layout of this screen, as text. */
const layout = () => run(`(() => {
  const notes = [];
  const page = document.documentElement;
  if (page.scrollWidth > page.clientWidth) {
    const wide = [...document.querySelectorAll("#app *")].filter((el) => el.getBoundingClientRect().right > page.clientWidth + 1 && !el.closest(".math-display, .math-scroll")).slice(0, 3).map((el) => el.tagName.toLowerCase() + "." + el.className);
    notes.push("PAGE SCROLLS SIDEWAYS: " + page.scrollWidth + " > " + page.clientWidth + " " + wide.join(", "));
  }
  for (const base of document.querySelectorAll(".math-inline .katex-html > .katex-base")) {
    const span = base.closest(".math-inline");
    let box = span.parentElement;
    while (getComputedStyle(box).display.startsWith("inline")) box = box.parentElement;
    const style = getComputedStyle(box);
    const right = box.getBoundingClientRect().right - parseFloat(style.paddingRight);
    if (base.getBoundingClientRect().right > right + 1 && !span.classList.contains("math-scroll")) notes.push("FORMULA STICKS OUT of " + box.tagName.toLowerCase() + "." + box.className + " (part " + base.offsetWidth + " wide, room " + (box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) + ")");
  }
  const scrolling = [...document.querySelectorAll(".math-display, .math-scroll")].filter((el) => el.scrollWidth > el.clientWidth + 1).length;
  if (scrolling) notes.push(scrolling + " formula(s) scroll in their own box");
  return notes.join("; ");
})()`);

try {
  mkdirSync(out, { recursive: true });
  await send("Page.navigate", { url: `${base}/login` });
  await until(`!!document.querySelector("#password")`, "the login page");
  await run(`(() => { const set = (id, value) => { document.getElementById(id).value = value; }; set("username", ${JSON.stringify(CS_USER)}); set("password", ${JSON.stringify(CS_PW)}); document.querySelector("form").submit(); })()`);
  await until(`location.pathname === "/" && !!document.querySelector("#app")`, "the app after logging in");
  const courseId = await run(`fetch("/api/courses").then((r) => r.json()).then((data) => { const list = Array.isArray(data) ? data : data.courses; return list.find((c) => c.title === ${JSON.stringify(title)})?.id; })`);
  if (!courseId) throw new Error(`No course called "${title}". Start the server on a database made with scripts/demo.mjs --math.`);
  await run(`location.hash = "#/course/${courseId}"`);

  let sideways = 0;
  for (let n = 1; n <= limit; n++) {
    await until(`!!document.querySelector(".stage .question") && !document.querySelector(".verdict") && /\\b${n} of \\d+/.test(document.querySelector(".stage .eyebrow")?.textContent ?? "")`, `question ${n}`);
    const sample = SAMPLES[n - 1];
    const name = `${String(n).padStart(2, "0")}-${sample.id}`;
    const key = await (await fetch(`${keys}/course?title=${encodeURIComponent(title)}`)).json();
    await shot(`${name}-stem.png`);
    const notes = [await layout()];
    if (key.kind === "mcq") {
      const pick = n === wrong ? (key.index + 1) % 4 : key.index;
      await run(`(() => { const input = document.querySelectorAll(".option input")[${pick}]; input.checked = true; input.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector(".stage form").requestSubmit(); })()`);
    } else if (sendShort) {
      await run(`(() => { document.querySelector("#short").value = ${JSON.stringify(asTyped(key.answer))}; document.querySelector(".stage form").requestSubmit(); })()`);
    } else { console.log(`${name}: stem only (short answer not sent)`); break; }
    try {
      await until(`!!document.querySelector(".verdict")`, `the verdict of question ${n}`, key.kind === "mcq" ? 20000 : 90000);
      await run(`document.activeElement?.blur()`);
      await shot(`${name}-verdict.png`);
      notes.push(await layout());
      if (await run(`!!document.querySelector(".verdict .figure")`)) notes.push("verdict has a drawing");
    } catch (e) {
      console.log(`${name}: no verdict (${e.message})`);
      break;
    }
    const said = notes.filter(Boolean).join("; ");
    if (/SIDEWAYS|STICKS OUT/.test(said)) sideways++;
    console.log(`${name}${said ? `: ${said}` : ""}`);
    // After the last question, "Keep going" would ask the models for a new round.
    if (n < limit) await run(`document.querySelector(".verdict .button").click()`);
  }
  for (const problem of new Set(problems)) console.log(problem);
  console.log(`Captures are in ${out}`);
  quit(sideways || problems.some((p) => / error: |^exception/.test(p)) ? 1 : 0);
} catch (e) {
  for (const problem of new Set(problems)) console.log(problem);
  console.error(e.message);
  quit(1);
}
