# Controls and commands in Uranium 1.0.0

## Compose a prompt

| Control | Effect |
| --- | --- |
| **New Chat** | Opens a blank conversation in the chosen project |
| **New Project** | Opens a folder picker for a development workspace |
| **Common** | Gives the target agents a shared brief |
| **Per-Agent** | Gives each agent a separate text box. Only nonempty briefs are sent. |
| **One Go** | Uses Agent Health priority order. A Common brief starts with one agent. |
| **Parallel** | Launches the targeted agents concurrently |
| **10%** | Edits the workspace handoff threshold, from 0 to 95 percent remaining |
| **Follow up…** | Reopens the composer after a prompt |
| **Stop** | Cancels a running task or its pending retry. Changes already made to files remain. |

The **Auto** indicator means Uranium uses connected agents. Select individual agent chips to control the recipients. In Common, an exact agent key at the beginning of a prompt targets that agent alone. For example, `@Antigravity_Agent_1 /swarm Review the export workflow` addresses the first Antigravity agent. Remove the leading account mention to use the selected chips again.

## Keyboard shortcuts

| Key | In the prompt area |
| --- | --- |
| `Enter` | Send, or insert the highlighted command when the menu is open |
| `Shift+Enter` | Insert a new line |
| `↑` or `↓` | Move through the open menu |
| `Tab` | Insert the highlighted command |
| `Escape` | Leave the current group or dismiss the menu |

Type `/` for commands, `@` for context or agent references, `$` for skills and `#` for references such as `#comm`. Suggestions depend on the provider. The CLI determines which actions it supports.

![Command menu in New Chat](../Images/Previews/slash-commands.png)

### Use swarm in an individual prompt

Choose **Per-Agent**, click the Antigravity text box and type `/sw`. Choose `/swarm` and add the task. For example, `/swarm Review the export interface and list missing tests`.

| Provider | Leading `/swarm` sent to its CLI |
| --- | --- |
| Antigravity | `[swarm] (slashCommand;swarm)` |
| GitHub Copilot | `/fleet`, passed as the CLI switch `--fleet` for programmatic runs |
| Codex and Kiro | Unsupported prefix omitted. The task text remains. |

Choose **Parallel** when you want Uranium itself to start several selected agents simultaneously. A provider’s slash command applies within the receiving CLI.

## Agent Health and Setup

- **Rescan** checks installed tools and account status. **Refresh** checks quotas and pending handoffs.
- Drag agent cards to change priority. Use **Edit** for a custom name, roles, color, model or effort. **Task.md** opens that agent’s standing instructions.
- In **Setup → Account 2 · WSL**, choose a provider and use **Account 2 Login** for terminal sign-in or **Copy Link** to start a live device login. Finish the flow, then choose **Re-check**.
- **Add Agent** is where you set the runtime and WSL distro. The second account always runs in Linux.
- **Stop WSL** asks before shutting down all distributions. **Start WSL** resumes checks. Closing Uranium stops the dedicated distro if used and any other distros it started.
- **Log out** disconnects the Uranium agent locally. Sign out in the provider’s CLI separately if you also want to end its session.

## Handoffs and collaboration

At or below the configured quota threshold, Uranium looks for a successor. One Go uses the selected agents in priority order. An unknown balance does not by itself trigger a handoff. A reported quota error can trigger one even when the balance was unknown.

Parallel can hand off to another connected account outside your initial selection. A leading exact account key in Common restricts both the initial request and any recovery to that account.

If a successor is available, `Continue.md` records the goal, completed work, remaining tasks and context. Otherwise, `Stopped.md` records the pause. Look in the attached project’s root first. Uranium uses the chat folder for No Project or when the project already contains an unrelated document with the same name. Review these files before sharing a folder.

**Communication** shows who sent each order, who received it, the result and the message. **Agents_Pvt** shows each agent’s saved notes. **Work** shows inputs, outputs, timing, runtime and retry status.

## Updates

The footer reports overall CPU and physical RAM usage every two seconds. Hover over RAM to see used and total memory. It also shows the installed version or an update status. **Update** opens the project repository. **Later** dismisses the notice. A failed version check retries after one minute. You can also click the footer status to retry immediately.
