> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Troubleshooting

For people and agents when setup or a call goes wrong. Find the symptom, then do what the last column says.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| The app shows no Hither tools | The server isn't added, is off, or the app hasn't reloaded | Add `https://hither.dev/mcp` from [apps](apps.md), turn it on, and reload the app. |
| Sign-in fails or loops | Wrong address, an old app, or an unsupported OAuth mode | Check the address is exactly `https://hither.dev/mcp`, update the app and reconnect. Never put a token in a connector. |
| `invalid_grant` with `reconnect_required` | The OAuth authorization ended | Sign in again. The machine is fine. |
| `devices` `list` is empty, `no_computer`, or the machine never appears | Approval isn't finished, or the helper isn't running | Ask the person to finish approving. `hither doctor` (or `hither status`) on the machine checks the helper, service and connection. |
| The setup link expired | It passed its [time limit](how-it-works.md#time-limits) | Call `devices` `connect` again for a new link. |
| `duration_requires_temporary` | `durationSeconds` was passed on a lasting connection | Pass `temporary: true` with `durationSeconds`, or omit `durationSeconds`. |
| `permission_required` or `device_operation_not_allowed` | The connection doesn't allow that operation or folder | Tell the person which permission the task needs. They can change it in the dashboard or on the setup page. |
| `connection_limit_or_identity_expired` | An anonymous agent hit its limit or expired | Finish or drop a connection, or sign in to an account. |
| `account_agent_required` or `anonymous_oauth_required` | Only an account agent can ask to keep access, and only an anonymous agent can be saved to an account | See [keep access](https://hither.dev/skill.md#keep-access). |
| `extension_unavailable` | The connection ended more than 12 hours ago or didn't end by expiring | Tell the person. Ask for a new connection if they want one. |
| `secret_path_blocked` | The path is a `.env` file, a credential or browser folder, or Hither's own state, which Hither never opens | Don't retry. Ask the person to copy what you need into another file. |
| `sandbox.blocked: true` | The Terminal sandbox refused a write, a credential read or a local address | Tell the person what `stderr` says was refused. Only they can allow full access. |
| `terminal_sandbox_unavailable` | Linux sandbox packages are missing, or Ubuntu 24.04+ AppArmor blocks `bwrap` user namespaces | Ask the person to run `hither doctor --fix` on the Linux machine (or `--fix --dry-run` to inspect the commands first). |
| `helper_upgrade_required` | The helper on the machine is out of date (`updateRequired: true`) | It usually updates itself within a few minutes once idle. If it persists, ask the person to run setup again. Queued jobs wait and run after the update. |
| `device_required` | You have several machines | Pass one `id` from `computers` as `deviceId`. Ask the person if more than one fits. |
| `session_device_mismatch` | `deviceId` names a different machine from the `sessionId` | Leave out `deviceId` on `write` and `kill`; the `sessionId` names its machine. |
| `transfer_device_mismatch` | `deviceId` names a different machine from the `transferId` | Leave out `deviceId` on `transfer` `status` and `cancel`; the `transferId` names its machine. |
| `transfer_staging_full` | The machine already holds 16 unfinished transfers, or their files would pass your [size limit](how-it-works.md#time-limits) | Wait for one to finish, or `transfer` `cancel` one you no longer need. |
| `invalid_transfer_size` | The file is larger than your limit: 10 GiB with an account, 1 GiB without | Split the file, or sign in to an account for larger files. |
| `destination_is_directory` or `disk_full` on `transfer` `upload` | The upload `path` is a folder, or the machine lacks room for `size` | Pass a full file path, or ask the person to free space. Nothing was staged. |
| `transfer_stalled` | The helper stopped reporting progress on a download for 10 minutes | Start the `transfer` `download` again. |
| `transfer_not_queueable` | `jobs` `queue` was given a transfer | Call `transfer` directly; it waits for the machine by itself. |
| `waiting_on_person` | A macOS privacy prompt may be open on the machine | Ask the person to answer it, then call `jobs` `wait` again. |
| `desktop_accessibility_required` or `desktop_screen_recording_required` | macOS hasn't granted Hither Accessibility or Screen Recording | Give the person the System Settings instruction from the error (or Privacy permissions in the Hither menu bar icon). Retry once they say it's done. If Screen Recording still fails, ask them to quit and reopen Hither. |
| `desktop_graphical_session_required` | The machine has no graphical desktop session | Desktop tools aren't available on headless machines. Use files, Terminal or Browser instead. |
| `device_offline` | The machine is asleep or offline | Drop the work or [queue it](operations.md#queue-work-for-later). |
| `outcome_unknown` | The call may have run | Don't retry. [Resolve it](operations.md#resolve-an-uncertain-outcome). |
| `401 unauthorized` | The credential expired or was revoked | Let the client refresh, or complete MCP OAuth again. |

If Hither failed unexpectedly, [report it](skill-feedback.md).
