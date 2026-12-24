# Unreleased

- API and Pi sessions use shorter built-in guidance when the context window is small or unknown. If a short first message after `/new` still exceeds the window, the sidebar now points to input and model settings. Direct API connections with automatic compaction enabled can retry a rejected first request once with shorter guidance.
- AI Tools adds a leading space when submitting a command to an interactive shell, including inside tmux. This lets zsh users filter those commands with `setopt HIST_IGNORE_SPACE`. Each submission gets a single prefix. Existing spaces, script bodies, drafts and interactive replies stay intact.
- API and Pi tasks now compact and continue by default near the context limit. Existing opt-outs are respected. Direct API connections can also recover from a rejected input during a long tool loop without replaying completed calls. Summaries consume model quota.
- Custom API connections, including Pi custom endpoints, now accept HTTP on LAN addresses and other hosts. Settings warn that HTTP sends keys and messages in plain text. Built-in provider rules are unchanged.
- **Open reader** beside **Copy** opens a finished reply from a live or restored conversation in a movable, resizable window across the Tabby workspace. Switch terminal tabs or hide the sidebar without losing your place. The reader includes a heading list, font controls, a wide view and a link back to the original reply.
- With tmux off, the original terminal stays locked between commands in a task. You can still release it manually.
- Before submitting a new command in that mode, AI Tools clears leftover text at a recognized shell prompt. If it cannot verify the cleared line, it withholds the command. This cleanup skips interactive input and tmux routes.

See [1.5.0](1.5.0.md) for the latest release notes.
