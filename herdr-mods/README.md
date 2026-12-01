# herdr mods (installed copies live in ~/.config/herdr-app/mods/)

The phone's "tap to open" for the herdr desktop app. Both call `scripts/resolve-ref.mjs`.

- `pc-open`: Ctrl+click on a file path in a terminal. Vault notes open in Obsidian, other files
  in VS Code at the line. Paths herdr can't resolve (vault-relative notes, another repo's files)
  are looked up with the phone's rules. URLs keep herdr's own opener.
- `pc-menu`: herdr's terminal right-click menu (cloned from `menu`) plus "Open …" items for the
  selected text: Jira keys (ABC-454), PRs ("api PR #79", "#105" = the terminal's repo,
  owner/repo#12), file paths (backslash and relative ones too) and URLs.

The layout `main-pc` (a clone of `main`) turns them on: `"link_handlers": ["pc-open"]` and
`"terminal_menu": "pc-menu"`. Back to stock: `herdr-app do layout.select --name main`.
To install from here: copy each folder to ~/.config/herdr-app/mods/, then `herdr-app check` it.

In both mods, set `RESOLVE` to your phone-companion checkout and `NODE` to your node.exe.
