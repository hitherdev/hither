# Report a Hither problem

Offline machines, missing permissions, blocked paths and sandbox refusals are expected; see [troubleshooting](troubleshooting.md) instead of reporting them.

If Hither fails unexpectedly or the person has feedback about Hither, call `help` with `action: "report"`, a short `summary` and `details` describing what you tried, what you expected and what happened. Include `deviceId` if you know which machine was involved. Hither files a private GitHub issue and returns a reference. Tell the person when it was filed and give them the reference.

Hither doesn't log your prompts, commands or tool arguments, so describe what the person was trying to do in your own words. That context is what helps us find the problem. Leave out personal data, paths, commands, logs, file contents, credentials and setup, claim or download links. Hither attaches the MCP client and recent failure codes and request IDs for an authorized machine.

If the tool returns `feedback_outcome_unknown`, tell the person the report may have reached GitHub. Do not resend it automatically. `feedback_rate_limited` means the report limit was reached; `feedback_unavailable` means reporting is currently unavailable.
