Klue keeps the quota, balance and renewal date of your Egyptian telecom lines in one window, and tells you before anything runs out. It works with WE home internet (DSL), landlines and WE Mobile, Vodafone mobile, and Orange mobile and home internet (DSL) lines.

This is a beta. If something looks off, please open an issue.

## New in 0.8.0
- Sub keys share some of your lines with another computer, and nothing else. A computer with Klue Server's own key makes them in Settings → Sub keys, each with its lines (some, or all of them, new ones too) and whether its computers may refresh them. A computer with a sub key can't see or change the server's settings; a change to its key reaches it within seconds, and a revoked key stops working at once. Sub keys need Klue Server 0.8, and the computers that use them Klue 0.8
- When Klue Server can't be reached, Klue checks whether this computer is online at all. If it isn't, it says "No internet" instead of blaming the server, and connects again as soon as the internet is back. Without a server, a refresh with no internet leaves the line as it was instead of marking it failed, and the lines that waited go first once it's back
- Usage keeps every past cycle and month. Next to This cycle, Cycles and Months show a bar for each, and for the one you pick its total, daily average, busiest day and busiest hour, with its days as bars or its hours as a grid. Days are kept for good and hours for over a year. Klue Server keeps them for every computer, and exports carry them
- klue-cli does what Klue does, from a terminal: lines, refreshes, adding lines, statistics, alerts, Home groups, settings, export and import, the PDF report, and Klue Server with its sub keys, with JSON for scripts. It comes with Klue in every download and in Klue Server's image (`docker exec klue-server klue-cli lines`), and works through the app while it's open. Like the app, it signs in to carriers only once Klue's notice is accepted, which `klue-cli notice --accept` does in scripts. docs/cli.md says more
- Vodafone's gifts and extras that it counts into a bundle, like last cycle's rollover or a gift that came with an upgrade, show on their own, with Vodafone's names for them. "Megabytes to minutes" no longer counts as internet
- Vodafone lines show the minutes used on calls, how many went to Vodafone numbers and what calls took from the balance, and the messages, on the line's page, in pictures and on Telegram
- Related bundles show together: add-ons, rollovers and gifts join the bundle they add to, each a brighter shade on its bar with a legend underneath, in the app, pictures and reports, and alerts and graphs follow what they add up to. Settings → General → Related bundles → Each on its own shows them apart. With Klue Server 0.8 the setting is the same on every computer

<!-- The app's update dialog stops here. -->

## Downloads

| System | File |
| --- | --- |
| Windows 10/11 (64-bit) | `Klue-…-windows-x64.zip`: unzip and run `Klue.exe` |
| macOS, Apple Silicon | `Klue-…-macos-arm64.dmg` |
| macOS, Intel | `Klue-…-macos-x64.dmg` |
| Ubuntu / Debian 22.04+ | `Klue-…-linux-x64.deb`: `sudo apt install ./Klue-…-linux-x64.deb` |
| Other Linux | `Klue-…-linux-x64.tar.gz` (needs X11 or Wayland, and `libxkbcommon-x11` on X11) |

## First launch

The builds aren't code-signed yet, so your system will warn you the first time:

- **Windows:** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS:** drag Klue to Applications and open it. When macOS refuses, go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/Klue.app` once.

Passwords stay in your system's credential store (Windows Credential Manager, macOS Keychain, Secret Service on Linux). On macOS a new version may ask to use them the first time: choose **Always Allow**.

Klue is unofficial and not affiliated with any carrier. Use it at your own risk.
