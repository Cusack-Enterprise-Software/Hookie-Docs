#!/usr/bin/env node
// Builds the "API reference" sidebar in docs.json from openapi.json.
//
// Mintlify lists every endpoint under one flat group per tag, which made the
// sidebar run on for 40 groups. This script nests those tag groups inside a
// handful of collapsible sections. Each endpoint keeps its URL, because
// Mintlify builds it from the operation's tag and summary
// (/api-reference/<tag>/<summary>), not from where it sits in the sidebar.
//
// Once docs.json lists endpoints, Mintlify only generates pages for the
// endpoints it lists. So whenever openapi.json changes, run:
//
//   node scripts/api-nav.mjs          rewrite the API reference in docs.json
//   node scripts/api-nav.mjs --check  fail if docs.json is out of date (CI)
//
// A tag that no section below claims fails the check: add it to SECTIONS.
//
// Two operations with the same tag and summary would get the same URL. When
// Mintlify generates the whole spec it gives the second one a "-1" suffix,
// but a listed endpoint gets no suffix and silently replaces the first. So
// the second (and later) ones are listed as small MDX pages in api-reference/
// that point at the operation, at the same "-1" URL they had before.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = join(root, "docs.json");
const SPEC = join(root, "openapi.json");
const GROUP = "API reference";
const OVERVIEW = "api-reference";
// Stub pages for endpoints that share a tag and summary with another one.
const STUBS = "api-reference";

// Section → the OpenAPI tags it holds, in sidebar order.
export const SECTIONS = [
  { group: "Ingest", icon: "inbox", tags: ["Ingest", "Webhooks", "Ingest keys", "IP allowlist", "Submissions", "Streaming"] },
  { group: "Data and routing", icon: "database", tags: ["Datasets", "Records", "Record views", "Rules", "Transforms", "Presets", "Search", "Data API"] },
  { group: "Delivery", icon: "paper-plane", tags: ["Destinations", "Deliveries", "Delivery", "Broadcast Logs"] },
  { group: "Triggers and automation", icon: "bolt", tags: ["Triggers", "Cron triggers", "WebSocket triggers", "Sources", "Workflows", "AI agents"] },
  { group: "Projects and brain", icon: "brain", tags: ["Projects", "Knowledge graph"] },
  { group: "Data Workspace", icon: "table", tags: ["Data workspace", "Dashboard"] },
  { group: "Customer portal", icon: "users", tags: ["Customer Portal", "Portals"] },
  { group: "Workspace and account", icon: "building", tags: ["Workspace", "Account", "Billing", "SSO", "Audit", "Connected agents", "Agents"] },
  { group: "Monitoring", icon: "chart-line", tags: ["Observability", "Stats", "Status"] },
];

// The order of a Path Item's fields in the OpenAPI spec. Mintlify walks an
// operation's methods in this order, which decides which of two same-named
// endpoints gets the "-1" URL.
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

// Mintlify's rule for the last part of an endpoint URL.
export function slugify(text) {
  return text.replace(/ /g, "-").replace(/[{}(),.'/]/g, "").toLowerCase();
}

function operations(spec) {
  const ops = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (op && !op["x-excluded"]) ops.push({ op, ref: `${method.toUpperCase()} ${path}` });
    }
  }
  for (const [name, item] of Object.entries(spec.webhooks ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (op && !op["x-excluded"]) ops.push({ op, ref: `WEBHOOK ${name}` });
    }
  }
  return ops;
}

export function buildApiGroup(spec, sections = SECTIONS) {
  const byTag = new Map();
  const stubs = new Map(); // file path (no extension) -> openapi reference
  const seen = new Map();
  for (const { op, ref } of operations(spec)) {
    const tag = op.tags?.at(-1) ?? "(untagged)";
    let page = ref;
    if (op.summary && !op["x-mint"]?.href) {
      const base = `${STUBS}/${slugify(tag)}/${slugify(op.summary)}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      if (n > 0) {
        page = `${base}-${n}`;
        stubs.set(page, ref);
      }
    }
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(page);
  }
  const claimed = new Set(sections.flatMap((s) => s.tags));
  const unclaimed = [...byTag.keys()].filter((t) => !claimed.has(t));
  const pages = [OVERVIEW];
  for (const s of sections) {
    const tagGroups = s.tags
      .filter((t) => byTag.has(t))
      // Retain the original public API tag while matching the console title.
      .map((t) => ({ group: t === "Data workspace" ? "Data Workspace" : t, pages: byTag.get(t) }));
    if (tagGroups.length) pages.push({ group: s.group, icon: s.icon, pages: tagGroups });
  }
  if (unclaimed.length) {
    pages.push({ group: "Other", icon: "ellipsis", pages: unclaimed.map((t) => ({ group: t, pages: byTag.get(t) })) });
  }
  return { group: { group: GROUP, icon: "terminal", openapi: "openapi.json", pages }, stubs, unclaimed };
}

function stubText(ref) {
  return `---\nopenapi: "${ref}"\n---\n\n{/* Generated by scripts/api-nav.mjs. Do not edit. */}\n`;
}

function listStubs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".mdx")).map((f) => join(dir, f));
}

function main() {
  const check = process.argv.includes("--check");
  const spec = JSON.parse(readFileSync(SPEC, "utf8"));
  const before = readFileSync(DOCS, "utf8");
  const docs = JSON.parse(before);
  const { group, stubs, unclaimed } = buildApiGroup(spec);
  const groups = docs.navigation.groups;
  const at = groups.findIndex((g) => g.group === GROUP);
  if (at < 0) throw new Error(`docs.json has no "${GROUP}" group`);
  groups[at] = group;
  const after = JSON.stringify(docs, null, 2) + "\n";

  const wanted = new Map([...stubs].map(([page, ref]) => [join(root, `${page}.mdx`), stubText(ref)]));
  const existing = listStubs(join(root, STUBS));
  const staleStubs = existing.filter((f) => !wanted.has(f));
  const wrongStubs = [...wanted].filter(([f, text]) => !existsSync(f) || readFileSync(f, "utf8") !== text);

  let failed = false;
  if (unclaimed.length) {
    console.error(`Tags no section claims (add them to SECTIONS in scripts/api-nav.mjs): ${unclaimed.join(", ")}`);
    failed = true;
  }
  if (check) {
    if (after !== before || staleStubs.length || wrongStubs.length) {
      console.error("docs.json or api-reference/ does not match openapi.json. Run: node scripts/api-nav.mjs");
      failed = true;
    }
  } else {
    if (after !== before) writeFileSync(DOCS, after);
    for (const f of staleStubs) rmSync(f);
    for (const [f, text] of wrongStubs) {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, text);
    }
    console.log(`docs.json: API reference rebuilt from openapi.json (${stubs.size} stub pages).`);
  }
  if (failed) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
