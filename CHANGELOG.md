# Changelog

## 1.0.4

- New **Copy** button next to Insert note, and `Mod+Shift+C`. It copies the selected text, or the whole note when nothing is selected, as Markdown. It works without a terminal, so you can copy a note out of a workspace on a paired Orca server.
- New font settings for the editor and Preview: font family and size. Change them in Orca Settings or with the new `Aa` button in the panel header. The panel updates at once and a wrong value falls back to the default.

## 1.0.3

- Clicking a tab note in the list now also shows that terminal tab in Orca, so the terminal on screen is the one the note is for.
- The editor header names the tab ("Tab · <title>") and the Insert button reads "Insert → <title>", so you can see where a note will go before you insert it.
- Ready for Orca versions that tell plugins which tab is active: the panel then opens that tab's note on its own. It waits while you are typing and saves the current note first.

## 1.0.2

- The panel now says when the tabs of a workspace cannot be listed, which is the case for workspaces on a paired Orca server. The workspace note works there.
- The plugin description now says notes are per terminal tab plus a workspace note.

## 1.0.1

- Tab notes now work in workspaces without a repository identity, such as a workspace on a remote host. Before, the panel showed only "Global note" there.

## 1.0.0

First release.

- Markdown notes in Orca's right sidebar: one per terminal tab and one per workspace.
- Edit and Preview, list helpers, autosave, light and dark theme.
- Scope list with agent terminals first, live agent state and a dot on notes with text.
- Orphaned notes for closed tabs: open, bind to a tab or delete.
- Insert the note or the selection into a terminal prompt; Insert & send also presses Enter.
- Shortcuts: `Mod+Enter`, `Mod+Shift+Enter`, `Mod+Alt+J`.
- Send-to target for the workspace note.
