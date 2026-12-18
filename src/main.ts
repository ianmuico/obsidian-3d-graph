import { debounce, Plugin, TAbstractFile, TFile } from "obsidian";
import { isIssuePath, isOpenIssue } from "./graph-data";
import type { TouchKind } from "./renderer";
import { BrainGraphSettings, cleanSettings, DEFAULT_SETTINGS } from "./settings";
import { BrainGraphSettingTab } from "./settings-tab";
import { BrainGraphView, VIEW_TYPE } from "./view";

interface ActivityEntry {
  path: string;
  kind: TouchKind;
  ts: number;
}

export default class BrainGraph3DPlugin extends Plugin {
  settings: BrainGraphSettings = { ...DEFAULT_SETTINGS };
  /** Paths of notes under an issues/ folder whose Status is not "fixed". */
  private openIssues = new Set<string>();
  /** Recent touches, so a view opened later still shows them. */
  private activity: ActivityEntry[] = [];
  private activityMtime = 0;
  /** Activity lines already shown ("ts|kind|path"), so equal or out-of-order timestamps still count. */
  private activitySeen = new Set<string>();

  async onload() {
    this.settings = cleanSettings((await this.loadData()) as Record<string, unknown> | null);

    this.registerView(VIEW_TYPE, (leaf) => new BrainGraphView(leaf, this));
    this.addRibbonIcon("orbit", "Open Brain Graph 3D", () => this.activateView());
    this.addCommand({ id: "open", name: "Open 3D graph", callback: () => this.activateView() });
    this.addSettingTab(new BrainGraphSettingTab(this.app, this));

    const { metadataCache, vault } = this.app;
    this.app.workspace.onLayoutReady(async () => {
      await this.scanIssues();
      this.refreshViews();
      // Registered after load so the initial vault scan doesn't count as activity.
      this.registerEvent(vault.on("create", (f) => f instanceof TFile && this.touch(f.path, "write")));
      this.registerEvent(vault.on("modify", (f) => f instanceof TFile && this.touch(f.path, "write")));
      await this.pollActivityFile();
      this.registerInterval(window.setInterval(() => void this.pollActivityFile(), 1500));
    });

    this.registerEvent(metadataCache.on("resolved", () => this.refreshViews()));
    this.registerEvent(
      metadataCache.on("changed", (file, data) => {
        if (isIssuePath(file.path)) this.setIssue(file.path, data);
        this.refreshViews();
      }),
    );
    this.registerEvent(
      vault.on("rename", async (file: TAbstractFile, oldPath: string) => {
        this.openIssues.delete(oldPath);
        if (file instanceof TFile && isIssuePath(file.path)) this.setIssue(file.path, await vault.cachedRead(file));
        this.refreshViews();
      }),
    );
    this.registerEvent(
      vault.on("delete", (file) => {
        this.openIssues.delete(file.path);
        this.refreshViews();
      }),
    );
  }

  /** Debounced: a sync or bulk edit fires many events, the graph rebuilds once. */
  refreshViews = debounce(() => this.views().forEach((v) => v.refresh()), 500, true);

  snapshot() {
    const files = this.app.vault.getMarkdownFiles();
    const mtimes: Record<string, number> = {};
    for (const f of files) mtimes[f.path] = f.stat.mtime;
    return {
      paths: files.map((f) => f.path),
      links: this.app.metadataCache.resolvedLinks,
      openIssues: this.openIssues,
      mtimes,
    };
  }

  async updateSettings(next: BrainGraphSettings, from?: BrainGraphView) {
    this.settings = next;
    this.savePending = true;
    this.saveSoon();
    for (const v of this.views()) if (v !== from) v.applySettings(next);
  }

  /** Sliders fire many changes per second; write data.json once they stop. */
  private savePending = false;
  private saveSoon = debounce(() => this.flushSave(), 400, true);

  private flushSave() {
    if (!this.savePending) return;
    this.savePending = false;
    void this.saveData(this.settings);
  }

  onunload() {
    this.flushSave();
  }

  /** Light a random note in every open view, the way AI activity does. */
  previewActivity() {
    for (const v of this.views()) v.previewActivity();
  }

  activityPath() {
    return `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/activity.jsonl`;
  }

  recentActivity() {
    const cutoff = Date.now() - this.settings.activitySeconds * 1000;
    return this.activity.filter((a) => a.ts >= cutoff);
  }

  private touch(path: string, kind: TouchKind, ts = Date.now()) {
    if (!path.endsWith(".md")) return;
    this.activity = [{ path, kind, ts }, ...this.activity].slice(0, 50);
    for (const v of this.views()) v.touch(path, kind, ts);
  }

  /** Read new lines from the activity file (written by agents, never by us). */
  private async pollActivityFile() {
    const adapter = this.app.vault.adapter;
    const path = this.activityPath();
    try {
      const stat = await adapter.stat(path);
      if (!stat || stat.mtime === this.activityMtime) return;
      this.activityMtime = stat.mtime;
      const cutoff = Date.now() - this.settings.activitySeconds * 1000;
      const seen = new Set<string>();
      for (const line of (await adapter.read(path)).split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as Partial<ActivityEntry>;
          if (typeof e.path !== "string" || typeof e.ts !== "number") continue;
          if (e.ts < cutoff) continue;
          const p = e.path.endsWith(".md") ? e.path : `${e.path}.md`;
          const kind: TouchKind = e.kind === "write" ? "write" : "read";
          const key = `${e.ts}|${kind}|${p}`;
          seen.add(key);
          if (!this.activitySeen.has(key)) this.touch(p, kind, e.ts);
        } catch {
          // ignore malformed lines
        }
      }
      this.activitySeen = seen;
    } catch {
      // file missing: nothing to do
    }
  }

  private views() {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((l) => l.view)
      .filter((v): v is BrainGraphView => v instanceof BrainGraphView);
  }

  private setIssue(path: string, content: string) {
    if (isOpenIssue(content)) this.openIssues.add(path);
    else this.openIssues.delete(path);
  }

  /** Read-only pass over issue notes (about 100 files) to find open ones. */
  private async scanIssues() {
    const files = this.app.vault.getMarkdownFiles().filter((f) => isIssuePath(f.path));
    await Promise.all(files.map(async (f) => this.setIssue(f.path, await this.app.vault.cachedRead(f))));
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    void workspace.revealLeaf(leaf);
  }
}
