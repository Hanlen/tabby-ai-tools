# Unreleased

## Shell history

Direct input in local and SSH terminals now distinguishes shell commands from replies to a running program. The host adds a leading space inside the paste for commands, including after opening blank lines. The command preview preserves that space. Replies and keystrokes keep their original content.

In zsh, `setopt HIST_IGNORE_SPACE` filters these entries after the next command. Separate commands sent on subsequent lines can still enter history. AI Tools leaves existing history and shell settings untouched.

See [1.6.0](1.6.0.md) for the latest release notes.
