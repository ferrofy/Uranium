# Uranium 1.0.0 module map

Use this index to find the code responsible for a behavior. For a walkthrough of a prompt, see [architecture](ARCHITECTURE.md).

## Application and bridge

| Path | Responsibility |
| --- | --- |
| `Backend/Main/main.cjs` | Electron lifecycle, windows, sender checks and version updates |
| `Backend/Main/systemUsage.cjs` | Machine-wide CPU and physical memory measurements |
| `Backend/Main/splash.cjs` | Splash preload that renders startup status |
| `Backend/Bridge/preload.cjs` | Workspace IPC calls and event subscriptions |
| `Backend/Bridge/ipcHandlers.cjs` | Operation validation, dialogs and main-process dispatch |
| `Backend/Bridge/loginUrls.cjs` | Provider URL allowlists and login code extraction |
| `Versions/check.cjs`, `Versions/source.json` | Manifest request, version comparison and pinned repository link |

## Execution

| File under `Backend/` | Responsibility |
| --- | --- |
| `Engine/AgentEngine.cjs` | One Go and Parallel scheduling, account state, cancellation, retries, work snapshots and quota refresh |
| `Engine/HandoffManager.cjs` | Quota windows, fallback choice, handoff claims and recovery files |
| `Engine/DependencyQueue.cjs` | Dependency resolution, cycle checks and failed or timed-out waits |
| `Engine/directives.cjs` | Parse and strip WAIT, ASK, HANDOFF and PVT_WRITE directives |
| `Engine/promptBuilder.cjs` | User brief, slash prefix, instructions, role and prior progress |
| `Engine/duration.cjs` | Elapsed time calculations |
| `Providers/catalog.cjs`, `Providers/detector.cjs` | Provider definitions, default colors and executable discovery |
| `Providers/authRunner.cjs` | Login, account probes, quota, model discovery and task execution |
| `Providers/commands.cjs`, `Providers/slashCatalog.cjs` | CLI arguments, supported commands, provider aliases and formatting |
| `Providers/github.cjs` | Copilot status, quota and model RPC |
| `Providers/parsers.cjs` | Provider output, effort levels, model availability and error classification |
| `Providers/silentExec.cjs` | Child processes, bounded output, cancellation and WSL dispatch |

## Storage

| File under `Backend/Storage/` | Responsibility |
| --- | --- |
| `paths.cjs`, `fsAtomic.cjs` | Writable roots, directory checks and atomic file writes |
| `releaseMigration.cjs` | Import old repository builds and archive original runtime data |
| `UserProfileStore.cjs`, `UserSettingsStore.cjs` | Onboarding, workspace defaults and per-agent preferences |
| `AgentsRegistryStore.cjs`, `AgentsStateStore.cjs` | Agent order and role metadata, connection state and quota snapshots |
| `HistoryStore.cjs` | Project index, summaries, transcripts, rename and chat folder deletion |
| `InstructionsStore.cjs` | Linked and imported Markdown instructions, up to 64 KiB per file |
| `InterAgentLog.cjs` | Structured communication and Markdown log |
| `AgentsPvtGuard.cjs` | Note writes, file snapshots, locking and restoration |

## Renderer

| Folder under `GUI/` | Start here |
| --- | --- |
| `App/` | `main.tsx` mounts React. `App.tsx` owns routes, workspace state, events and drafts. `ChatModals.tsx` handles rename and delete. |
| `Common/` | Shared types, workspace context, provider metadata, IPC wrappers, reusable controls and CSS tokens |
| `Onboarding/` | `OnboardingView.tsx` handles detection, login actions and WSL Account 2 setup. |
| `AgentHealth/` | `AgentHealthView.tsx` manages ordering, workspace threshold and refresh. Card, strip and modal components display status and edit settings. |
| `SearchBox/` | `SearchBox.tsx` submits prompts. `PerAgentInputs.tsx` and `CommandPalette.tsx` handle separate briefs and commands. |
| `ChatView/` | `ChatView.tsx`, `MessageCard.tsx` and `LiveActivityStrip.tsx` show the conversation. `CommunicationTab.tsx`, `AgentsPvtTab.tsx` and `WorkTab.tsx` show the other views. |
| `Sidebar/`, `Header/`, `Footer/` | Projects, chat navigation, instructions, window controls and update notices |

## Runtime and distribution

| Path | Responsibility |
| --- | --- |
| `Agents/` | Factory task and sign-in templates for the four providers |
| `WSL/wslBridge.cjs` | Linux CLI checks, path conversion, working-directory validation, process I/O, device login and distribution shutdown |
| `WSL/setup.sh`, `WSL/login.sh` | Read-only diagnostics and optional terminal sign-in |
| `Backend/Native/` | Windows helper sources and build script |
| `Backend/Scripts/` | Package allowlist, runtime verification, icons and shortcuts |
| `tests/` | Node tests and the simulated Playwright Electron suite |
| `tools/render-hero.cjs` | Hero video generation |

[Contributing](../CONTRIBUTING.md) · [Security guide](SECURITY_GUIDE.md)
