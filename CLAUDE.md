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
Two references in one: a black room with bright colour (lime, coral, mint, silver) and a paper exhibition sheet inside it. One dark theme for light and dark mode.
- Readability first: Funnel at 16px or larger for everything you read or tap (15px only for chart labels, and tabs on the smallest iPhones). Playfair only for titles of 24px or more. No lines behind text.
- Paper sheets hold what you cross out. Each number keeps one colour card everywhere (`tone()`). Lime means "do this" or "done".
- Goal pictures hang on four columns on the Board, never in even rows. No tilted or overlapping cards.
- Change colours only at the top of `style.css`.
