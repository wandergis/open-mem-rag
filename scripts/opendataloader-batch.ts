import { mkdir, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

type Convert = (
  input: string | string[],
  options: Record<string, unknown>
) => Promise<unknown>;

const [inputArg, outputArg] = process.argv.slice(2);
if (!inputArg || !outputArg) {
  console.error(
    "usage: tsx scripts/opendataloader-batch.ts <pdf-or-directory> <output-dir>"
  );
  process.exitCode = 1;
} else {
  const require = createRequire(import.meta.url);
  let convert: Convert;
  try {
    const sdk = require("@opendataloader/pdf") as { convert?: Convert };
    if (typeof sdk.convert !== "function") throw new Error("convert() is missing");
    convert = sdk.convert;
  } catch (error) {
    console.error(
      `OpenDataLoader SDK is not available: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    console.error('Install it with "npm install @opendataloader/pdf" and Java 11+.');
    process.exitCode = 1;
    process.exit();
  }

  const input = resolve(inputArg);
  const info = await stat(input);
  const files = info.isDirectory()
    ? (await readdir(input, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".pdf"))
        .map((entry) => join(input, entry.name))
    : [input];

  if (files.length === 0) {
    console.error(`No PDF files found in ${input}`);
    process.exitCode = 1;
    process.exit();
  }

  const duplicateNames = new Map<string, number>();
  for (const file of files) {
    const name = file.split("/").pop()?.toLowerCase() ?? file;
    duplicateNames.set(name, (duplicateNames.get(name) ?? 0) + 1);
  }
  const collisions = [...duplicateNames].filter(([, count]) => count > 1);
  if (collisions.length > 0) {
    console.warn(
      `[warn] duplicate basenames in one batch: ${collisions
        .map(([name]) => name)
        .join(", ")}. OpenDataLoader may overwrite outputs.`
    );
  }

  const started = performance.now();
  const outputDir = resolve(outputArg);
  await mkdir(outputDir, { recursive: true });
  try {
    await convert(files, {
      outputDir,
      format: ["markdown", "json"],
      markdownPageSeparator: "\n<!-- page:%page-number% -->\n",
      imageOutput: "off",
      keepLineBreaks: true
    });
    const elapsed = performance.now() - started;
    console.log(
      `converted ${files.length} PDF(s) in ${(elapsed / 1000).toFixed(2)}s with one JVM; output: ${outputDir}`
    );
  } catch (error) {
    console.error(
      `OpenDataLoader batch failed: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}