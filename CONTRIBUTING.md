# Contributing to Uranium

Uranium targets Windows x64. Use Node.js 22.12 or later and npm. GCC for Windows is only needed to rebuild the native helper. WSL and live provider accounts are optional for the simulated desktop tests.

## Get started

```powershell
git clone https://github.com/ferrofy/Uranium.git
Set-Location Uranium
npm ci
npm run build
```

`npm start` builds the renderer and opens the app. In a repository, source and packaged launches share user data. Both can [recover existing profile data](docs/BACKUP_AND_RESTORE.md). Use a separate checkout for experiments that could change your live profile.

## Find the relevant code

| Area | Starting point |
| --- | --- |
| React and TypeScript UI | `GUI/App/App.tsx` and the feature folders under `GUI/` |
| Electron entry and IPC | `Backend/Main/`, `Backend/Bridge/` |
| Scheduling, prompts and handoffs | `Backend/Engine/` |
| CLI detection, authentication and output parsing | `Backend/Providers/`, `WSL/` |
| Settings, history, private notes and migration | `Backend/Storage/` |
| Factory agent templates | `Agents/` |
| Windows packaging and native helper | `Backend/Scripts/`, `Backend/Native/` |

Follow the surrounding CommonJS or TypeScript style. Keep privileged operations in the main process and validate renderer inputs there. Add regression tests using temporary directories and simulated providers. Avoid prompts, credentials and account identifiers from real users.

## Verify changes

| Command | What it does |
| --- | --- |
| `npm test` | Runs Node tests under `tests/` |
| `npm run build` | Checks TypeScript and builds the renderer into `dist/` |
| `npm run smoke` | Builds and launches the Playwright Electron test on a temporary profile |
| `node tests/smoke.cjs --previews` | Runs the smoke test against the existing build and writes screenshots to `Images/Previews/` |
| `npm run native` | Rebuilds `Backend/Native/silent_runner.exe` using GCC |
| `npm run package` | Builds the Windows application under `release/Uranium-win32-x64/` |

Close a running package before rebuilding. Packaging migrates old profile data before replacing its target. Set `$env:URANIUM_SKIP_SHORTCUTS = '1'` in the packaging shell to skip updating shortcuts. Check the resulting files for private data before sharing anything.

## Submit a change

Describe the issue, the behavior you changed and the tests you ran. Distinguish simulated results from live provider or WSL checks. Update the relevant [user guides](README.md#guides) and include sanitized screenshots for visual changes when useful.

For a [bug report](https://github.com/ferrofy/Uranium/issues), include the app version, runtime, steps to reproduce, expected behavior and actual behavior. Report security concerns [privately](SECURITY.md).

[Architecture](docs/ARCHITECTURE.md) · [Module map](docs/MODULES.md)
