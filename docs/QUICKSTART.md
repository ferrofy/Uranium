# First run with Uranium 1.0.0

## 1. Open the app

On Windows x64, keep the application folder intact and launch `Uranium.exe`. From a source checkout, install Node.js 22.12 or later, open PowerShell in the repository root and run the following commands.

```powershell
npm ci
npm start
```

If you already have local data, read [Backup and restore](BACKUP_AND_RESTORE.md) first.

## 2. Connect an agent

In **Setup**, pick a provider. Use **Download** if its CLI is missing, then **Re-check**. Choose **System Login** for an existing CLI session, **Browser Login** to start sign-in, or **Copy Link** to open the sign-in page yourself. Finish any verification the CLI requests.

Choose **Continue**. Open **Agent Health** to verify the account and remaining quota. A dash means Uranium has no usable measurement.

![Setup showing available Windows tools and optional WSL login](../Images/Previews/onboarding.png)

For Account 2, use the **Account 2 · WSL** panel beneath the Windows rows. Select Antigravity, Codex, GitHub Copilot or Kiro. Choose **Account 2 Login** for a Linux terminal or **Copy Link** for a live device login. Finish authentication and choose **Re-check**. Verify the WSL badge before sending work. See [the WSL guide](WSL_MULTI_ACCOUNT.md) for prerequisites.

## 3. Choose where work happens

- **No Project** requests plan access for questions and design discussions. The CLI starts in the chat’s history folder.
- **New Project** attaches a folder on your computer. The default `turbo` setting may let the CLI edit files and run commands without additional approval. Choose a folder you trust and save any unrelated work first.

![New Chat with the project selector and agent list](../Images/Previews/workspace.png)

## 4. Send a specific brief

The default priority is Antigravity, Codex, GitHub Copilot and Kiro. Each agent has a row beneath the prompt. Choose **Manage** to reorder the list. The footer shows system CPU and RAM usage.

Select one or more connected agents, choose **One Go** and **Common**, then describe the input, output and a way to check the result. For example, try this in No Project.

> Design a video tool named Clipper. The user imports an MP4, marks a start and end time, and exports the selected interval. Describe the controls and explain how to reject an end time earlier than the start. Ask me about any missing export requirements.

Press **Enter** to send. The composer collapses and **Chat** shows the task. Open **Work** to check the selected agent’s input and output. Choose **Follow up…** to continue.

To divide the task, switch to **Parallel → Per-Agent** and give one agent the timeline controls and the other the validation tests. Avoid assigning both agents to edit the same file at once. Parallel can hand off work to another connected account when quota runs low. Use One Go with explicit selections if the brief must stay within a specific group.

![Separate briefs for the selected agents](../Images/Previews/chat-per-agent.png)

## 5. Find the conversation later

Open **Projects & History** in the sidebar. Select a chat to revisit its replies, communication, notes and work. Hover over the chat to rename or delete it. **Delete** removes the chat folder and all its contents. Copy anything you want to keep first.

![Chat deletion confirmation](../Images/Previews/delete-chat.png)

[Controls and commands](COMMANDS.md) · [Agent configuration](AGENT_GUIDE.md) · [Troubleshooting](TROUBLESHOOTING.md)
