import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPalette, HUB, legendOrder } from "../src/colors";
import { buildGraph, groupOf, isOpenIssue } from "../src/graph-data";
import { layoutNodes } from "../src/layout";
import { cleanSettings, DEFAULT_SETTINGS, parseAreaFolders, parseHiddenNotes } from "../src/settings";

test("without area folders every top-level folder is one group", () => {
  assert.equal(groupOf("Projects/Apollo/status.md"), "Projects");
  assert.equal(groupOf("People/Ada.md"), "People");
  assert.equal(groupOf("Home.md"), "Other");
  assert.equal(groupOf("_templates/daily.md"), "Other");
});

test("area folders split into one group per subfolder", () => {
  const areas = ["Projects"];
  assert.equal(groupOf("Projects/Apollo/status.md", areas), "Projects/Apollo");
  assert.equal(groupOf("Projects/overview.md", areas), "Projects");
  assert.equal(groupOf("Projects.md", areas), "Projects");
  assert.equal(groupOf("People/Ada.md", areas), "People");
});

test("parseAreaFolders reads names and optional hex colours", () => {
  assert.deepEqual(parseAreaFolders("Projects = #4f8dff\n\n Areas \nbad/nested\nProjects\nWork = red"), [
    { folder: "Projects", color: "#4f8dff" },
    { folder: "Areas", color: "" },
    { folder: "Work", color: "" },
  ]);
});

test("parseHiddenNotes adds .md and drops blanks", () => {
  assert.deepEqual(parseHiddenNotes("Home\n\n/Index.md\nHome.md"), ["Home.md", "Index.md"]);
});

test("cleanSettings defaults to no areas and validates saved lists", () => {
  assert.deepEqual(cleanSettings(undefined).areaFolders, []);
  assert.deepEqual(cleanSettings(undefined).hiddenNotes, []);
  const s = cleanSettings({ areaFolders: [{ folder: "Work", color: "#123456" }, { nope: 1 }, null], hiddenNotes: ["Home", 3] });
  assert.deepEqual(s.areaFolders, [{ folder: "Work", color: "#123456" }]);
  assert.deepEqual(s.hiddenNotes, ["Home.md"]);
  assert.equal(cleanSettings({ areaFolders: "Work" }).areaFolders.length, 0);
  assert.notEqual(cleanSettings(undefined).areaFolders, DEFAULT_SETTINGS.areaFolders);
});

test("palette gives area hubs their colour, or the hub grey", () => {
  const counts = new Map([["Work", 2], ["Work/A", 5], ["Life", 1], ["Other", 3]]);
  const p = buildPalette(counts, [{ folder: "Work", color: "#123456" }, { folder: "Life", color: "" }]);
  assert.equal(p.get("Work"), "#123456");
  assert.equal(p.get("Life"), HUB);
  assert.ok(p.get("Work/A"));
});

test("legend lists area projects first, hubs and Other last", () => {
  const areas = [{ folder: "Work", color: "" }];
  assert.deepEqual(legendOrder(["Other", "Work", "People", "Work/B", "Work/A"], areas), [
    "Work/A",
    "Work/B",
    "People",
    "Work",
    "Other",
  ]);
});

test("open issues: status not starting with fixed", () => {
  assert.equal(isOpenIssue("- Status: open"), true);
  assert.equal(isOpenIssue("- Status: Fixed in 1.2"), false);
  assert.equal(isOpenIssue("no status"), false);
});

test("layout places every note on the shell, with and without areas", () => {
  const paths: string[] = [];
  for (const f of ["Work/A", "Work/B", "Life/C", "People", "Notes"]) for (let i = 0; i < 12; i++) paths.push(`${f}/n${i}.md`);
  for (const areas of [[], ["Work", "Life"]]) {
    const g = buildGraph(paths, {}, new Set(), { hideOrphans: false, hideLogs: false, areas });
    const l = layoutNodes(g.nodes, { nodeSpacing: 1, clusterGap: 1.5, thickness: 0.06, areas });
    for (const n of g.nodes) {
      const r = Math.hypot(n.tx!, n.ty!, n.tz!);
      assert.ok(r <= l.radius + 1e-6 && r >= l.inner - 1e-6, `${n.id} off the shell`);
    }
    assert.equal(l.clusters.size, new Set(g.nodes.map((n) => n.group)).size);
  }
});
