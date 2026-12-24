# Common workflows in Uranium 1.0.0

## One shared task with backups

Select the agents who may receive the task. Drag the preferred agent to the first position in **Agent Health**, then choose **One Go → Common**.

```mermaid
flowchart TD
  A[Send the brief] --> B[First selected agent]
  B --> C{Quota at or below threshold or exhausted?}
  C -- No --> D[Agent continues or completes]
  C -- Yes --> E{Eligible selected agent left?}
  E -- Yes --> F[Write Continue.md]
  F --> G[Next agent gets the goal and progress]
  G --> C
  E -- No --> H[Write Stopped.md]
  H --> I[Recheck quota with Refresh]
```

For example, if the first agent has 8% remaining and the threshold is 10%, Uranium looks for the next eligible agent. If that agent later runs low, Uranium can pass the remaining work to a third selected agent. Set a smaller percentage to leave less quota in reserve.

**One Go → Per-Agent** runs separate briefs sequentially. Use Common when you want only the first agent to work unless a backup is needed.

## Divide implementation and review

1. Attach the project and choose **Parallel → Per-Agent**.
2. Give one agent a specific implementation area and another the tests. Agree on the file boundaries in the briefs.
3. Watch **Work** for the inputs, outputs and status of each agent. Open **Communication** to inspect requests and results.
4. Review the resulting changes and run project tests before accepting the work.

## Recover from a failure

| What you see | What to do |
| --- | --- |
| Retrying | Check the connection. Uranium waits 60 seconds between retryable failures, up to ten retries. Use Stop to cancel. |
| Sign-in required | Open Agent Health and sign in to the intended Windows or WSL account. |
| No eligible agent | Check `Stopped.md`. Once a selected account has quota, use **Agent Health → Refresh** and check whether the run resumes. |
| Missing model | Rescan, verify the signed-in account and reopen **Edit**. Use Default when the CLI provides no model list. |
| WSL project inaccessible | Verify the Linux CLI and Windows drive mount using the [WSL guide](WSL_MULTI_ACCOUNT.md). |

## Return to a conversation

Open the chat in **Projects & History**. **Chat** shows replies and a **Follow up…** control. **Agents_Pvt** lets you inspect each agent’s saved notes. Copy any material you need before deleting the chat. Deleting the chat removes its full history folder.

[Detailed commands](COMMANDS.md) · [Troubleshooting](TROUBLESHOOTING.md)
