# Backup and restore in Uranium 1.0.0

**Close Uranium before copying or replacing files.** Keep a private backup of the old `History/`, `User_Data/`, `Data/` and `Agents/` folders before replacing an executable. Back up any existing root data and `.uranium/` too. A backup belongs outside the checkout and outside the release folder.

## Back up an existing installation

**Repository build.** Keep the existing `release/Uranium-win32-x64/` in place. From the repository root, install dependencies and start the new source build.

```powershell
npm ci
npm start
```

Uranium looks for the old runtime folders on startup. The packaging script runs the same migration before replacing the build. After checking the migrated data, close the app and run `npm run package` to rebuild `release/Uranium-win32-x64/Uranium.exe`.

**Standalone build.** Keep the old executable folder intact. Unpack the new app into a separate writable folder. With both apps closed, copy the old runtime folders into the new folder before first launch. Leave the new `resources/` intact. If the old app used the Electron user-data fallback, check that location for the profile. The automatic repository migration does not scan arbitrary installs.

## Where the data goes

| Old folder inside the repository build | New location at the repository root |
| --- | --- |
| `History/` | `History/<project>/<chat>/`, including `No_Project/` |
| `User_Data/` | `User_Data/` with project index, profile, registry, state and settings |
| `Data/` | `Data/<provider>/Agent_N/` with local sign-in state |
| `Agents/` | `.uranium/Agents/` for editable instructions and agent files |

- Existing root files take precedence. Uranium matches projects by ID or path and imports valid chats whose IDs are missing from the current index. It preserves each imported chat ID and chooses a free folder name on collision.
- Uranium copies missing Markdown instructions from the old agent tree. It uses the current sign-in templates.
- After copying, Uranium moves the original folders to a unique directory under `.uranium/legacy-release/`. This archive can contain duplicate, unindexed or conflicting files, including account data. Keep it private.
- If startup reports an unreadable root `User_Data/projects.json`, close Uranium and restore a valid index from a matching backup before retrying.

## Restore a backup

Close Uranium. Keep a separate copy of the current installation before restoring. Restore the matching history and project index together, then restore agent settings and instructions from the same backup. Never copy a private profile into a public ZIP. Provider sessions can require a fresh login.

## Check the result

1. Open a known chat. Check **Communication**, **Agents_Pvt** and **Work**. Older chats may have less detail.
2. Open **Agent Health** and choose **Rescan**. Check the Windows or WSL badge and sign in again if required.
3. Review **One Go** and the workspace threshold. New profiles start at 10%. Select **Parallel** to run selected agents together.
4. In **Edit**, confirm each agent’s color, model and effort. Per-agent preferences live in `User_Data/user_settings/<agentKey>.json`.
5. Use **Setup** to revisit onboarding. Opening Setup leaves your chats in place.

See [release notes](RELEASE_NOTES_1.0.0.md), [WSL account setup](WSL_MULTI_ACCOUNT.md) and [recovery steps](TROUBLESHOOTING.md).
