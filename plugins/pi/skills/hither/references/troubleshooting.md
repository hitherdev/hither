> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Troubleshooting

For people and agents when setup or a call goes wrong. Find the symptom, then do what the last column says.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| The app shows no Hither tools | The server isn't added, is off, or the app hasn't reloaded | Add `https://hither.dev/mcp` from [apps](apps.md), turn it on, and reload the app. |
| Sign-in fails or loops | Wrong address, an old app, or an unsupported OAuth mode | Check the address is exactly `https://hither.dev/mcp`, update the app and reconnect. Never put a token in a connector. |
| `invalid_grant` | The OAuth authorization ended | Sign in again. The machine is fine. |
| `devices` `list` is empty, `no_computer`, or the machine never appears | Approval isn't finished, or the helper isn't running | Ask the person to finish approving. `hither doctor` (or `hither status`) on the machine checks the helper, service and connection. |
| The setup link expired | It passed its [time limit](how-it-works.md#time-limits) | Call `devices` `connect` again for a new link. |
| `duration_requires_temporary` | `durationSeconds` was passed on a lasting connection | Pass `temporary: true` with `durationSeconds`, or omit `durationSeconds`. |
| `permission_required`, `device_operation_not_allowed` or `folder_access_denied` | The connection doesn't allow that operation or folder | Tell the person which permission or folder the task needs. The dashboard can restore what was approved on the machine; anything more is approved in Hither on the machine. |
| `local_approval_required`, `exceeds_local_approval` or `local_approval_expired` | The helper has no record of approving this access on the machine, or the record is lower or has ended | Don't retry. Ask the person to approve the access on the machine, or to connect again. |
| `connection_limit_or_identity_expired` | An anonymous agent hit its limit or expired | Finish or drop a connection, or sign in to an account. |
| `account_agent_required` or `anonymous_oauth_required` | Only an account agent can ask to keep access, and only an anonymous agent can be saved to an account | See [keep access](https://hither.dev/skill.md#keep-access). |
| `email_requires_account` | Only an agent signed in to an account can email a setup link | Give the person `setupUrl` in your reply. |
| `extension_unavailable` | The connection ended more than 12 hours ago or didn't end by expiring | Tell the person. Ask for a new connection if they want one. |
| `extension_rate_limited` | Another extension was decided within the last 10 minutes | Wait 10 minutes before calling `devices` `extend` again. The owner can still allow it on the machine. |
| `secret_path_blocked` | The path is a `.env` file, a credential or browser folder, or Hither's own state, which Hither never opens | Don't retry. Ask the person to copy what you need into another file. |
| `sandbox.blocked: true` | The Terminal sandbox refused a write, a credential read or a local address | Tell the person what `stderr` says was refused. Only they can allow full access. |
| `terminal_sandbox_unavailable` | Linux sandbox packages are missing, Ubuntu 24.04+ AppArmor blocks `bwrap`, `HTTP_PROXY`/`HTTPS_PROXY` is set in the helper environment, or the machine is Windows | On Linux, ask the person to run `hither doctor --fix` (or `--fix --dry-run` to inspect first). If a proxy env var is set, unset it for the helper. On Windows, Terminal requires full access. |
| `helper_upgrade_required` | The helper on the machine is out of date (`updateRequired: true`) | It usually updates itself within a few minutes once idle. If it persists, ask the person to run setup again. Queued jobs wait and run after the update. |
| `device_required` | You have several machines | Pass one `id` from `computers` as `deviceId`. Ask the person if more than one fits. |
| `session_device_mismatch` | `deviceId` names a different machine from the `sessionId` | Leave out `deviceId` on `write` and `kill`; the `sessionId` names its machine. |
| `transfer_device_mismatch` | `deviceId` names a different machine from the `transferId` | Leave out `deviceId` on `transfer` `status` and `cancel`; the `transferId` names its machine. |
| `transfer_staging_full` | The machine already holds 16 unfinished transfers, or their files would pass your [size limit](how-it-works.md#time-limits) | Wait for one to finish, or `transfer` `cancel` one you no longer need. |
| `invalid_transfer_size` | The file is larger than your limit: 10 GiB with an account, 1 GiB without | Split the file, or sign in to an account for larger files. |
| `destination_is_directory` or `disk_full` on `transfer` `upload` | The upload `path` is a folder, or the machine lacks room for `size` | Pass a full file path, or ask the person to free space. Nothing was staged. |
| `transfer_stalled` | The helper stopped reporting progress on a download for 10 minutes | Start the `transfer` `download` again. |
| `transfer_not_queueable` (or `jobs` `queue` rejects `transfer`) | `jobs` `queue` doesn't accept transfers | Call `transfer` directly; it waits for the machine by itself. |
| `waiting_on_person` | A macOS privacy prompt may be open on the machine | Ask the person to answer it, then call `jobs` `wait` again. |
| `desktop_accessibility_required` or `desktop_screen_recording_required` | macOS hasn't granted Hither Accessibility or Screen Recording | Give the person the System Settings instruction from the error (or **Needs attention** in the Hither window). Retry once they say it's done. If Screen Recording still fails, ask them to quit and reopen Hither. |
| `browser_busy` | Another agent is using that browser profile | Retry in a few minutes. It frees up when that agent calls `release`, idles for two minutes or loses access. |
| `browser_taken_over` | The person took over the agent browser | Nothing was sent. Ask them to choose **Return control** in Hither when they finish. Don't retry in a loop. |
| `browser_snapshot_required` | Your refs predate a navigation, a browser restart, or a change of control | Nothing was sent. Take a new `snapshot` and use its refs. |
| `browser_control_lost` | Control changed while your call ran | Its effect is unknown. Take a new `snapshot` and check the page; never repeat a submit or payment blindly. |
| `browser_profile_missing` | The browser copy the person chose for agents can't be read | Nothing was sent. Ask them to choose **Use the default browser profile instead** or copy their sign-ins again in Hither. |
| `desktop_graphical_session_required` | The machine has no graphical desktop session | Desktop tools aren't available on headless machines. Use files, Terminal or Browser instead. |
| `device_offline` | The machine is asleep or offline | Drop the work or [queue it](operations.md#queue-work-for-later). |
| `outcome_unknown` | The call may have run | Don't retry. [Resolve it](operations.md#resolve-an-uncertain-outcome). |
| `401 unauthorized` | The credential expired or was revoked | Let the client refresh, or complete MCP OAuth again. |

If Hither failed unexpectedly, [report it](skill-feedback.md).
