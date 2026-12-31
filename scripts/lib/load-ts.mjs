// Loads a TypeScript module from src/ into a plain Node script, bundled by esbuild, so scripts and the Worker
// run the same code.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function loadTs(path) {
  const entry = fileURLToPath(new URL(`../../${path}`, import.meta.url));
  const result = await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}
