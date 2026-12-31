// Rewrites the math in stored questions into the one form every client typesets (see src/math.ts).
//
//   node scripts/math/rewrite.mjs data/copy.db                       # dry run on a SQLite file: counts and examples
//   node scripts/math/rewrite.mjs data/copy.db --report data/r.json  # dry run, and every change written out
//   node scripts/math/rewrite.mjs data/copy.db --apply               # back up each row it changes, then rewrite it
//   node scripts/math/rewrite.mjs data/copy.db --restore             # put every backed-up row back as it was
//   node scripts/math/rewrite.mjs --d1 coursesmash-db [--remote] …   # the same against D1, through Wrangler
//
// What it guarantees:
// - It is a dry run unless --apply or --restore is given.
// - It never touches correct_index or the order of options, and it drops a change unless the letters and
//   digits of the text are the same before and after (sameContent in src/math.ts).
// - Before a row changes, its original text goes into math_rewrite_backup. A second run finds nothing to do,
//   and --restore puts every original back. An update only lands if the row still reads as it did when read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadTs } from "../lib/load-ts.mjs";

const { normalizeQuestion, sameContent } = await loadTs("src/math.ts");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const d1 = value("--d1");
const file = d1 ? null : args.find((a) => !a.startsWith("--") && a !== value("--report") && a !== value("--limit"));
if (!d1 && !file) {
  console.error("usage: node scripts/math/rewrite.mjs <database.db> | --d1 <name> [--remote]  [--report out.json] [--apply | --restore]");
  process.exit(1);
}
if (flag("--apply") && flag("--restore")) {
  console.error("--apply and --restore can't be used together");
  process.exit(1);
}

// Each table, and the texts in it a learner reads. `shared` texts belong to one question and share their variables.
const TABLES = [
  { name: "catalog_questions", texts: ["prompt", "options", "reference"] },
  { name: "questions", texts: ["prompt", "options", "reference", "why"] },
  { name: "recall_questions", texts: ["prompt", "options", "reference", "why"] },
  { name: "answers", texts: ["feedback"], extra: ["response"] },
  { name: "recall_attempts", texts: ["feedback"], extra: ["response"] },
];
const BACKUP = `CREATE TABLE IF NOT EXISTS math_rewrite_backup (
  table_name TEXT NOT NULL, id TEXT NOT NULL, prompt TEXT, options TEXT, reference TEXT, why TEXT, feedback TEXT, response TEXT, rewritten_at INTEGER NOT NULL,
  PRIMARY KEY (table_name, id)
)`;
const quote = (v) => (v === null || v === undefined ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);

