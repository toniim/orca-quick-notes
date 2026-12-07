# Quick Notes for Orca

A Markdown scratch pad in Orca's right sidebar. Keep a note for each terminal tab and one for the workspace. Review the plan your agent printed, then put the note (or a selection) into that tab's prompt with one key.

![Quick Notes: a tab note in Edit and Preview, and the Insert & send menu](media/cover.png)

## What it does

- One note per terminal tab, plus one note for the workspace.
- Edit and Preview. Preview renders headings, lists, task lists, quotes and code. It runs offline and escapes HTML.
- Lists keep going when you press Enter (`-`, `*`, `1.`, `- [ ]`). Enter on an empty item ends the list. Tab and Shift+Tab indent the selected lines.
- Saves by itself 500 ms after you stop typing, when you leave the editor and when the panel closes. The text and the caret come back after a reload.
- Follows Orca's light and dark theme.
- Choose the font family and size of the editor and Preview.
- Copy the note, or a selection, to the clipboard as Markdown. It works without a terminal.
- Insert the note, or the text you selected, into a terminal tab. The text lands in the prompt and is not sent, so you can still edit it. Insert & send also presses Enter.

## Install

**From Orca's plugin list.** Open the plugin list in Orca, find **Quick Notes** (community) and install it. Orca shows the access it asks for before you confirm. From the command line:

```sh
orca plugin install toniim.quick-notes --catalog community --approve <fingerprint>
```

Run the command without `--approve` first to see the fingerprint and the access it asks for.

**From a folder.**

```sh
git clone https://github.com/toniim/orca-quick-notes
orca plugin install ./orca-quick-notes --approve <fingerprint>
```

Then open the **Quick Notes** icon in the right sidebar, or press `Mod+Alt+J`.

## Use

- **Tab notes.** The panel opens on the note of one tab: the last tab you used in this workspace, otherwise the only agent terminal, otherwise the first terminal. Pick another row in the list to switch. A dot marks a note that has text.
- **Agents first.** Agent terminals are listed first with their agent and state (working, blocked, waiting, done). The state updates live. Plain tabs follow.
- **Workspace note.** The last row. Use it for text that belongs to the whole workspace. The footer shows where the note will be sent (`→ title · state`). A tab note always goes to its own tab. For the workspace note, open the footer and choose any tab as the send-to target.
- **Insert.** `Insert note` (or `Mod+Enter`) puts the note into the target prompt. If you selected text in the editor, only the selection is inserted. If the agent is working, the panel asks before it types.
- **Insert & send.** The `▾` next to the button, or `Mod+Shift+Enter`, inserts the text and presses Enter.
- **Copy.** `Copy` (or `Mod+Shift+C`) copies the selection, or the whole note when nothing is selected, as raw Markdown. It does not need a terminal, so it also works in a workspace on a paired Orca server.
- **Font.** The `Aa` button in the panel header sets the font family and size. The same two settings, **Note font family** and **Note font size**, are in Orca Settings for the plugin, and both places always hold the same values. A blank family uses the default font. The size is kept between 10 and 32 px. Preview keeps its own text font until you pick a family, and code blocks always stay monospace.
- **Open.** `Mod+Alt+J` (command `Quick Notes: Open`) shows the panel.
- **Closed tabs.** When a tab closes, its note stays under **Orphaned** with the old title and date. **Open** it, **Bind to tab** (moves the text to a tab that has no text yet) or **Delete** it (asks first). Nothing is deleted without you.

## Limits

- Insert only works for terminals of the workspace that is focused in Orca. Switch to the workspace first.
- Tabs of a workspace hosted on a paired Orca server are not visible to plugins yet. For such a workspace the panel shows a note about it, and the workspace note still works.
- `Mod+Alt+J` opens the panel but cannot put the cursor in the editor. Click the editor to type.
- A note that starts with `!` gets a space in front, because `!` at the start of an agent prompt switches it to shell mode.
- Claude Code folds long pasted text into a short placeholder itself. The text is still in the prompt.
- Orca Chat tabs are not supported. Only terminal tabs can be a target.
- The nav icon is one of Orca's built-in icons; Orca has no way for a plugin to bring its own.

## Access

| Capability | Why it is needed |
| --- | --- |
| `storage:own` | Saves your notes in the plugin's own storage. |
| `settings:own` | Keeps the font family and size you choose. |
| `workspace:read` | Finds the focused workspace and its terminal tabs, and notices when a tab closes. |
| `agent:read` | Shows the agent name and state next to a tab, and picks the only agent as the default target. |
| `terminal:send` | Types the note into the prompt of the target terminal. |
| `workspace:write` | Moves focus to the terminal after an insert, so you can press Enter or keep editing. |

Notes stay on your machine. The plugin makes no network requests.

## Develop

```sh
orca plugin validate .
orca plugin test .
orca plugin dev load . --approve <fingerprint>
```

`panel/` is the plain JS and CSS panel (no build step). `src/worker.ts` is the worker that owns storage and the terminal calls.
## License

MIT
