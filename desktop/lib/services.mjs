// Finder's "Send to Chat": two Quick Actions (Automator service workflows) in ~/Library/Services.
// Electron gives an app no NSServices provider, so a service can't call into Chat directly; each
// workflow runs one shell line instead, the way other Electron apps do it:
//   Send to Chat           files and folders → `open -b <app id> <paths>` → app "open-file" →
//                          attached to a new chat's draft
//   New Chat with Text     selected text → chat://new?prompt=… → a new chat's draft (never sent)
// They're added from Settings › Shortcuts, never on their own, and turned on by the person in System
// Settings › Keyboard › Keyboard Shortcuts › Services (Finder's Quick Actions menu shows them once
// added). Nothing here imports Electron, so a Node script can write them somewhere to test.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const SERVICES_DIR = path.join(os.homedir(), "Library", "Services");

const xml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The two workflows for the app `appId`: { name, info, wflow } each. */
export function serviceWorkflows(appId) {
  const encode = `osascript -l JavaScript -e 'ObjC.import("stdlib"); function run(){return encodeURIComponent($.getenv("V"))}'`;
  return [
    {
      name: "Send to Chat",
      // Up to 20 items, as the attach dialog takes.
      command: `[ "$#" -gt 0 ] && open -b ${appId} "\${@:1:20}"`,
      sendFileTypes: ["public.item"],
      input: "com.apple.Automator.fileSystemObject",
    },
    {
      name: "New Chat with Text",
      command: `[ -n "$1" ] && open "chat://new?prompt=$(V="$1" ${encode})"`,
      sendTypes: ["public.utf8-plain-text"],
      input: "com.apple.Automator.text",
    },
  ].map((w) => ({ name: w.name, info: infoPlist(w), wflow: documentWflow(w) }));
}

function array(values) {
  return `<array>${values.map((v) => `<string>${xml(v)}</string>`).join("")}</array>`;
}

