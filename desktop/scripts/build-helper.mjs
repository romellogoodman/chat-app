// Builds Chat Dictation.app, the Swift helper behind Dictate anywhere (helper/ChatDictation.swift),
// into helper-build/, where `npm start` finds it and electron-builder copies it into
// Chat.app/Contents/Resources (extraResources in electron-builder.yml).
//
//   node scripts/build-helper.mjs          build if the source changed, then check it
//   node scripts/build-helper.mjs --force  build anyway
//
// It builds only when the source, Info.plist, this script or the compiler changed (helper-build/
// stamp.json). That matters: macOS keeps the helper's Accessibility grant against its signature,
// an ad-hoc one whose hash is the binary's, so a needless rebuild that came out different would
// make the person grant it again. Then it runs the helper's --self-test (the hold's rules).
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const desktop = path.resolve(import.meta.dirname, "..");
const source = path.join(desktop, "helper", "ChatDictation.swift");
const plist = path.join(desktop, "helper", "Info.plist");
const outDir = path.join(desktop, "helper-build");
export const HELPER_APP = path.join(outDir, "Chat Dictation.app");
const exe = path.join(HELPER_APP, "Contents", "MacOS", "chat-dictation");
const stampFile = path.join(outDir, "stamp.json");
const IDENTIFIER = "com.romellogoodman.chat.dictation";
const MIN_MACOS = "13.0";

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

if (process.platform !== "darwin") {
  console.log("build-helper: not macOS; Dictate anywhere is Mac-only, skipping.");
  process.exit(0);
}

let compiler;
try {
  compiler = run("xcrun", ["swiftc", "--version"]).trim();
} catch {
  console.warn("build-helper: no Swift compiler (install Xcode's command line tools: xcode-select --install). Dictate anywhere will be off.");
  process.exit(0);
}

const arch = process.arch === "arm64" ? "arm64" : "x86_64";
const stamp = crypto
  .createHash("sha256")
  .update(fs.readFileSync(source))
  .update(fs.readFileSync(plist))
  .update(fs.readFileSync(import.meta.filename))
  .update(compiler)
  .update(arch)
  .digest("hex");

const current = (() => {
  try {
    return JSON.parse(fs.readFileSync(stampFile, "utf8")).stamp;
  } catch {
    return null;
  }
})();

const signed = () => {
  try {
    run("codesign", ["--verify", "--strict", HELPER_APP]);
    return true;
  } catch {
    return false;
  }
};

if (process.argv.includes("--force") || current !== stamp || !fs.existsSync(exe) || !signed()) {
  fs.rmSync(HELPER_APP, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.copyFileSync(plist, path.join(HELPER_APP, "Contents", "Info.plist"));
  run("xcrun", ["swiftc", "-O", "-swift-version", "5", "-target", `${arch}-apple-macos${MIN_MACOS}`, source, "-o", exe]);
  // Ad-hoc, with a fixed identifier, Info.plist sealed in.
  run("codesign", ["--force", "--sign", "-", "--identifier", IDENTIFIER, "--options", "runtime", HELPER_APP]);
  fs.writeFileSync(stampFile, JSON.stringify({ stamp, compiler, arch }, null, 2) + "\n");
  console.log(`build-helper: built ${path.relative(desktop, HELPER_APP)}`);
} else {
  console.log("build-helper: up to date");
}

// The hold's rules, run by the binary just built.
try {
  run(exe, ["--self-test"]);
} catch (error) {
  console.error(String(error.stdout ?? error));
  console.error("build-helper: the helper's self-test failed");
  process.exit(1);
}
// Printed so a changed signature (a new Accessibility grant) is easy to notice.
const info = spawnSync("codesign", ["-dvvv", HELPER_APP], { encoding: "utf8" });
const cdhash = /CDHash=(\w+)/.exec(info.stderr ?? "")?.[1];
console.log(`build-helper: self-test passed; CDHash ${cdhash ?? "unknown"}`);
