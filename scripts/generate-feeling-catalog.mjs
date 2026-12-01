import { readFileSync, writeFileSync } from "node:fs";
import { parseFeelingCatalog } from "../src/feeling-catalog.ts";

const markdown = readFileSync(new URL("../docs/feelings-catalog.md", import.meta.url), "utf8");
const help = parseFeelingCatalog(markdown);
const words = Object.keys(help);
const missing = words.filter((word) => help[word].description.length === 0);
if (missing.length > 0) {
  console.error(`Catalogue entries with no description: ${missing.join(", ")}`);
  process.exit(1);
}

const json = JSON.stringify(help);
const output = `// Generated from docs/feelings-catalog.md by scripts/generate-feeling-catalog.mjs.
// Re-run that script after a catalogue edit. Do not hand-edit.
export const FEELING_HELP: Record<string, { description: string; boundary?: string }> = ${JSON.stringify(help, null, 2)};
`;

writeFileSync(new URL("../src/feeling-catalog.data.ts", import.meta.url), output);
const withBoundary = words.filter((word) => help[word].boundary).length;
console.log(
  `feeling catalog: ${words.length} entries, ${withBoundary} with a boundary, ${Buffer.byteLength(json)} JSON bytes`,
);
