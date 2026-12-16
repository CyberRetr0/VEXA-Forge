# Task queue for VEXA Forge (one SMALL task per line; it does the first unchecked one, checks it, then ticks it)
# Format:  - [ ] what to do, exact file and function || path\to\file :: text that must exist in that file when it is done
# The part after || is optional but strongly recommended: it lets the script catch a false "done".
# Delete these comment lines and the examples below, then write your own.

# Example: - [ ] in src\util.rs add a function slugify(s: &str) -> String, plus one test || src\util.rs :: fn slugify
# Example: - [ ] add the line "build/" to .gitignore || .gitignore :: build/
