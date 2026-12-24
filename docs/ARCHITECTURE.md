# Uranium 1.0.0 architecture

Uranium is a Windows x64 Electron application. React renders the workspace. The Electron main process owns the engine, file access and provider processes.

## Startup and IPC

1. `Backend/Main/main.cjs` acquires a single-instance lock and opens the splash screen. It starts an asynchronous manifest check through `Versions/check.cjs`.
2. `resolvePaths` selects the writable root. Engine initialization ensures directories, migrates prior repository data and loads the project index. The main process starts a background account refresh.
3. The renderer obtains `view` and signals `workspaceReady`. The splash closes and the workspace appears. A fresh profile starts in **Setup**.
4. The version checker compares the current package version against the stable manifest. It omits credentials, disables caching, rejects redirects and uses a five-second timeout. Failed checks retry after one minute. An available update opens a notice with a manual repository link.

The sandboxed preload exposes `window.uranium.call(op, args)`, `listen(callback)` and `onEvent(callback)`. Main checks the sender, main frame and local page URL. The bridge validates operation arguments. The `changed` event requests a new snapshot, while `agent-event` carries incremental status. Chat views scope live activity to the project and chat.

## System usage and WSL lifecycle

The footer polls the main process every two seconds. It calculates CPU usage from system time deltas across logical processors and RAM usage from total and free physical memory. The samples stay local.

Account 2 uses WSL. The engine checks native Linux executables and scopes login and quota state to the runtime and distro. On normal exit the bridge terminates the dedicated distro if used and custom distros started during this session. A manually confirmed shutdown stops all distributions and blocks automatic Linux probes until the user resumes WSL.

## One prompt through the system

1. `SearchBox` sends a shared prompt or a map of agent prompts through `sendPrompt`. The engine validates the project, target accounts and input before dispatch. The renderer receives the chat and prompt identifiers while the run continues.
2. **One Go** orders the selected agents by priority. A common brief starts on the first agent, with the others available for handoff. Per-agent briefs run in sequence. **Parallel** starts the selected tasks together and supports dependencies through `DependencyQueue`.
3. `promptBuilder` keeps the explicit brief central and treats the project name as a label. It adds the role, access rules, instructions, collaborator context and any prior progress. A native slash command goes at the beginning of the prompt.
4. The runtime selects a provider executable on Windows or in the configured WSL distro. Model and effort choices are checked against provider data. `commands.cjs` builds arguments and input, and provider parsers interpret output and classify errors.
5. Progress updates feed **Chat** and **Work**. `InterAgentLog` records communication. Explicit private-note directives go through `AgentsPvtGuard`. Chat detail and summary data are saved separately.
6. On completion, the engine records elapsed time, clears active status and publishes an updated view. When a chat is deleted, the engine stops active work and prevents late callbacks from recreating its history.

## Recovery and quotas

| Condition | Behavior |
| --- | --- |
| Retryable provider error | Wait 60 seconds before another attempt, up to 10 retries. Stop cancels the wait. |
| Reported quota at or below the workspace threshold, or quota exhaustion | One Go follows selection order. Parallel can use any eligible connected account. A leading exact account mention in Common restricts both modes to that account. |
| Replacement found | Write `Continue.md`, claim the handoff and pass the original goal, progress and remaining work to the replacement. |
| No replacement available | Record `Stopped.md`. A pending in-memory handoff can resume after a quota refresh. |
| Quota refresh | Every 60 seconds while a run is active and every 600 seconds while idle. The user can also choose **Agent Health → Refresh**. |

Handoff state is keyed by project. Each claim token distinguishes the current handoff from stale requests. A new task can supersede an earlier recovery. Attached projects store handoff files in the project directory and default to `turbo`. **No Project** requests `plan` access and keeps these files inside the individual chat directory. Provider permission enforcement varies.

## Persistence

Source and repository builds use the repository root. A standalone executable normally uses its own directory. A packaged app can fall back to Electron’s user-data directory if the preferred location is read-only.

| Location | Owner and contents |
| --- | --- |
| `User_Data/user_profile.json` | `UserProfileStore` tracks onboarding and user metadata. |
| `User_Data/workspace_settings.json` | `UserSettingsStore` stores defaults including `one_go`, 10% and `UraniumAgents`. |
| `User_Data/user_settings/<agentKey>.json` | Per-agent color, runtime, distro, account slot, model and effort |
| `User_Data/agents_registry.json`, `User_Data/roles.json` | Agent records, ordering and role presets |
| `User_Data/agents_state.json`, `Data/<provider>/Agent_N/auth.json` | Runtime-specific sign-in and quota snapshots |
| `User_Data/projects.json` | Project registrations, selected agents and chat summaries |
| `History/<project>/<chat>/` | `chat.json`, `Communication.json`, `Inter_Agent_Communication.md` and `Agents_Pvt/` |
| `.uranium/Agents/` | Editable agent files in a repository. Standalone builds use `Agents/` under the writable root. |
| `.uranium/legacy-release/` | Archived runtime folders from earlier repository builds |
| Renderer local storage | Unsent drafts and UI preferences |

[Module map](MODULES.md) · [WSL accounts](WSL_MULTI_ACCOUNT.md) · [Backup and restore](BACKUP_AND_RESTORE.md) · [Security](SECURITY_GUIDE.md)
