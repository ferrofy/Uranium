# Uranium 1.0.0 release notes

Uranium is a Windows x64 desktop workspace for Antigravity, Codex, GitHub Copilot and Kiro. It uses the provider CLIs installed on your computer.

## Install

Extract `Uranium-1.0.0-win32-x64.zip` to a writable folder. Keep the extracted files together and open `Uranium.exe`. The source archive is for developers. See the [quickstart](QUICKSTART.md) for source builds.

1. In **Setup**, connect a Windows account. To add another account for that provider, choose it in **Account 2 · WSL** and use the Linux sign-in controls.
2. Open **Agent Health** and drag agents into your preferred order. The default is Antigravity, Codex, Copilot and Kiro.
3. Choose **No Project** for planning, or attach a trusted project. Type a brief and press **Enter**. The composer collapses so you can follow the task.
4. Check **Work** for each agent’s input, output and runtime. The footer reports CPU and memory usage for the whole system.

## Operational notes

- **One Go** starts with one agent and uses a 10% remaining-quota threshold. **Parallel** can hand off to other connected accounts outside the initial selection.
- Attached projects default to `turbo` access. Depending on the CLI, agents may change files and run commands without requesting approval for each step.
- An existing WSL distribution and native Linux provider CLI are required for Account 2. The app checks the Windows drive mount before starting work.
- Closing Uranium can end processes in its dedicated WSL distribution. Confirming **Stop WSL** affects every distribution. Save work in other sessions first.
- Deleting a chat removes its history folder. Project files and independent backups remain.

[Changelog](../CHANGELOG.md) · [WSL accounts](WSL_MULTI_ACCOUNT.md) · [Troubleshooting](TROUBLESHOOTING.md)
