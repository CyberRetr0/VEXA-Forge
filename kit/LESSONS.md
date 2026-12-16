# LESSONS: mistakes already made. Read at the start of EVERY session (keep it short, under 40 lines). Add one line the moment you make a new mistake.
Format: what went wrong -> the rule.

## Accuracy
- A model ticked a task "done" after running only the OLD tests, with no code written. -> Never say done until you saw the new code in the file, ran the build and tests, and put the output in LAST RESULT.
- Code compiled and passed, but the tests were too weak (a function deleted every `true`/`false` from copied XML and never set the value it was supposed to). -> Tests must check exact values in and out. After writing a function, trace one concrete example by hand.
- The required 3 tests were never added, yet "everything done" was reported. -> Count the deliverables in the task and check each exists by searching for its name.
- A misplaced `)` and an unclosed `{` broke the build after edits. -> After EVERY edit run the check command and fix before the next edit.
- Used a library that was not installed. -> Look in the project's dependency file before using any library. Prefer the standard library. Add dependencies only if the task says so.
- Mixed up two similar variables (a game path vs a tool path). -> Give different paths different names and re-read the line that uses each.

## This PC (Windows, PowerShell)
- `tail`, `head`, `grep`, `sed`, `cat`, `&&` and `export` do not exist in PowerShell and wasted turns. -> Use `Select-Object -Last 30`, `Select-String`, `Get-Content`, `;`, `$env:NAME = 'value'`. Or use the Read/Grep/Edit tools.
- Backslashes in strings: `"C:\dir"` is an escape error in Rust/Python/JS strings. -> Use raw strings (Rust `r"C:\dir"`, Python `r'C:\dir'`) or forward slashes.
- Writing files with many backslashes through a shell one-liner gets mangled. -> Use the edit/write tool.

## Behaviour
- Thinking in circles: the same paragraph repeated for minutes. -> If you restate the same plan twice, stop thinking and make the first small edit.
- Doing index math in your head. -> Write the code, run a test with a concrete example.
- Doing more than asked (extra features, refactors). -> Do exactly the task. Mention other ideas in PROGRESS.md under GOTCHAS, do not build them.
- Re-reading the same rule files again and again. -> Read once at session start.

## Safety
- A test run without a separate data folder once wiped real user files. -> Before running tests or the app, make sure it uses a throwaway data folder (see DECISIONS.md / COMMANDS.md). Never run against real user data.
