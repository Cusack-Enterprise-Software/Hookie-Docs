#!/usr/bin/env node
// Rebuilds "Generated commands" in cli/commands.mdx from the CLI's own catalog,
// so the reference cannot miss a command. Run it when a CLI version ships:
//
//   node scripts/cli-reference.mjs <path to a Hookie-AI checkout>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (!process.argv[2]) throw new Error("Usage: node scripts/cli-reference.mjs <path to a Hookie-AI checkout>");
const src = resolve(process.argv[2], "tools/hookie-cli/src/generated.mjs");
const { commandGroups } = await import(pathToFileURL(src));
const page = join(import.meta.dirname, "..", "cli", "commands.mdx");

const ENTITIES = { "&": "&amp;", "{": "&#123;", "}": "&#125;", "<": "&lt;", ">": "&gt;", "|": "&#124;", "*": "&#42;", _: "&#95;", "`": "&#96;", "~": "&#126;", "[": "&#91;" };
const text = (s) => String(s).replace(/\s+/g, " ").trim().replace(/[&{}<>|*_`~[]/g, (c) => ENTITIES[c]);

const groups = [...commandGroups()].sort(([a], [b]) => (a < b ? -1 : 1));
const out = groups.map(([group, commands]) =>
  [`### ${group}`, "", "| Command | Flags | Behavior |", "| --- | --- | --- |",
    ...commands.map((c) => {
      const asks = c.annotations?.destructiveHint ? " ⚠️" : "";
      const flags = Object.entries(c.flags).map(([name, f]) => name + (f.required ? "*" : "")).join(" ") || "—";
      return `| \`hookie ${c.key}\`${asks} | \`${flags}\` | ${text(c.description)} |`;
    })].join("\n"));

const before = readFileSync(page, "utf8");
const start = before.indexOf("\n### ", before.indexOf("## Generated commands")) + 1;
const tail = before.indexOf("\n## ", start);
writeFileSync(page, before.slice(0, start) + out.join("\n\n") + "\n" + (tail < 0 ? "" : before.slice(tail)));
console.log(`${groups.length} groups, ${groups.reduce((n, [, c]) => n + c.length, 0)} commands`);
