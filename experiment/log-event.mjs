// User-level, log-only hook. Appends each hook event to events.jsonl as one
// line of JSON. It never prints anything and always exits 0, so it never
// Holds, decides or adds noise to a Session.
import fs from "node:fs";
import { logDir, eventsLogPath } from "./paths.mjs";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  try {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = { unparsed: raw };
    }
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(eventsLogPath, JSON.stringify({ receivedAt: new Date().toISOString(), payload }) + "\n");
  } catch {
    // Logging must never affect the Session.
  }
  process.exit(0);
});
