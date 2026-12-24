# Reporting a security issue

These notes cover Uranium 1.0.0. Include the version you tested even if the issue affects an earlier build.

## Report privately

Use a private contact published by the [maintainer](https://github.com/ferrofy), or the repository’s private vulnerability reporting form if available. Avoid disclosing sensitive details in public issues.

Please include the affected version and Windows or WSL runtime, the impact, and steps to reproduce using a disposable project with simulated data. Describe any workaround you found. Remove credentials, sign-in URLs, device codes, account names, real prompts and local paths from logs and screenshots.

Allow time for investigation and a coordinated fix before publishing details. Report defects in a provider’s own CLI to that provider. If Uranium’s use of the CLI contributes to the problem, describe the integration behavior here too.

## Components covered

- Electron windows, renderer, IPC and external URL handling
- Project access, chat deletion, agent notes, backups and migration
- Authentication state, provider command building and WSL account selection
- Native helper, packaging and version checks

## Operating assumptions

Provider CLIs run under the user’s Windows or Linux account. Attached projects default to `turbo` and may allow changes without further confirmation. WSL agents can access mounted Windows files. Private agent notes and history are local files that other processes with sufficient permissions may read.

See the [security guide](docs/SECURITY_GUIDE.md) for data locations, account boundaries and packaging precautions.
