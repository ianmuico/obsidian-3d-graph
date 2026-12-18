import { ItemView, TFile, WorkspaceLeaf } from "obsidian";
import type BrainGraph3DPlugin from "./main";
import { BrainGraphRenderer, TouchKind } from "./renderer";
import type { BrainGraphSettings } from "./settings";

export const VIEW_TYPE = "vault-depth-graph";

export class BrainGraphView extends ItemView {
  private renderer: BrainGraphRenderer | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: BrainGraph3DPlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return "Brain Graph 3D";
  }

  getIcon() {
    return "orbit";
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    this.renderer = new BrainGraphRenderer(root, {
      settings: this.plugin.settings,
      onOpen: (path) => this.openNote(path),
      onSettingsChange: (s) => void this.plugin.updateSettings(s, this),
    });
    this.refresh();
    for (const a of this.plugin.recentActivity()) this.renderer.touch(a.path, a.kind, a.ts);
    // Wait a frame so the leaf has its final size.
    window.requestAnimationFrame(() => this.onResize());
  }

  async onClose() {
    // Free the WebGL context; Obsidian keeps the process alive, so leaks add up.
    this.renderer?.destroy();
    this.renderer = null;
  }

  onResize() {
    this.renderer?.resize(this.contentEl.clientWidth, this.contentEl.clientHeight);
  }

  refresh() {
    const { paths, links, openIssues, mtimes } = this.plugin.snapshot();
    this.renderer?.setData(paths, links, openIssues, mtimes);
  }

  touch(path: string, kind: TouchKind, ts: number) {
    this.renderer?.touch(path, kind, ts);
  }

  applySettings(s: BrainGraphSettings) {
    this.renderer?.applySettings(s);
  }

  previewActivity() {
    this.renderer?.previewActivity();
  }

  private openNote(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    // Reuse an existing note tab so clicking around doesn't pile up tabs; otherwise open
    // beside the graph so it stays visible.
    const leaf = this.app.workspace.getLeavesOfType("markdown")[0] ?? this.app.workspace.getLeaf("split", "vertical");
    void leaf.openFile(file);
    void this.app.workspace.revealLeaf(leaf);
  }
}
