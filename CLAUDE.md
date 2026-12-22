# Lap

Personal tracker for one iPhone, opened from the Home Screen. Live at https://marobachraty-rgb.github.io/lap/ (GitHub Pages, `main`, root folder). Pushing to `main` publishes it.

## Rules
- Plain HTML, CSS and JavaScript. No build step, framework, analytics or server.
- All data stays on the phone, in IndexedDB (`lap` > `kv` > `state` and `photos`).
- Never break or delete saved data. New fields must be optional, and `clean()` must keep them: it drops every field it doesn't know. Old backups must still restore.
- Raise the `CACHE` number in `sw.js` on every release, or phones never get the new files. Add new files to `FILES` there too.
- Test in Playwright WebKit at iPhone size before publishing: log, reload, backup and restore, open offline, and update from the live version with data already saved.
- Never commit backup files (`lap-backup-*.json`) or test files.
- Commit with the GitHub noreply address.

## How it works
- Daily tasks: `state.tasks` is one list that repeats every day. `state.days[date].t` holds the ids crossed out that day. A removed task gets an `ended` date, so earlier days stay correct.
- Put numbers in input fields with `plain()`, never `fmt()`, and read them with `toNum()`.
- Nothing from the example may reach saved data. `dropUndo()` runs when the example opens or closes.
- iOS can close the database in the background. `save()` reconnects once.

## Look
An exhibition sheet: paper, ink, one mauve, Playfair for headings and tasks, Archivo for the rest. Four columns with hairlines; the top cells, pictures and tabs sit on them. Square corners, no shadows, no cards, no icons where a word works. Change colours only in `:root` in `style.css`, and check dark mode.
