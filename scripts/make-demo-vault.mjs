// Writes a small made-up vault for screenshots and trying the plugin out.
// Usage: node scripts/make-demo-vault.mjs <emptyDir>
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

const root = process.argv[2];
if (!root || (existsSync(root) && readdirSync(root).length)) {
  console.error("usage: node scripts/make-demo-vault.mjs <emptyDir>");
  process.exit(1);
}

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (list) => list[Math.floor(rand() * list.length)];
const files = new Map();
const note = (path, links = [], extra = "") =>
  files.set(path, `# ${path.split("/").pop()}\n\n${extra}${links.map((l) => `- [[${l}]]`).join("\n")}\n`);

const people = ["Ada Lovelace", "Alan Turing", "Grace Hopper", "Katherine Johnson", "Tim Berners-Lee", "Margaret Hamilton"];
const topics = ["Reading list", "Ideas", "Recipes", "Habits", "Journal prompts", "Quotes", "Tools", "Questions"];
const projects = {
  "Garden Redesign": ["Soil test", "Plant list", "Budget", "Layout sketch", "Watering plan", "Compost", "Shed"],
  "Novel Draft": ["Outline", "Characters", "Chapter 1", "Chapter 2", "Chapter 3", "World notes", "Edits", "Title ideas", "Research"],
  "Home Lab": ["Network map", "Backups", "Server build", "Media box", "Monitoring", "Access policy"],
  "Trip Planning": ["Itinerary", "Packing", "Bookings", "Food spots", "Budget sheet"],
  "Learn Rust": ["Ownership", "Traits", "Error handling", "Async", "Exercises", "Cheatsheet", "Project idea"],
  "Podcast": ["Episode list", "Guests", "Gear", "Editing workflow", "Show notes"],
};

for (const p of people) note(`People/${p}.md`, [pick(Object.keys(projects))]);
for (const t of topics) note(`Notes/${t}.md`, [pick(topics), pick(topics)].filter((x) => x !== t));
note("Areas/Health.md", ["Habits", "Recipes"]);
note("Areas/Money.md", ["Budget", "Budget sheet"]);
note("Areas/Learning.md", ["Learn Rust", "Reading list"]);

for (const [name, parts] of Object.entries(projects)) {
  const dir = `Projects/${name}`;
  note(`${dir}/${name}.md`, [...parts, "status", pick(people), pick(people), pick(["Health", "Money", "Learning"])]);
  note(`${dir}/status.md`, [name, pick(parts)]);
  for (const part of parts) note(`${dir}/${part}.md`, [name, pick(parts), ...(rand() < 0.3 ? [pick(people)] : []), ...(rand() < 0.2 ? [pick(topics)] : [])]);
  for (let i = 1; i <= 3; i++) {
    const open = rand() < 0.35;
    note(`${dir}/issues/${name} issue ${i}.md`, [name, pick(parts)], `- Status: ${open ? "open" : "fixed"}\n\n`);
  }
  for (let d = 1; d <= 4; d++) note(`${dir}/log/2026-11-0${d} ${name}.md`, [name, pick(parts)]);
}
note("Home.md", ["Health", "Money", "Learning", ...Object.keys(projects)]);
note("Inbox.md", []);

for (const [path, text] of files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
console.log(`wrote ${files.size} notes to ${root}`);
