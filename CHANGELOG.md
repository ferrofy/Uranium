# Changelog

## 1.0.0

First public release of Uranium for Windows x64.

### Agents and accounts

- Antigravity, Codex, GitHub Copilot and Kiro start in that priority order. Drag cards in **Agent Health** to change the order.
- Each provider has a Windows account and can use a separate WSL account. **Account 2 Login** and **Copy Link** in the WSL panel use a native Linux CLI. The second account runs its tasks in the same distribution.
- **Add Agent** handles runtime selection. **Edit** controls names, roles, hex colors, available models and effort levels.
- The red **Stop WSL** control asks before shutting down all distributions. **Start WSL** resumes account checks. On normal exit, Uranium stops its dedicated distribution if used and any other distributions it started.

### Running tasks

- **One Go** runs a shared task on the first selected agent and hands it off at 10% remaining quota by default. **Parallel** runs multiple agents together and can use other connected accounts for quota recovery.
- `Continue.md` records progress for the next agent. `Stopped.md` records a pause when nobody can take over. Uranium preserves unrelated project documents with either filename.
- Short follow-ups use the relevant previous brief and progress. The command menu formats provider-specific commands, including Antigravity `/swarm` and Copilot fleet mode.
- Retryable connection failures wait one minute between attempts, up to ten retries.

### Workspace and storage

- The home screen lists agents vertically beneath the prompt, with status, quota and edit controls for each account. The footer shows CPU and RAM usage.
- **Chat**, **Communication**, **Agents_Pvt** and **Work** separate task status, messages, notes and individual inputs and outputs.
- Drafts survive navigation and restarts. Deleting a chat removes its folder, notes and communication records.
- Repository builds keep history, settings and account records outside the packaged application. See [Backup and restore](docs/BACKUP_AND_RESTORE.md).

[Release notes](docs/RELEASE_NOTES_1.0.0.md) · [Getting started](docs/QUICKSTART.md) · [Security guide](docs/SECURITY_GUIDE.md)
