// Read-only export of a vault's [[links]] into harness/graph.json for the screenshot harness.
// Mimics Obsidian's resolvedLinks closely enough for a picture: [[name]] resolves to the
// note with that basename (shortest path wins), [[folder/name]] to the matching path.
// Usage: node scripts/export-vault.mjs <vaultPath>
// The output (harness/graph.json) holds note titles, so it is git-ignored.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const vault = process.argv[2];
if (!vault) {
  console.error("usage: node scripts/export-vault.mjs <vaultPath>");
  process.exit(1);
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".md")) out.push(relative(vault, p));
  }
  return out;
}

const paths = walk(vault).sort((a, b) => a.length - b.length);
const byName = new Map();
for (const p of paths) {
  const key = p.split("/").pop().replace(/\.md$/, "").toLowerCase();
  if (!byName.has(key)) byName.set(key, p);
}
const resolve = (raw) => {
  const target = raw.split(/[|#^]/)[0].trim().replace(/\.md$/, "").toLowerCase();
  if (!target) return null;
  if (!target.includes("/")) return byName.get(target) ?? null;
  return (
    paths.find((p) => {
      const q = p.toLowerCase().replace(/\.md$/, "");
      return q === target || q.endsWith(`/${target}`);
    }) ?? null
  );
};

const links = {};
const openIssues = [];
const mtimes = {};
for (const p of paths) {
  const text = readFileSync(join(vault, p), "utf8");
  mtimes[p] = Math.round(statSync(join(vault, p)).mtimeMs);
  const out = {};
  for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const dst = resolve(m[1]);
    if (dst) out[dst] = (out[dst] ?? 0) + 1;
  }
  links[p] = out;
  if (/(^|\/)issues\//.test(p)) {
    const s = text.match(/^\s*-\s*Status:\s*(.*)$/im);
    if (s && !/^fixed/i.test(s[1].trim())) openIssues.push(p);
  }
}

writeFileSync(new URL("../harness/graph.json", import.meta.url), JSON.stringify({ paths, links, openIssues, mtimes }));
console.log(`exported ${paths.length} notes, ${openIssues.length} open issues`);
