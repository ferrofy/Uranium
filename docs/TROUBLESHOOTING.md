# Troubleshooting Uranium 1.0.0

Start with **Agent Health**. **Rescan** checks installed CLIs and account status. **Refresh** checks quota and pending handoffs for the selected project. **Work** shows the input, output and most recent status for each agent.

## A chat is waiting or stopped

| Symptom | Action |
| --- | --- |
| Retry countdown | Restore connectivity. Uranium waits 60 seconds between attempts for errors classified as retryable, up to 10 retries. **Stop** cancels the wait. |
| Authentication error | Check the agent’s runtime and reconnect the intended account. Expired sign-ins need user action. |
| Quota at or below the threshold | In One Go, check that another eligible agent was selected. The default workspace threshold is 10%. |
| `Stopped.md` | No eligible replacement was available. After quota returns, use **Refresh** while this session is open. |
| Empty or unfinished output | Open **Work** for the affected agent. Expand the error in **Chat**, inspect changes already made in the project, then retry only the unfinished work. |
| Footer says Offline or Update unavailable | The version check failed. It retries after a minute. Select the footer status to retry sooner. This check is separate from an agent task. |

Uranium refreshes quota every minute during runs and every ten minutes while idle. Providers can omit quota data. A missing value means unknown.

For an attached project, look for `Continue.md` and `Stopped.md` at the project root. If a project document already uses that name, check the chat folder in `History/`. For **No Project**, check the individual chat folder in `History/No_Project/`. The files summarize the task for recovery. After restarting the app, open the chat, review the last handoff and send a follow-up with the remaining work. A new prompt supersedes pending recovery for that project.

If a very long Antigravity or Kiro prompt fails before the CLI starts on Windows, try a shorter brief. The assembled command can exceed the Windows argument limit once instructions, communication and notes are included. Split the task or refer to a specification file inside the attached project.

## Copilot fails to start

1. In PowerShell, run `where.exe copilot`. Uranium skips the editor’s `copilot-shim`. Check that a standalone CLI is available.
2. Use **Agent Health → Rescan**. Sign in to Copilot on the intended Windows or WSL runtime.
3. In **Edit**, choose **Default** for the model and effort to rule out unsupported combinations. Test with a short prompt.
4. If the account is unexpected, check for provider environment settings in that runtime. Keep tokens and sign-in codes out of screenshots and bug reports.

## Models or effort levels are missing

Confirm the runtime badge and sign-in, then reopen **Edit**. Set the runtime and distro in **Add Agent** when creating a card. The selected CLI supplies the catalog. Choose an available model before selecting its effort. If only **Default** is present, check whether the CLI can list models for this account. The catalog can differ between Windows and WSL and between accounts.

## Copy Link starts the wrong account

Use the **Account 2 · WSL** selector in Setup. The four rows above it are Windows accounts. Choose Codex in the WSL panel and use its **Copy Link**. If no live URL appears, retry or use **Account 2 Login** to see the terminal. If WSL is paused, choose **Start WSL** first. Verify that the Linux CLI resolves outside Windows drive mounts. See [WSL diagnostics](WSL_MULTI_ACCOUNT.md).

## WSL cannot open the project

Check `wsl.exe --list --verbose` in PowerShell. Verify the distro name and use a local Windows drive. The [WSL diagnostic](WSL_MULTI_ACCOUNT.md) distinguishes a missing mount from a missing Linux CLI. If the terminal login succeeded but the agent is disconnected, select **Setup → Re-check** or **Agent Health → Rescan**. After explicitly logging out, choose **System Login**.

## Chats or preferences appear missing

- Confirm which copy of Uranium launched. The repository build shares the repository root with source runs. A standalone build normally uses its own folder. A read-only packaged location can fall back to Electron’s user-data directory under `%APPDATA%`.
- Check the matching `History/` tree and `User_Data/projects.json`. The index links chats to their folders. If restoring a backup, close Uranium, save the current state separately and restore the matching data set together.
- After upgrading, check `.uranium/legacy-release/` for the original files. See [migration](BACKUP_AND_RESTORE.md) before moving anything.
- To revisit onboarding, open **Setup**. To show it automatically at the next start, close Uranium and change only `onboarded` to `false` and `onboardedAt` to `null` in `User_Data/user_profile.json`. This preserves chats and existing account settings.
- Unsent prompts use the Electron profile’s local storage. Check the same chat and input mode. Uranium keeps up to 50 drafts for 14 days, with up to 32,768 characters per prompt field. A backup of `History/` alone does not include drafts.

## The packaged app still shows old behavior

A renderer build updates `dist/`. Close the packaged app and run `npm run package` from the repository root to replace the executable and bundled code. If packaging reports unknown files, inspect them and move them to private storage before retrying.

[Quickstart](QUICKSTART.md) · [Security guide](SECURITY_GUIDE.md) · [Contributing](../CONTRIBUTING.md)
