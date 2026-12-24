<p align="center">
  <img src="Images/Logo/uranium.png" width="80" alt="" />
</p>

<h1 align="center">Uranium 1.0.0</h1>

<p align="center">Run coding agents from one Windows workspace.</p>

<p align="center">
  <a href="Video/uranium-hero.webm"><img src="Images/Hero/uranium-hero.png" width="720" alt="Watch the Uranium crystal animation" /></a>
</p>

Give Codex, Antigravity, Kiro, or GitHub Copilot a brief. Start with one agent and let another continue when quota runs low, or divide the work among several agents.

[Quickstart](docs/QUICKSTART.md) · [Changelog](CHANGELOG.md) · [Backup and restore](docs/BACKUP_AND_RESTORE.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)

## Start a chat

Extract `Uranium-1.0.0-win32-x64.zip`, keep the application folder together and open `Uranium.exe`. To launch from source on Windows, use Node.js 22.12 or later and run these commands in the repository root.

```powershell
npm ci
npm start
```

1. In **Setup**, sign in to a provider with its installed CLI. Choose **Continue**. You can connect more accounts in **Agent Health**.
2. Choose **No Project** to ask a question with plan access. Choose **New Project** to attach a folder for development.
3. Select the agents you want to use. **Auto** uses connected agents when you have no explicit selection.
4. Choose a run mode and write a **Common** prompt or separate **Per-Agent** instructions. Press **Enter** to send.

**Check the project and accounts before sending.** Attached projects default to `turbo` access. A provider CLI may edit files and run commands without further approval. Providers may receive prompts and project context. No Project requests plan access from the CLI and uses the chat folder as its working directory. Provider permission behavior varies.

| Run mode | Common prompt | Per-Agent prompts |
| --- | --- | --- |
| **One Go** (default) | The first selected agent starts. The next eligible agent continues if quota runs low. | Agents run their separate briefs in priority order. |
| **Parallel** | Selected agents start together on the same brief. | Agents start together on their own briefs. |

**Who can receive a handoff?** One Go stays within your selection. In Parallel, a quota handoff can send work to another connected account, including one you did not select. To send a Common prompt to one account only in either mode, start it with the exact key, such as `@Antigravity_Agent_2`.

The default order is **Antigravity → Codex → GitHub Copilot → Kiro**. Drag cards in **Agent Health** to set priority. The default handoff threshold is **10% remaining**. At or below the threshold, Uranium writes `Continue.md` with the goal, progress and remaining work when a successor is available. If no one can continue, check `Stopped.md` and use **Agent Health → Refresh** when quota returns.

For a second account, open **Setup → Account 2 · WSL**, choose your provider, then select **Account 2 Login** or **Copy Link** in that panel. Finish sign-in and choose **Re-check**. The second account uses its native Linux CLI for sign-in and work. See [WSL accounts and drive access](docs/WSL_MULTI_ACCOUNT.md).

Agents appear in priority order below the prompt, one per row. Use **Hide** to collapse the list or **Manage** to reorder it. The footer shows system CPU and RAM usage. **Stop WSL** asks before shutting down every distribution. On normal exit Uranium stops its dedicated distribution if used and other distributions it started.

![Workspace, agent priority and system usage](Images/Previews/workspace.png)

## Follow the run

After sending, the composer collapses. Select **Follow up…** to write again. These previews use simulated accounts and a temporary profile.

| Chat | Communication |
| --- | --- |
| ![Task, agent status and replies](Images/Previews/chat.png) | ![Routing, order, result and message](Images/Previews/communication.png) |
| **Agents_Pvt** | **Work** |
| ![Notes for each agent in this chat](Images/Previews/private-notes.png) | ![Per-agent input, output and status](Images/Previews/work.png) |

## Where files live

Source runs and packaged builds inside this repository’s `release/Uranium-win32-x64/` share the repository root when writable. A standalone build uses the writable application folder. A packaged build can fall back to the app’s user-data directory, normally `%APPDATA%\Uranium`.

| Location | Contents |
| --- | --- |
| `History/<project>/<chat>/` | `chat.json`, `Communication.json`, `Inter_Agent_Communication.md` and `Agents_Pvt/` |
| `User_Data/` | Profile, projects, agent registry, roles, saved state and `workspace_settings.json` |
| `User_Data/user_settings/<agentKey>.json` | Individual settings including color, runtime, model and effort |
| `Data/<provider>/Agent_N/` | Local sign-in records. The CLI also manages its own session. |
| `.uranium/Agents/` | Editable tasks and instructions in a repository. Standalone installations use `Agents/`. |
| `.uranium/legacy-release/` | Original runtime folders archived during migration from a repository build |

For attached projects, handoff files normally live in the project root. If an existing document uses the same name, Uranium preserves it and writes the handoff in the chat folder. No Project always uses the chat folder. **Deleting a chat removes that chat folder and its notes.** Project files, independent CLI records and earlier backups remain.

Keep these paths out of public uploads. Review the [security guide](docs/SECURITY_GUIDE.md) before sharing logs, handoff files or a working installation.

## Guides

- [Controls and commands](docs/COMMANDS.md) covers keyboard shortcuts, `/swarm` and the four tabs.
- [Agent guide](docs/AGENT_GUIDE.md) covers identity, colors, models, instructions and coordination.
- [User flows](docs/USER_FLOWS.md) walks through typical runs, retries and quota recovery.
- [1.0.0 release notes](docs/RELEASE_NOTES_1.0.0.md) cover installation and account setup.
- [Architecture](docs/ARCHITECTURE.md) and [modules](docs/MODULES.md) describe the code.
- [Contributing](CONTRIBUTING.md), [security reporting](SECURITY.md) and [community standards](CODE_OF_CONDUCT.md) cover project participation.

## Development

| Command | Purpose |
| --- | --- |
| `npm run build` | Type-check the renderer and build `dist/` |
| `npm test` | Run the Node test suite |
| `npm run smoke` | Run Electron with simulated providers and temporary storage |
| `npm run native` | Rebuild the Windows helper with GCC |
| `npm run package` | Build `release/Uranium-win32-x64/Uranium.exe` |
| `node tools/render-hero.cjs` | Regenerate the hero video with FFmpeg and the npm dependencies |

The startup [version check](https://raw.githubusercontent.com/ferrofy/Server/refs/heads/main/Uranium/Version.json) runs in the background. **Update** opens [FerroFy/Uranium](https://github.com/ferrofy/Uranium) for manual download.