function infoPlist({ name, sendFileTypes, sendTypes }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSMenuItem</key>
			<dict><key>default</key><string>${xml(name)}</string></dict>
			<key>NSMessage</key>
			<string>runWorkflowAsService</string>
			${sendFileTypes ? `<key>NSSendFileTypes</key>${array(sendFileTypes)}` : ""}
			${sendTypes ? `<key>NSSendTypes</key>${array(sendTypes)}` : ""}
		</dict>
	</array>
</dict>
</plist>
`;
}

function documentWflow({ command, input }) {
  const arg = (i, name, def) =>
    `<key>${i}</key><dict><key>default value</key>${def}<key>name</key><string>${name}</string><key>required</key><string>0</string><key>type</key><string>0</string><key>uuid</key><string>${i}</string></dict>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>AMApplicationBuild</key><string>534</string>
	<key>AMApplicationVersion</key><string>2.10</string>
	<key>AMDocumentVersion</key><string>2</string>
	<key>actions</key>
	<array>
		<dict>
			<key>action</key>
			<dict>
				<key>AMAccepts</key>
				<dict><key>Container</key><string>List</string><key>Optional</key><true/><key>Types</key>${array(["com.apple.cocoa.string"])}</dict>
				<key>AMActionVersion</key><string>2.0.3</string>
				<key>AMApplication</key>${array(["Automator"])}
				<key>AMParameterProperties</key>
				<dict><key>COMMAND_STRING</key><dict/><key>CheckedForUserDefaultShell</key><dict/><key>inputMethod</key><dict/><key>shell</key><dict/><key>source</key><dict/></dict>
				<key>AMProvides</key>
				<dict><key>Container</key><string>List</string><key>Types</key>${array(["com.apple.cocoa.string"])}</dict>
				<key>ActionBundlePath</key><string>/System/Library/Automator/Run Shell Script.action</string>
				<key>ActionName</key><string>Run Shell Script</string>
				<key>ActionParameters</key>
				<dict>
					<key>COMMAND_STRING</key><string>${xml(command)}</string>
					<key>CheckedForUserDefaultShell</key><true/>
					<key>inputMethod</key><integer>1</integer>
					<key>shell</key><string>/bin/zsh</string>
					<key>source</key><string></string>
				</dict>
				<key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
				<key>CFBundleVersion</key><string>2.0.3</string>
				<key>CanShowSelectedItemsWhenRun</key><false/>
				<key>CanShowWhenRun</key><true/>
				<key>Category</key>${array(["AMCategoryUtilities"])}
				<key>Class Name</key><string>RunShellScriptAction</string>
				<key>InputUUID</key><string>6F1C5E1A-2B0C-4C59-9E0B-6B0F3C1A0001</string>
				<key>OutputUUID</key><string>6F1C5E1A-2B0C-4C59-9E0B-6B0F3C1A0002</string>
				<key>UUID</key><string>6F1C5E1A-2B0C-4C59-9E0B-6B0F3C1A0003</string>
				<key>UnlocalizedApplications</key>${array(["Automator"])}
				<key>arguments</key>
				<dict>
					${arg(0, "inputMethod", "<integer>0</integer>")}
					${arg(1, "CheckedForUserDefaultShell", "<false/>")}
					${arg(2, "source", "<string></string>")}
					${arg(3, "COMMAND_STRING", "<string></string>")}
					${arg(4, "shell", "<string>/bin/sh</string>")}
				</dict>
				<key>conversionLabel</key><integer>0</integer>
				<key>isViewVisible</key><integer>1</integer>
				<key>location</key><string>309.000000:305.000000</string>
				<key>nibPath</key><string>/System/Library/Automator/Run Shell Script.action/Contents/Resources/Base.lproj/main.nib</string>
			</dict>
			<key>isViewVisible</key><integer>1</integer>
		</dict>
	</array>
	<key>connectors</key><dict/>
	<key>workflowMetaData</key>
	<dict>
		<key>applicationBundleIDsByPath</key><dict/>
		<key>applicationPaths</key><array/>
		<key>inputTypeIdentifier</key><string>${input}</string>
		<key>outputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
		<key>presentationMode</key><integer>15</integer>
		<key>processesInput</key><false/>
		<key>serviceInputTypeIdentifier</key><string>${input}</string>
		<key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
		<key>serviceProcessesInput</key><false/>
		<key>systemImageName</key><string>NSActionTemplate</string>
		<key>useAutomaticInputType</key><false/>
		<key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
	</dict>
</dict>
</plist>
`;
}

const bundlePath = (dir, name) => path.join(dir, `${name}.workflow`);

/** Whether both workflows are in `dir`. */
export async function servicesInstalled(appId, dir = SERVICES_DIR) {
  const found = await Promise.all(
    serviceWorkflows(appId).map((w) => fs.stat(bundlePath(dir, w.name)).then(() => true, () => false)),
  );
  return found.every(Boolean);
}

/** Writes both workflows into `dir` (replacing older copies) and asks macOS to reread services. */
export async function installServices(appId, dir = SERVICES_DIR) {
  for (const w of serviceWorkflows(appId)) {
    const contents = path.join(bundlePath(dir, w.name), "Contents");
    await fs.mkdir(contents, { recursive: true });
    await fs.writeFile(path.join(contents, "Info.plist"), w.info);
    await fs.writeFile(path.join(contents, "document.wflow"), w.wflow);
  }
  if (dir === SERVICES_DIR) refreshServices();
}

/** Removes the workflows this app added (only those two names). */
export async function removeServices(appId, dir = SERVICES_DIR) {
  for (const w of serviceWorkflows(appId)) await fs.rm(bundlePath(dir, w.name), { recursive: true, force: true });
  if (dir === SERVICES_DIR) refreshServices();
}

function refreshServices() {
  execFile("/System/Library/CoreServices/pbs", ["-update"], () => {});
}
