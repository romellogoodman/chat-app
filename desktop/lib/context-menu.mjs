// The right-click menu: spelling fixes, cut/copy/paste, Open/Copy Link, Copy/Save Image.
import { app, clipboard, Menu, shell } from "electron";

export function attachContextMenu(win) {
  const wc = win.webContents;
  wc.on("context-menu", (_event, params) => {
    const items = [];
    const section = (...entries) => {
      if (entries.length === 0) return;
      if (items.length) items.push({ type: "separator" });
      items.push(...entries);
    };

    if (params.misspelledWord) {
      const fixes = params.dictionarySuggestions.slice(0, 5).map((word) => ({
        label: word,
        click: () => wc.replaceMisspelling(word),
      }));
      section(
        ...(fixes.length ? fixes : [{ label: "No Guesses Found", enabled: false }]),
        { type: "separator" },
        {
          label: "Learn Spelling",
          click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        },
      );
    }

    if (params.linkURL && /^(https?|mailto):/.test(params.linkURL)) {
      section(
        { label: "Open Link in Browser", click: () => shell.openExternal(params.linkURL) },
        { label: "Copy Link", click: () => clipboard.writeText(params.linkURL) },
      );
    }

    if (params.mediaType === "image" && params.srcURL) {
      section(
        { label: "Copy Image", click: () => wc.copyImageAt(params.x, params.y) },
        // downloadURL with no save path set shows the system Save dialog.
        { label: "Save Image As…", click: () => wc.downloadURL(params.srcURL) },
      );
    }

    const { editFlags } = params;
    if (params.isEditable) {
      section(
        { role: "cut", enabled: editFlags.canCut },
        { role: "copy", enabled: editFlags.canCopy },
        { role: "paste", enabled: editFlags.canPaste },
        { role: "selectAll", enabled: editFlags.canSelectAll },
      );
    } else if (params.selectionText.trim()) {
      section({ role: "copy" });
    }

    if (!app.isPackaged) {
      section({ label: "Inspect Element", click: () => wc.inspectElement(params.x, params.y) });
    }

    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}
