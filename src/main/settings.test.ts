import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSettings } from "./settings";

describe("readSettings", () => {
  let folder: string;
  let file: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "agent-monitor-settings-"));
    file = path.join(folder, "settings.json");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("uses Ctrl+Alt+A when there's no settings file", () => {
    expect(readSettings(file)).toEqual({ ok: true, settings: { hotkey: "Ctrl+Alt+A" } });
  });

  it("reads the hotkey from the file", () => {
    writeFileSync(file, '{ "hotkey": "Ctrl+Shift+F9" }');
    expect(readSettings(file)).toEqual({ ok: true, settings: { hotkey: "Ctrl+Shift+F9" } });
  });

  it("reads a file saved with a byte order mark, as Windows PowerShell saves it", () => {
    writeFileSync(file, '\uFEFF{ "hotkey": "Ctrl+Shift+F9" }');
    expect(readSettings(file)).toEqual({ ok: true, settings: { hotkey: "Ctrl+Shift+F9" } });
  });

  it("uses Ctrl+Alt+A when the file doesn't set a hotkey", () => {
    writeFileSync(file, "{}");
    expect(readSettings(file)).toEqual({ ok: true, settings: { hotkey: "Ctrl+Alt+A" } });
  });

  it("explains a file that isn't valid JSON, naming the file", () => {
    writeFileSync(file, '{ "hotkey": "Ctrl+Alt+A", }');
    const result = readSettings(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toContain(file);
      expect(result.problem).toContain("isn't valid JSON");
    }
  });

  it.each([['{ "hotkey": 5 }'], ['{ "hotkey": "  " }'], ['{ "hotkey": null }']])(
    "explains a hotkey that isn't a key combination, in %s",
    (text) => {
      writeFileSync(file, text);
      const result = readSettings(file);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.problem).toContain(`"hotkey" in ${file} must be a key combination`);
    },
  );

  it("explains a setting it doesn't know, rather than ignoring it", () => {
    writeFileSync(file, '{ "hotkey": "Ctrl+Alt+A", "port": 47821 }');
    const result = readSettings(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toContain(`Unknown setting "port" in ${file}`);
      expect(result.problem).toContain("AGENT_MONITOR_PORT");
    }
  });

  it.each([["[]"], ["null"], ['"Ctrl+Alt+A"']])("explains a file that isn't a JSON object: %s", (text) => {
    writeFileSync(file, text);
    const result = readSettings(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toContain(`${file} must hold a JSON object`);
  });
});
