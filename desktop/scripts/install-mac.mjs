// Install the packaged app (run `npm run build:mac` first; `npm run install:mac` does both).
//
//   node scripts/install-mac.mjs
//
// Moves dist/mac*/Chat.app into /Applications, or into ~/Applications when /Applications can't
// be written to. Moving, not copying: Launch Services registers every copy of a bundle id, and a
// second Chat.app left in dist could be the one the Dock or Spotlight opens. So the dist copy is
// unregistered and the installed one registered. Exits non-zero if there is no build, nowhere to
// put it, or a step fails.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const APP = "Chat.app";
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const desktop = path.resolve(import.meta.dirname, "..");

/** Where the app may go, in order of preference. */
export function installDirs(home = os.homedir()) {
  return ["/Applications", path.join(home, "Applications")];
}

function writable(target) {
  try {
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The first directory we can write to and replace any existing copy in, or null.
 * ~/Applications may not exist yet: it counts when its parent is writable (main creates it).
 */
export function chooseDir(dirs) {
  for (const dir of dirs) {
    const existing = path.join(dir, APP);
    const usable = fs.existsSync(dir) ? writable(dir) : writable(path.dirname(dir));
    if (usable && (!fs.existsSync(existing) || writable(existing))) return dir;
  }
  return null;
}

/** dist/mac*\/Chat.app (mac-arm64 or mac), or throws. */
export function builtApp(dist = path.join(desktop, "dist")) {
  const arch = fs.existsSync(dist) ? fs.readdirSync(dist).find((name) => name.startsWith("mac") && fs.existsSync(path.join(dist, name, APP))) : undefined;
  if (!arch) throw new Error(`No ${APP} under dist/mac*. Run npm run build:mac first.`);
  return path.join(dist, arch, APP);
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with ${result.status ?? result.signal}`);
}

function main() {
  const source = builtApp();
  const dirs = installDirs();
  const dir = chooseDir(dirs);
  if (!dir) throw new Error(`Nowhere to install: cannot write to ${dirs.join(" or ")}.`);
  if (dir !== dirs[0]) console.log(`${dirs[0]} cannot be written to; installing to ${dir} instead.`);
  fs.mkdirSync(dir, { recursive: true });
  const bundle = path.join(dir, APP);
  fs.rmSync(bundle, { recursive: true, force: true });
  // Forget the build in dist if Launch Services ever saw it; a fresh build is unknown, so a failure here is fine.
  spawnSync(LSREGISTER, ["-u", source], { stdio: "ignore" });
  // mv keeps the bundle's symlinks and extended attributes, even across volumes.
  run("mv", [source, dir]);
  run(LSREGISTER, ["-f", bundle]);
  console.log(`Installed ${bundle}`);
  console.log("If Chat was running, quit it (⌘Q) and open it again to get this version.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
