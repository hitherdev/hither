> Index of all guides: https://hither.dev/llms.txt. Agents start at https://hither.dev/skill.md.

# Reuse browser sign-ins

For people who want an approved agent to use websites they're already signed in to.

The agent never uses your everyday browser. It gets a separate Chromium browser that the helper runs, visible by default. You can copy cookies, history and bookmarks into it once. After that the two are independent: signing in or out in one doesn't affect the other, and some sites will ask you to sign in again. Passwords, open tabs, extensions, and local storage are never copied.

## Copy your sign-ins

1. Click the Hither icon in the menu bar or system tray and open **Browser sign-ins**. The first line shows what agents use now: your copy and when you made it, or a blank browser.
2. Choose **Copy sign-ins from** and pick a browser profile, such as **Chrome · Work**.
3. Read the confirmation. It names the profile you're copying from and any copy it replaces. Choose **Allow**. The source browser can stay open. If Windows cannot read its files while open, quit it and choose **Retry**.
4. A notice reports how many cookies, history entries and bookmarks were copied. Agents with Browser permission on this machine now use this copy.

You keep one copy. **Refresh copy** copies again from the same profile, for example after you sign in to a new site. Copying from a different profile replaces the copy. **Remove copy** deletes it, and agents go back to a blank browser. Signing out in your own browser doesn't sign the copy out, so remove or refresh the copy, or end the session from the site's settings.

The copy stays in the helper's private `~/.hither/browser-profiles/` folder and never reaches the Hither service. The notice reports counts, never values. A copy grants no Browser permission by itself.

### From a terminal

Keep Hither running when using these local commands. `hither browser list` shows browsers and profile IDs. Run `hither browser import firefox 1` with your browser and profile ID; a single profile needs no ID. Each import prints a profile UUID and makes an extra copy, which agents can pick by UUID. `hither browser profiles` lists copies, and `hither browser remove PROFILE_UUID` deletes one.

## Which browsers work

You can copy from Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Arc, Dia, Helium, Firefox, Zen, LibreWolf or Safari, including Firefox Snap and Flatpak on Linux. Only profiles with cookies appear.

- macOS: Chromium-family browsers may ask to unlock their Keychain item. Choose **Allow**, not **Always Allow**. Safari needs Full Disk Access for the Hither app; grant it, retry, then remove it if you like.
- Linux: Newer Chromium cookies need `secret-tool` and an unlocked keyring, or they are skipped. On headless Linux servers with no display, the agent's browser runs headless automatically.
- Windows: Profiles with app-bound encryption, which ordinary Chrome and Edge may use, are refused. Sign in by hand in the agent's browser instead.

Firefox container cookies all land in the one copy; when two containers hold the same cookie, the most recently used wins. Partitioned cookies retain their top-level site where Chromium supports it. Expired, undecryptable or rejected cookies are counted by reason. Bookmarks land flat on the bookmarks bar. The helper uses an installed Chromium-family browser, or downloads Chrome for Testing on first use. A clean copy doesn't guarantee every site keeps you signed in, and some sites may still detect automation.

## For agents

Leave out `profile` to use the person's copy, or a blank browser if they haven't made one. To use an extra copy made in a terminal, call `browser` with `action: "profiles"`, then pass its UUID as `profile` on every call:

```json
{
  "action": "call",
  "profile": "IMPORTED_PROFILE_UUID",
  "name": "tools/list"
}
```

Only the person can copy sign-ins, on the machine. If a site needs a sign-in the copy lacks, ask them to choose **Browser → Refresh copy** in the Hither tray menu, or **Copy sign-ins from** if there's no copy yet. [Use the machine](operations.md#use-the-browser-beta) has the other browser rules.
