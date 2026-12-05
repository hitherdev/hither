# Security Policy

Because Hither runs commands and accesses files on people's machines after local approval, we take security reports seriously.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately through one of these channels:

- **GitHub Private Vulnerability Reporting:** [Report a vulnerability](https://github.com/hitherdev/hither/security/advisories/new)
- **Email:** support@hither.dev

Please include enough detail to reproduce the issue:

- The affected surface (hosted Worker, Durable Object broker, local helper, sandbox, permission checks, installer, or web app)
- Step-by-step reproduction instructions or a minimal proof of concept
- Affected OS / runtime versions, if relevant

## Scope

In-scope areas include:

- Bypassing local approval, capability grants, folder scopes, or revocation
- Escaping the helper's Terminal sandbox or default-blocked paths
- OAuth, session, token, or relay isolation bugs in the Worker or `DeviceConnection` Durable Object
- Installer, auto-update, or local daemon privilege/path-handling bugs

Please test only against your own local setup and your own accounts or machines. Do not test against other users' machines or attempt to disrupt `https://hither.dev`.
