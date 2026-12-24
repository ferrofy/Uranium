# Agent guide for Uranium 1.0.0

## Identify an agent

An agent has a stable key, a display name, an order number and a runtime. Renaming the card changes its label. Use the key for explicit routing and coordination.

| Default agent | Key | Starting role | Color |
| --- | --- | --- | --- |
| Antigravity | `Antigravity_Agent_1` | Backend | `#38bdf8` |
| Codex | `CodeX_Agent_1` | Frontend | `#10b981` |
| GitHub Copilot | `GitHub_Copilot_Agent_1` | Other | `#a855f7` |
| Kiro | `Kiro_Agent_1` | Documentations | `#f43f5e` |

![Agent Health with Windows and WSL agents](../Images/Previews/agent-health.png)

## Configure an account

1. Open **Agent Health** and choose **Add Agent** or **Edit**. Enter a name and roles. Choose a swatch or enter a full hex color such as `#EC4899`.
2. Choose the runtime in **Add Agent**. Account 2 uses WSL for every provider. Enter the distro name and save. The runtime stays fixed in **Edit**. Separate cards in the same runtime may use the same CLI session. Follow [WSL multi-account setup](WSL_MULTI_ACCOUNT.md) to separate Windows and Linux identities.
3. Sign in, use **Rescan**, then reopen **Edit**. Choose a model and an effort available to that account. Save the settings.
4. Drag the cards into priority order for One Go. The percentage in Agent Health applies across the workspace.

The CLI supplies model availability. For example, a particular Antigravity account might report Hydrogen and Helium with effort levels through Extra High. Another account may return different choices. If discovery fails, use **Default** and verify login in the intended runtime.

## Describe the task

Use **Task.md** on a card for persistent responsibilities. Use **Instructions** for reusable guidance shared by all agents, a provider or one agent. **Import .md** copies a Markdown file into Uranium’s managed instructions. **Link .md** reads the external file when available. Check a linked file before using it, especially after someone else edits it.

In your prompt, describe the expected behavior, input, output and acceptance checks. Project names alone are ambiguous. A brief such as “Clipper accepts MP4 files, trims an interval and exports a playable MP4” gives the agent a concrete outcome to verify.

## Coordinate agents

These directives are interpreted in agent responses. Users can give tasks in ordinary language.

| Example output | Effect |
| --- | --- |
| `[[WAIT:Kiro_Agent_1]]` | In Parallel, wait for the target’s result. |
| `[[ASK:CodeX_Agent_1:Which component exports the timeline?]]` | In Parallel, record a question and use the target’s result as context. |
| `[[HANDOFF:Antigravity_Agent_1:Review exporter errors]]` | Record a note to an active collaborator in Communication. Automatic quota handoffs are managed separately. |
| `[[PVT_WRITE:Checked MP4 export on a ten-second sample]]` | Save the responding agent’s note for the current chat. |

**Agents_Pvt** contains explicit working notes. Collaborators can read them for context. Keep credentials and sensitive material out of notes and prompts.

## Find local records

In a repository, per-agent preferences live under `User_Data/user_settings/`. Tasks and instructions are under `.uranium/Agents/`. Chats, notes and communication records are in `History/<project>/<chat>/`. The original CLI can also keep its own login and activity records.

Use **Refresh** to check quotas and pending handoffs. Uranium checks connected accounts once per minute while active and every ten minutes when idle. An unknown balance displays as a dash.

[Controls and slash commands](COMMANDS.md) · [User flows](USER_FLOWS.md) · [Security guide](SECURITY_GUIDE.md)
