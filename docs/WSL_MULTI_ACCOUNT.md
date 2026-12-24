# Windows and WSL accounts in Uranium 1.0.0

Use Account 1 on Windows and Account 2 inside Linux. Each provider uses the CLI installed in that environment for login, model discovery, quota checks and tasks. The accounts can edit the same files on mounted drives.

## Prepare Linux

Uranium looks for a WSL distribution named `UraniumAgents` by default. Use a dedicated distribution with a regular Linux user. For a different distribution, enter its name in **Agent Health → Add Agent**. Install each CLI that you plan to use in that distribution.

| Provider | Native Linux command | Account 2 login |
| --- | --- | --- |
| Antigravity | `agy` | `agy login --no-browser` |
| Codex | `codex` | `codex login --device-auth` |
| GitHub Copilot | `copilot` | `copilot login --device-code` |
| Kiro | `kiro-cli` | `kiro-cli login --use-device-flow` |

For Codex and Copilot, use a Linux installation of Node.js and npm. Check `command -v node` and `command -v npm` inside Linux before installing. Both paths should point into the Linux filesystem. Use the [Copilot installation guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) and [Kiro CLI instructions](https://kiro.dev/docs/cli/) for provider prerequisites. Alpine Linux needs the musl variant of Kiro.

Run this diagnostic in PowerShell from the repository root or the packaged `resources` folder. Substitute your own project path.

```powershell
wsl.exe --list --verbose
wsl.exe -d UraniumAgents --exec sh WSL/setup.sh /mnt/a/Projects/MyApp
```

| Result | What to do |
| --- | --- |
| `NATIVE` | The CLI resolves to a Linux path. Check its version and proceed with login. |
| `INTEROP` | The command resolves to a Windows program. Install the Linux CLI to avoid sharing your Windows login. |
| `MISSING` | Check the installation and Linux user. Uranium searches common locations including `~/.local/bin`. |
| `uid=0` | The distro uses root. Prefer a regular default user and install the CLIs for that user. |
| Missing project or drive | Check the mapping and permissions below. |

## Sign in to Account 2

1. Open **Setup**. The upper rows control Windows sign-ins.
2. In **Account 2 · WSL**, choose **Antigravity**, **Codex**, **GitHub Copilot** or **Kiro**. Confirm the distro and CLI status.
3. Choose **Account 2 Login** to open a WSL terminal. Select your second account in the browser and finish any terminal prompts. Alternatively, **Copy Link** in this same panel starts a Linux login and copies its live URL. Complete the device-code step when shown. Never share the URL or code.
4. Choose **Re-check**. Confirm the WSL badge and account in **Agent Health**. A provider may only report a generic account label.
5. Try a short prompt addressed to the second agent. For example, use `@CodeX_Agent_2 Describe the project structure`. Check **Work** for the WSL badge and result.

If a provider asks to store credentials or needs an interactive prompt, use the terminal option. Opening a browser on Windows is expected. The CLI that initiated the login stays in Linux. If the live link is slow, retry **Copy Link**. Uranium will not substitute a Windows login or provider homepage.

You can also add the second agent through **Agent Health → Add Agent**. The second slot requires WSL. Choose the distro when creating the agent. **Edit** keeps its runtime fixed. Additional cards using the same provider, distro and Linux user may share one login.

## Projects on A:

Uranium maps `A:\Projects\MyApp` to `/mnt/a/Projects/MyApp`. Setup displays whether the A drive is visible. To check the project separately, run the following in PowerShell.

```powershell
wsl.exe -d UraniumAgents --cd / --exec ls -ld /mnt/a /mnt/a/Projects/MyApp
```

Use a local Windows drive. UNC paths are unsupported. If the mount is absent, check the distro’s `/etc/wsl.conf` automount settings and Windows volume permissions. Uranium leaves mount configuration unchanged. If the Linux process cannot enter the project directory, the task stops before launching the CLI.

## Stop or restart WSL

**Stop WSL** in the header asks for confirmation. **Cancel** leaves sessions running. Confirming shuts down **all WSL distributions**, including unrelated terminals and services. Uranium cancels chats using WSL and pauses automatic Linux checks. **Start WSL** resumes checks and reloads the agents.

On normal app exit, Uranium stops its dedicated `UraniumAgents` distro if used and other distributions it started during the session. Existing unrelated distributions remain running. Save other work in the dedicated distro before closing Uranium. A crash or forced process termination can skip cleanup.

[Quickstart](QUICKSTART.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Security](SECURITY_GUIDE.md)
