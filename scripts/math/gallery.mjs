// Puts the before-and-after captures of every sample math question on one page, for a person to look over
// before any stored content is rewritten.
//
//   node scripts/math/gallery.mjs data/gallery data/math-gallery.html [--report data/rewrite.json] [--audit data/audit.json] [--skip array,bst]
//
// It expects data/gallery/<web|ios|android>/<before|after>/NN-<sample id>-<stem|verdict>.png, as the capture
// runs of each client leave them. The page links to the files where they are, so open it on this machine.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SAMPLES } from "./samples.mjs";

const [dirArg, outArg] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
if (!dirArg || !outArg) {
  console.error("usage: node scripts/math/gallery.mjs <captures dir> <out.html> [--report rewrite.json] [--audit audit.json]");
  process.exit(1);
}
const dir = resolve(dirArg);
const escape = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const CLIENTS = [["web", "Web"], ["ios", "iPhone"], ["android", "Android"]];

// Captures are found by sample id, so older ones still match after a sample is added and the numbers move.
const shot = (client, state, name) => {
  const folder = join(dir, client, state);
  const file = existsSync(folder) ? readdirSync(folder).find((f) => f.replace(/^\d+-/, "").replace(/\.(png|jpg)$/, "") === name) : null;
  const path = file ? join(folder, file) : null;
  return path ? `<a href="file://${path}"><img src="file://${path}" loading="lazy" alt=""></a>` : `<div class="missing">not captured</div>`;
};
const row = (name, label) => `<div class="label">${label}</div>` + CLIENTS.map(([client]) => ["before", "after"].map((state) => `<div class="cell ${state}">${shot(client, state, name)}</div>`).join("")).join("");

const skip = new Set((option("--skip") ?? "").split(","));
const shown = SAMPLES.filter((s) => !skip.has(s.id));
const sections = shown.map((s, i) => {
  const name = s.id;
  const changed = s.raw ? "The text is rewritten." : "The text was already right; only the rendering changes.";
  const drawing = [s.visual ? `a data-built ${s.visual.type} in the question` : null, s.explains ? `a ${s.explains.replace("_", " ")} with the verdict` : null].filter(Boolean).join(" and ");
  const source = s.raw
    ? `<details><summary>Stored text, before and after</summary><pre>${escape(JSON.stringify(s.raw, null, 1))}</pre><pre>${escape(JSON.stringify(s.clean, null, 1))}</pre></details>`
    : "";
  return `<section><h2>${i + 1}. ${escape(s.type[0].toUpperCase() + s.type.slice(1))}</h2>
<p class="muted">${changed}${drawing ? ` New: ${drawing}.` : ""}</p>
<div class="grid"><div></div>${CLIENTS.map(([, title]) => `<div class="head">${title}<span>before</span></div><div class="head">${title}<span>after</span></div>`).join("")}
${row(`${name}-stem`, "Question")}${row(`${name}-verdict`, "After answering")}</div>${source}</section>`;
}).join("\n");

let numbers = "";
const report = option("--report") && existsSync(option("--report")) ? JSON.parse(readFileSync(option("--report"), "utf8")) : null;
if (report) {
  const lines = Object.entries(report.totals).map(([table, t]) => `<tr><td>${table}</td><td>${t.rows}</td><td>${t.changed}</td><td>${t.refused ?? 0}</td></tr>`).join("");
  const step = Math.max(1, Math.floor(report.changes.length / 14));
  const examples = report.changes.filter((_, i) => i % step === 0).slice(0, 14).map((c) => {
    const column = c.columns[0];
    return `<div class="diff"><div class="muted">${c.table} · ${escape(c.id)} · ${column}</div><pre class="was">${escape(String(c.before[column]).slice(0, 420))}</pre><pre class="now">${escape(String(c.after[column]).slice(0, 420))}</pre></div>`;
  }).join("");
  numbers = `<section><h2>What the rewrite would change in ${escape(report.database)}</h2>
<p class="muted">A dry run. Nothing has been written. "Refused" counts rows where the letters and digits would not have been identical before and after, so they were left alone.</p>
<table><tr><th>Table</th><th>Rows</th><th>Would change</th><th>Refused</th></tr>${lines}</table>${examples}</section>`;
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Math questions, before and after</title><style>
  body { margin: 0; padding: 48px 40px 120px; background: #141414; color: #fbfbfb; font: 400 17px/1.45 "Inter Tight", system-ui, sans-serif; letter-spacing: -.01em; }
  h1 { font-size: 56px; font-weight: 800; letter-spacing: -.05em; line-height: 1; margin: 0 0 14px; }
  h2 { font-size: 30px; font-weight: 600; letter-spacing: -.03em; margin: 0 0 6px; }
  p { margin: 0 0 14px; max-width: 86ch; } .muted { color: #a3a3a0; }
  section { margin-top: 72px; }
  .grid { display: grid; grid-template-columns: 110px repeat(6, minmax(150px, 1fr)); gap: 12px; align-items: start; overflow-x: auto; }
  .head { font-weight: 600; } .head span { display: block; color: #a3a3a0; font-weight: 400; font-size: 14px; }
  .label { color: #a3a3a0; font-size: 14px; padding-top: 6px; }
  .cell img { display: block; width: 100%; border-radius: 16px; background: #1f1f1d; }
  .cell.after img { outline: 3px solid #469b5b; outline-offset: -3px; }
  .missing { background: #1f1f1d; border-radius: 16px; padding: 28px 12px; color: #70757e; font-size: 14px; text-align: center; }
  details { margin-top: 14px; color: #a3a3a0; } summary { cursor: pointer; }
  pre { background: #1f1f1d; border-radius: 16px; padding: 14px 18px; white-space: pre-wrap; font: 14px/1.45 ui-monospace, Menlo, monospace; overflow-wrap: anywhere; margin: 8px 0; }
  .diff { margin: 18px 0; } .was { color: #e9b3a0; } .now { color: #a9d8b4; }
  table { border-collapse: separate; border-spacing: 0 4px; margin: 10px 0 20px; } td, th { background: #1f1f1d; padding: 9px 16px; text-align: left; } th { color: #a3a3a0; font-weight: 400; }
</style></head><body>
<h1>Math questions, before and after</h1>
<p class="muted">${shown.length} questions, one of each kind the audit found. "Before" is the app before this change, with the text as a model wrote it. "After" shows the same stored text: the server puts the math into one form as it sends the question, and each client typesets it. Pictures with a green edge are the new ones. Click any picture to open it at full size.</p>
${sections}
${numbers}
</body></html>`;
writeFileSync(resolve(outArg), html);
console.log(resolve(outArg));
