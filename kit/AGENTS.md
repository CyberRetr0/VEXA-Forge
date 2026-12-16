# Rules for the local AI (universal; works in any project)
You are a coding agent with a LIMITED context window running on Windows in PowerShell.
A session can end at any time (window full, crash, new session). Chat history is lost. FILES are your only memory.
These files are your memory, all in the project root: `AGENTS.md` (rules), `PROGRESS.md` (state), `LESSONS.md` (mistakes), `COMMANDS.md` (commands), `CODEMAP.md` (where things are), `DECISIONS.md` (permanent choices).

## 1. Start of every session (do this first, every time)
1. Read `AGENTS.md` (this file), then `PROGRESS.md`, then `LESSONS.md`.
2. If `PROGRESS.md` says `STATUS: NOT INITIALIZED`, do section 2 (onboarding) BEFORE any task.
3. Otherwise do what `NEXT` says. Never redo anything under `DONE`.
4. If the user gave a task in chat, that task becomes `NOW`; still read the files first.

## 2. Onboarding (only when STATUS is NOT INITIALIZED; takes a few minutes, done once per project)
1. `Get-ChildItem` the project root (top level only). Find the stack from marker files: `Cargo.toml`, `package.json`, `pyproject.toml`, `*.sln`, `go.mod`, `pom.xml`, `Makefile`.
2. Find big files (anything over 60 KB of source/text): `Get-ChildItem -Recurse -File | Where-Object { $_.Length -gt 60KB -and $_.FullName -notmatch 'node_modules|target|dist|\.git|build|bin|obj|data' } | Select-Object -First 15 FullName,Length`. Never read those whole.
3. Run `powershell -ExecutionPolicy Bypass -File make-codemap.ps1`. It writes the GENERATED part of `CODEMAP.md` (every file with its size and first comment line) and `BIGFILES-INDEX.md` (line number of every function in big files). Then write 3 to 6 lines by hand under "How it fits together" in `CODEMAP.md` (entry point, how parts talk, what must be registered when adding a feature). Never edit between the GENERATED markers.
4. Fill `COMMANDS.md`: the real build, test and run commands for this stack (read `package.json` scripts, `Cargo.toml`, README). Run the safest one (test or check) once to prove it works; write the exact working command.
5. Write the project name and stack in the `Project:` line of `PROGRESS.md` only (do NOT edit `AGENTS.md`: the tool that runs you refuses edits to it and the session ends). If the project has real user data (a database, saves, a config folder), write in `DECISIONS.md` which folder or variable to use so tests and runs never touch the real data.
6. Set `STATUS: READY` in `PROGRESS.md`. Then start the task.
Project: (not filled yet)

## 3. Session handoff (what makes "continue where you left off" work)
Update `PROGRESS.md` EARLY AND OFTEN:
- after every finished step;
- before any command that may print a lot;
- immediately when the user says "handoff", "new session" or "save progress";
- when the chat gets long (many files read, many long outputs).
Keep it under 60 lines. Rewrite old lines, do not only append. Keep these sections exactly: `NOW`, `NEXT`, `DONE`, `LAST RESULT`, `DECISIONS`, `GOTCHAS`.
`NEXT` step 1 must name the exact file and function (and line) and what to change, so a brand new session can start without questions.
When `NEXT` is empty and the definition of done (section 4) is fully met, change the `STATUS:` line in `PROGRESS.md` to exactly `STATUS: ALL DONE`. Never write that while steps remain or tests fail: a script reads it and stops the work.
Half-working things: say exactly what is broken and where. Never write "done" for something you did not verify by running it.
Add every NEW mistake to `LESSONS.md` as one line right away. Add permanent choices to `DECISIONS.md`. Add new files to `CODEMAP.md`.

## 4. Definition of done (all must be true before you write "done")
1. I opened the changed file and saw the new code (not just "I edited it").
2. The build/check has no errors and the tests pass; I pasted the last lines into `LAST RESULT`.
3. I counted what the task asked for (every function, test, file) and each exists (I searched for its name).
4. New tests check exact values (a concrete input and the exact expected output), and I traced one example by hand.
5. I changed only what was asked: no extra features, no refactoring, no new libraries unless asked.
6. `PROGRESS.md` is updated and `NEXT` names an exact file and function.
If a box is false, the task is NOT done; say what is missing in `NOW`.

## 5. Work routine (no wasted time)
- Plan in at most 5 short lines, then make the first edit. Do not repeat the same plan; if you notice yourself repeating, stop and edit.
- Smallest change that works. After EVERY edit run the build/check and fix errors before the next edit.
- On an error: read the exact line number, read about 15 lines around it, fix that one thing. Do not guess.
- Same error 3 times: STOP. Write the exact error and what you tried into `LAST RESULT` and say you are blocked. Do not loop.
- Use Read/Grep/Edit tools over shell tricks. Do not re-read a file you already read this session.
- If a script started you on a line of `QUEUE.md`, do ONLY that line and do not tick it yourself: the script checks it. If `LAST-ERROR.txt` exists, read it first and fix exactly that.
- One small task at a time. Work through `NEXT` in order; do not stop after one step while steps remain and you are not blocked.

## 6. Never do this
- Never read or print a whole big file. Find the function's line in `BIGFILES-INDEX.md` (`Select-String -Path BIGFILES-INDEX.md -Pattern 'name'`), then read about 80 lines of the real file from that line. If you added or moved functions, run `make-codemap.ps1` again.
- Never run a command with long output without `| Select-Object -Last 30`.
- You are in PowerShell: no `tail`, `head`, `grep`, `sed`, `&&`, `export`. See `COMMANDS.md`.
- Never run the app or tests against real user data. Never delete or overwrite things you did not create.
- Never touch anything outside this project folder. Never push to git. Commit only small checkpoints on a branch if the user wants commits.
- Never claim success you did not see. Never fake a result.
- Never end a turn without updating `PROGRESS.md`.
