import { App, normalizePath, PluginSettingTab, Setting } from "obsidian";
import type BrainGraph3DPlugin from "./main";
import {
  BrainGraphSettings,
  CONTROLS,
  formatAreaFolders,
  parseAreaFolders,
  parseHiddenNotes,
} from "./settings";

/** Obsidian settings tab, generated from the same CONTROLS list as the in-view panel. */
export class BrainGraphSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: BrainGraph3DPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("p", {
      text: "Changes apply live to open Brain Graph 3D views. The same controls sit behind the Settings button in the view.",
    });
    const s = this.plugin.settings;
    const set = (key: keyof BrainGraphSettings, value: unknown) =>
      this.plugin.updateSettings({ ...this.plugin.settings, [key]: value });

    for (const c of CONTROLS) {
      const row = new Setting(containerEl).setName(c.name).setDesc(c.desc);
      if (c.kind === "slider") {
        row.addSlider((sl) =>
          sl
            .setLimits(c.min, c.max, c.step)
            .setValue(s[c.key] as number)
            .setDynamicTooltip()
            .onChange((v) => set(c.key, v)),
        );
      } else if (c.kind === "button") {
        row.addButton((b) => b.setButtonText(c.label).onClick(() => this.plugin.previewActivity()));
      } else {
        row.addToggle((t) => t.setValue(Boolean(s[c.key])).onChange((v) => set(c.key, v)));
      }
    }

    new Setting(containerEl)
      .setName("Area folders")
      .setDesc(
        "Optional. One top-level folder per line, e.g. \"Projects\" or \"Projects = #4f8dff\". " +
          "Each subfolder of an area becomes its own cluster, and an area's clusters sit side by side. " +
          "The colour (hex) is used for the area's own notes and label. Empty = one cluster per top-level folder.",
      )
      .addTextArea((t) => {
        t.setPlaceholder("Projects = #4f8dff\nAreas").setValue(formatAreaFolders(s.areaFolders));
        t.inputEl.rows = 4;
        // Rebuild once the field loses focus, not on every keystroke.
        t.inputEl.addEventListener("change", () => {
          const areas = parseAreaFolders(t.getValue()).map((a) => ({ ...a, folder: normalizePath(a.folder) }));
          void set("areaFolders", areas);
          t.setValue(formatAreaFolders(areas));
        });
      });

    new Setting(containerEl)
      .setName("Hidden notes")
      .setDesc("Optional. Vault paths to leave out of the graph, one per line (e.g. a table-of-contents note like Home.md).")
      .addTextArea((t) => {
        t.setPlaceholder("Home.md").setValue(s.hiddenNotes.join("\n"));
        t.inputEl.rows = 3;
        t.inputEl.addEventListener("change", () => {
          const notes = parseHiddenNotes(t.getValue()).map((p) => normalizePath(p));
          void set("hiddenNotes", notes);
          t.setValue(notes.join("\n"));
        });
      });

    new Setting(containerEl)
      .setName("Activity file")
      .setDesc(
        `Agents can append JSON lines to ${this.plugin.activityPath()} ({"path": "...", "ts": ms, "kind": "read|write"}). ` +
          "Notes listed there light up. See scripts/graph-touch.sh in the plugin repo.",
      );
  }
}
