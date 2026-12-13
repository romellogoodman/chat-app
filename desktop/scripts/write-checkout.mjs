// Records where this checkout lives, so the packaged app can start its Next.js server from it.
import fs from "node:fs";
import path from "node:path";

const desktop = path.resolve(import.meta.dirname, "..");
const root = path.resolve(desktop, "..");
fs.writeFileSync(path.join(desktop, "checkout.json"), JSON.stringify({ root }, null, 2) + "\n");
console.log(`checkout.json → ${root}`);
