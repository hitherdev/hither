> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Reuse browser sign-ins

For people who want an approved agent to use websites they're already signed in to.

The agent never uses your everyday browser. It gets a separate Chromium browser that the helper runs, visible by default. You can copy cookies, history and bookmarks into it once. After that the two are independent: signing in or out in one doesn't affect the other, and some sites will ask you to sign in again. Passwords, open tabs, extensions, and local storage are never copied.

## Copy your sign-ins

1. Open Hither from the menu bar or system tray, or run `hither open`, and choose **Browser**. The first line shows what agents use now: your copy and when you made it, or a blank browser.
2. Under **Copy sign-ins, history and bookmarks from**, pick a browser profile, such as **Chrome · Work**.
3. Read the confirmation. It names the profile you're copying from and any copy it replaces. Choose **Allow** (on Windows, **Yes**). The source browser can stay open. If Windows cannot read its files while open, quit it and choose **Retry**.
4. A notice reports how many cookies, history entries and bookmarks were copied. Agents with Browser permission on this machine now use this copy.

You keep one copy. **Update sign-ins from the same browser** copies again from the same profile, for example after you sign in to a new site. Copying from a different profile replaces the copy. **Use the default browser profile instead** switches to Hither’s original browser and keeps the copy. Choose **Use copy of …** to switch back. **Delete copy and its sign-ins…** deletes it, and agents go back to a blank browser. If the copy agents use goes missing, their calls fail until you choose again; Hither never switches them to another profile. Signing out in your own browser doesn't sign the copy out, so remove or refresh the copy, or end the session from the site's settings.

The copy stays in the helper's private `~/.hither/browser-profiles/` folder and never reaches the Hither service. The notice reports counts, never values. A copy grants no Browser permission by itself.

## Watch, take over and hand back

The agent browser is a separate window named **Hither agent browser**. **Open browser** in the window or **Open agent browser** in the tray shows it without interrupting the agent. To sign in to a site or finish something yourself, choose **Pause AI & take over** (or **Sign-ins** → **Sign in yourself** when idle): the helper refuses calls on that profile until you hand it back. This pauses browser automation only. If an app also controls your screen, choose **Stop** to end screen control. Choose **Return control** in the window (or **Return agent browser** in the tray) when you finish. The agent then takes a fresh snapshot, because pages may have changed. A take over lasts through a helper restart until you return control.

One agent uses a profile at a time. Another agent gets a busy error until the first one releases it, has been idle for two minutes, or loses access. Revoking an agent releases the browser immediately.

### From a terminal

`hither browser status` shows what agents use and who has it. `hither browser open`, `hither browser takeover` and `hither browser return` work like the window. `hither browser use blank` or `hither browser use PROFILE_UUID` chooses what agents use.

Keep Hither running when using these local commands. `hither browser list` shows browsers and profile IDs. Run `hither browser import firefox 1` with your browser and profile ID; a single profile needs no ID. Each import prints a profile UUID and makes an extra copy, which agents can pick by UUID. `hither browser profiles` lists copies, and `hither browser remove PROFILE_UUID` deletes one.

## Which browsers work

You can copy from Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Arc, Dia, Helium, Firefox, Zen, LibreWolf or Safari, including Firefox Snap and Flatpak on Linux. Only profiles with cookies appear (on macOS, Safari is always listed so you can grant Full Disk Access if needed).

- macOS: Chromium-family browsers may ask to unlock their Keychain item. Choose **Allow**, not **Always Allow**. Safari needs Full Disk Access for the Hither app; grant it, retry, then remove it if you like.
- Linux: Newer Chromium cookies need `secret-tool` and an unlocked keyring, or they are skipped. On headless Linux servers with no display, the agent's browser runs headless automatically.
- Windows: Profiles with app-bound encryption, which ordinary Chrome and Edge may use, are refused. Sign in by hand in the agent's browser instead.

Firefox container cookies all land in the one copy; when two containers hold the same cookie, the most recently used wins. Partitioned cookies retain their top-level site where Chromium supports it. Expired, undecryptable or rejected cookies are counted by reason. Bookmarks land flat on the bookmarks bar. The helper uses an installed Chromium-family browser, or downloads Chrome for Testing on first use. A clean copy doesn't guarantee every site keeps you signed in, and some sites may still detect automation.

## For agents

Leave out `profile` to use the browser the person chose: their copy, or a blank browser. To use an extra copy made in a terminal, call `browser` with `action: "profiles"`, then pass its UUID as `profile` on every call:

```json
{
  "action": "call",
  "profile": "IMPORTED_PROFILE_UUID",
  "name": "tools/list"
}
```

You hold a profile while you use it. Call `release` when you finish so another agent can start. `browser_busy` means another agent holds it: retry later. `browser_taken_over` means the person is using it: ask them to choose **Return control** when they finish, and don't retry in a loop. After `browser_snapshot_required`, `browser_control_lost` or any navigation, take a new `snapshot` before using refs. `browser_control_lost` means the call's effect is unknown: check the page, never repeat a submit or payment blindly.

Only the person can copy sign-ins, on the machine. If a site needs a sign-in the copy lacks, ask them to choose **Pause AI & take over** (or **Sign-ins** → **Sign in yourself** when idle), sign in, and **Return control**, or **Update sign-ins from the same browser** under **Sign-ins** in the Hither window. [Use the machine](operations.md#use-the-browser-beta) has the other browser rules.
