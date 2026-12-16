# COMMANDS: exact commands that work on this PC (Windows 11, PowerShell). STATUS: NOT FILLED (do this in onboarding)
Fill the project section from the project's own files, and prove each command works once before writing it here.

## Always works (PowerShell)
```powershell
Get-ChildItem                                         # list files (ls works too)
Get-Content path\to\file | Select-Object -Skip 99 -First 80    # lines 100-179 only
Select-String -Path src\*.* -Pattern 'name' | Select-Object -First 10   # search
(Get-Content path\to\file | Measure-Object -Line).Lines                  # line count
<some command> 2>&1 | Select-Object -Last 30          # limit long output
$env:NAME = 'value'                                   # set an environment variable (this terminal only)
Stop-Process -Name appname -Force -ErrorAction SilentlyContinue   # stop YOUR dev app only
```
Not available: `tail`, `head`, `grep`, `sed`, `cat`, `&&`, `export`.

## This project (fill in)
- Data/safety setup to run FIRST (throwaway data folder so real data is never touched): (fill in)
- Fast check after every edit: (fill in, e.g. `cargo check 2>&1 | Select-Object -First 40`)
- Tests: (fill in, e.g. `cargo test 2>&1 | Select-Object -Last 30`)
- Build: (fill in)
- Run: (fill in)

## Git (never push)
```powershell
git status --short
git diff --stat
git switch -c <branch-name>
git add -A ; git commit -m "short message"
```
