# Security and privacy in Uranium 1.0.0

## Before sending a prompt

Uranium runs local provider CLIs. Those tools may send prompts, instructions, project content and prior outputs to their services. Check the selected agents and their accounts before sharing sensitive material.

**Parallel can hand off work to any eligible connected account**, including unselected accounts. Use One Go with an explicit selection to limit handoffs to those accounts. A Common prompt starting with an exact key such as `@Antigravity_Agent_2` stays with that account in either mode.

**Attached projects default to `turbo` access.** Depending on the CLI, this can allow command execution and edits without a separate approval for each step. Review the project and linked instructions first. **No Project** requests `plan` access and uses the chat directory. The provider determines how those permissions are enforced. One Go and Parallel control scheduling independently of access.

Review the output and any existing project changes before retrying a task. A CLI can finish some edits before a network error or quota handoff.

## What to keep private

| Location | Sensitive content |
| --- | --- |
| `History/<project>/<chat>/` | Transcript, prompts, provider responses, messages between agents and private notes |
| `User_Data/` | Profile, project paths, account labels, agent settings, registry and quota state |
| `Data/<provider>/Agent_N/auth.json` | Local authentication status and account metadata |
| `.uranium/Agents/` | Editable task files and Markdown instructions in repository builds |
| `.uranium/legacy-release/` | Original runtime folders from other repository builds, including conflicts |
| Electron local storage | Unsent prompt text and interface preferences |
| `Continue.md` and `Stopped.md` | Goals and progress in the project root, or in the chat folder for No Project and project filename conflicts |

Treat these files as plaintext. Some fields pass through redaction filters, which cannot recognize every secret. Keep tokens, passwords, browser login links and device codes out of prompts and shared logs. Before committing an attached project, check whether its own ignore rules cover handoff files.

**Agents_Pvt** shows saved notes to the workspace user. Agents may read one another’s notes for context. Uranium directs each agent to write only its own notes and attempts to protect and restore the files while agents run. Other processes with filesystem access can also read them. Keep secrets out of these notes.

Deleting a chat removes its active History folder. It leaves project files, migration archives, separate backups and provider-side records outside that folder. Protect backups with the same care as the live profile.

## Accounts and WSL

**Stop WSL** asks before shutting down all distributions. Confirming it ends unrelated shells and Linux services as well. Closing Uranium normally stops the dedicated distro if used and other distros the app started. Keep unrelated work in a separate distro.

- Logging out disconnects the Uranium agent. Use the provider’s own session controls to revoke credentials.
- Additional agents on the same CLI profile can share an account. For a second account, use a native Linux CLI under a regular WSL user. Confirm the runtime badge and account label before starting work.
- Uranium checks for Windows interop binaries and limits the environment values passed to WSL. The Linux user’s own profile and environment still apply. Windows drives mounted in Linux remain accessible according to their permissions.
- If the translated working directory is inaccessible, the bridge stops the task. See [WSL setup](WSL_MULTI_ACCOUNT.md) to check the mount and Linux user.

## Desktop and packaging controls

The Electron windows use sandboxing, context isolation and disabled Node integration. The main process checks the sender and frame for workspace IPC. The bridge restricts external login and download URLs, and project file operations use path checks. These controls apply to the app. Provider processes have their own permissions.

The version check reads the configured manifest without credentials or redirects. It sends no prompt content. The Update button opens the repository for a manual download.

Packaging selects application code, renderer assets, the native helper, provider templates and WSL scripts. Inspect factory files under `Agents/` before distributing a build. Ship the fresh package separately from any runtime folders, credentials, logs and private instructions.

For security reports, see [SECURITY.md](../SECURITY.md).