/** The database: a SQLite file, or D1 through Wrangler. */
function open() {
  if (file) {
    const db = new DatabaseSync(file);
    return {
      label: file,
      tables: () => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)),
      *rows(sql) {
        yield* db.prepare(sql).iterate();
      },
      run(statements) {
        db.exec("BEGIN");
        try {
          for (const s of statements) db.exec(s);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    };
  }
  const where = flag("--remote") ? "--remote" : "--local";
  const wrangler = (extra) => execFileSync("npx", ["wrangler", "d1", "execute", d1, where, "--json", ...extra], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const query = (sql) => JSON.parse(wrangler(["--command", sql]))[0].results;
  return {
    label: `D1 ${d1} (${where.slice(2)})`,
    tables: () => new Set(query("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name)),
    *rows(sql) {
      // Pages, so no single response is too large.
      for (let offset = 0; ; offset += 400) {
        const page = query(`${sql} LIMIT 400 OFFSET ${offset}`);
        yield* page;
        if (page.length < 400) return;
      }
    },
    run(statements) {
      const dir = mkdtempSync(join(tmpdir(), "math-rewrite-"));
      for (let i = 0; i < statements.length; i += 200) {
        const path = join(dir, `batch-${i}.sql`);
        writeFileSync(path, statements.slice(i, i + 200).join(";\n") + ";\n");
        wrangler(["--file", path, "--yes"]);
      }
    },
  };
}

const db = open();
const present = db.tables();
const tables = TABLES.filter((t) => present.has(t.name));
const now = Date.now();

if (flag("--restore")) {
  if (!present.has("math_rewrite_backup")) {
    console.log("Nothing to restore: there is no backup table.");
    process.exit(0);
  }
  const statements = [];
  let count = 0;
  for (const row of db.rows("SELECT * FROM math_rewrite_backup ORDER BY table_name, id")) {
    const table = TABLES.find((t) => t.name === row.table_name);
    if (!table) continue;
    statements.push(`UPDATE ${table.name} SET ${[...table.texts, ...(table.extra ?? [])].map((c) => `${c} = ${quote(row[c])}`).join(", ")} WHERE id = ${quote(row.id)}`);
    statements.push(`DELETE FROM math_rewrite_backup WHERE table_name = ${quote(table.name)} AND id = ${quote(row.id)}`);
    count++;
  }
  db.run(statements);
  console.log(`Restored ${count} rows in ${db.label}.`);
  process.exit(0);
}

const changes = [];
const totals = {};
// A multiple-choice answer is stored as the text of the option chosen, so it follows its option.
const movedOptions = new Map();
const ANSWERS = { answers: "questions", recall_attempts: "recall_questions" };
for (const table of tables) {
  totals[table.name] = { rows: 0, changed: 0 };
  const hasKey = table.texts.includes("options");
  const answersOf = ANSWERS[table.name];
  for (const row of db.rows(`SELECT id, ${table.texts.join(", ")}${hasKey ? ", correct_index" : ", question_id, response"} FROM ${table.name} ORDER BY id`)) {
    totals[table.name].rows++;
    let options = null;
    if (row.options) {
      try {
        options = JSON.parse(row.options);
      } catch {
        continue; // Not ours to repair.
      }
      if (!Array.isArray(options) || options.some((o) => typeof o !== "string")) continue;
    }
    const before = hasKey ? { prompt: row.prompt, options, reference: row.reference, why: row.why ?? null } : { prompt: row.feedback ?? "" };
    const after = normalizeQuestion(before);
    const next = hasKey
      ? { prompt: after.prompt, options: options ? JSON.stringify(after.options) : row.options, reference: after.reference, ...(table.texts.includes("why") ? { why: after.why } : {}) }
      : { feedback: row.feedback == null ? null : after.prompt };
    const changed = table.texts.filter((c) => (next[c] ?? null) !== (row[c] ?? null));
    if (hasKey && options && changed.includes("options")) movedOptions.set(`${table.name}:${row.id}`, { before: options, after: after.options });
    if (answersOf) {
      const moved = movedOptions.get(`${answersOf}:${row.question_id}`);
      const at = moved ? moved.before.indexOf(row.response) : -1;
      if (at >= 0 && moved.after[at] !== row.response) {
        next.response = moved.after[at];
        changed.push("response");
      }
    }
    if (!changed.length) continue;
    // Belt and braces: the same checks normalizeQuestion makes, made again on what would be written.
    const safe = changed.every((c) => sameContent(String(row[c] ?? ""), String(next[c] ?? ""))) && (!options || (after.options.length === options.length && new Set(after.options).size === new Set(options).size));
    if (!safe) {
      totals[table.name].refused = (totals[table.name].refused ?? 0) + 1;
      continue;
    }
    totals[table.name].changed++;
    changes.push({ table: table.name, id: row.id, correct_index: row.correct_index ?? null, columns: changed, before: Object.fromEntries(changed.map((c) => [c, row[c]])), after: Object.fromEntries(changed.map((c) => [c, next[c]])), all: [...table.texts, ...(table.extra ?? [])], row });
  }
}

console.log(`${flag("--apply") ? "Applying to" : "Dry run on"} ${db.label}`);
for (const [name, t] of Object.entries(totals)) console.log(`  ${name}: ${t.changed} of ${t.rows} rows would change${t.refused ? `, ${t.refused} refused by the content check` : ""}`);
if (!flag("--apply")) {
  const step = Math.max(1, Math.floor(changes.length / 12));
  console.log("\nExamples");
  for (let i = 0; i < changes.length; i += step) {
    const c = changes[i];
    const column = c.columns[0];
    console.log(`\n  ${c.table} ${c.id} [${column}]\n    before: ${String(c.before[column]).slice(0, 260)}\n    after:  ${String(c.after[column]).slice(0, 260)}`);
  }
}
if (value("--report")) {
  writeFileSync(value("--report"), JSON.stringify({ database: db.label, totals, changes: changes.map(({ row, all, ...c }) => c) }, null, 1));
  console.log(`\nEvery change is in ${value("--report")}`);
}
if (!flag("--apply")) {
  console.log("\nNothing was written. Run again with --apply to make these changes.");
  process.exit(0);
}

const statements = [BACKUP];
for (const c of changes) {
  const original = (column) => (c.all.includes(column) ? quote(c.row[column]) : "NULL");
  statements.push(
    `INSERT OR IGNORE INTO math_rewrite_backup (table_name, id, prompt, options, reference, why, feedback, response, rewritten_at) VALUES (${quote(c.table)}, ${quote(c.id)}, ${original("prompt")}, ${original("options")}, ${original("reference")}, ${original("why")}, ${original("feedback")}, ${original("response")}, ${now})`,
  );
  // Only if the row still reads as it did a moment ago, so an answer or an edit in between is never overwritten.
  const unchanged = c.columns.map((column) => `${column} IS ${quote(c.row[column])}`).join(" AND ");
  statements.push(`UPDATE ${c.table} SET ${c.columns.map((column) => `${column} = ${quote(c.after[column])}`).join(", ")} WHERE id = ${quote(c.id)} AND ${unchanged}`);
}
db.run(statements);
console.log(`\nRewrote ${changes.length} rows. Their originals are in math_rewrite_backup; --restore puts them back.`);
