// Turns the recorded events into sanitized test fixtures in test/fixtures/hooks,
// and lists the hook-contract events not captured yet.
//
//   node experiment/make-fixtures.mjs           write fixtures and report coverage
//   node experiment/make-fixtures.mjs --check   only report coverage
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildFixtures, missingEvents } from "./lib/fixtures.mjs";
import { eventsLogPath, fixturesDir, repoDir } from "./paths.mjs";

const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

if (!fs.existsSync(eventsLogPath)) {
  console.error(`No events recorded yet at ${eventsLogPath}.`);
  process.exit(1);
}

const records = fs
  .readFileSync(eventsLogPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((r) => r.payload && r.payload.hook_event_name);

const missing = missingEvents(records);
console.log(`${records.length} events recorded.`);
console.log(missing.length ? `Still missing: ${missing.join(", ")}` : "Every contract event has been captured.");

if (values.check) process.exit(0);

const fixtures = buildFixtures(records, {
  homeDir: os.homedir(),
  userName: os.userInfo().username,
  replacements: [{ from: path.dirname(repoDir), to: "C:\\work" }],
});

fs.mkdirSync(fixturesDir, { recursive: true });
for (const { name, payload } of fixtures) {
  fs.writeFileSync(path.join(fixturesDir, `${name}.json`), JSON.stringify(payload, null, 2) + "\n");
}
console.log(`\nWrote ${fixtures.length} fixtures to ${fixturesDir}:`);
for (const { name } of fixtures) console.log(`  ${name}.json`);
console.log("\nRead every fixture before committing: the sanitizer catches common secrets, not all of them.");
