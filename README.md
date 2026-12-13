# Twitch Drop Keeper

English | [繁體中文](README.zh-TW.md)

A Tampermonkey userscript that keeps one Twitch tab mining drops in the background. It claims drops, switches channels when a stream ends or stops making progress, and watches a list of games so it can start on its own when a new drop campaign begins.

It is a personal project, shared mainly as a building block for people who write their own tools. It works for me; it is not a polished product.

> **Your account, your risk.** Automated watching may be against Twitch's Terms of Service. Read them and decide for yourself.

## Language support

Only works when Twitch's interface is in **English or Chinese**. A few steps find buttons by their text ("Claim Now" / 「立即領取」, the play button), so other languages will fail.

The script's own menu and messages follow Twitch's language: Chinese shows Traditional Chinese, anything else shows English.

**Tested only with Twitch in Traditional Chinese.** The English path has not been run end to end. In particular, claiming from the inventory page in English depends on the button text "Claim Now", and that path has never been tested.

## Requirements

- Microsoft Edge with Tampermonkey (tested with Tampermonkey 5.5). Other Chromium browsers may work but have not been tried.
- Tampermonkey must support `GM_audio` (used to mute the tab).
- Logged in to Twitch, with the game accounts linked where a campaign requires it.
- **Media autoplay allowed.** A tab you have never clicked (for example one restored after the browser restarts) may only play video with sound if the browser allows autoplay; otherwise the player keeps getting paused in the background. In Edge: `edge://settings/content/mediaAutoplay` → **Allow**. Tested with this global setting; adding only `twitch.tv` as an allowed site has not been tested.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Open [twitch-drop-keeper.user.js](https://github.com/cm745633/twitch-drop-keeper/raw/main/twitch-drop-keeper.user.js) and let Tampermonkey install it.
3. Reload any open Twitch tabs.

There is no automatic update. To update, install the new file the same way.

**1.1.2 fixes:**
- A parked tab no longer goes to an offline channel every hour. It goes back only when the inventory shows drops still to earn for the last game and the drops directory has a stream it would mine on. Drops already earned are claimed from the parked tab as before.
- While parked, the watch list check is no longer skipped by that trip.
- Tested: the wake decision only with unit tests on saved real Twitch data. In Edge only the case "nothing left to earn" has happened (the parked check ran the watch list and did not change pages); the two cases with drops left (a stream live, none live) have not happened in Edge yet.

**1.1.1 fixes (update recommended, both bugs are in 1.0.0 and 1.1.0):**
- Reloading the mining tab on a page such as a game's category page made it reload itself endlessly. Now it stays on that page; a parked tab keeps watching, the same as when you use it to watch something else. Tested in Edge: pressing F5 on a category page several times, the tab stays the mining tab.
- Reloading within a few seconds after "Start mining in this tab" could turn the tab back into an ordinary tab. Now it recognises its own lock. Only checked with unit tests (in Edge only the category-page F5 above was run).
- New safety brake: if the tab reloads or changes pages by itself more than 5 times within 2 minutes, it stops doing so for 10 minutes and shows a "Problem:" notification. Only checked with unit tests.

## Use

Everything is in the Tampermonkey menu on a Twitch page:

| Menu item | What it does |
|---|---|
| Start mining in this tab | Use on a channel that has drops enabled. On another Twitch page (such as the inventory) with a watch list, it starts parked and watching. |
| Stop mining | Stops everything, including watching. |
| Watch list… | Opens a small panel: add the game of the current page, add recently mined games, reorder, remove. |
| Export log | Downloads this tab's log as JSON (useful for bug reports). |
| Status line and last 3 messages | Click one to see the full text. |

**Watch list.** Add the games you care about, highest priority first. While mining or parked, the tab checks every 25 minutes (mining) or 55 minutes (parked). When a listed game has a stream with drops, it switches there. Official channels named by the campaign come first. When a listed game is done, it goes to the next listed game, then back to what you were watching, then parks on the inventory page. While parked, only listed games are checked: a game you mined without adding it to the list is not followed after it ends (the parking message reminds you to add it).

**While it runs**

- The tab is muted at tab level and the video keeps playing. Leave the tab open in the background. Stopping unmutes the tab.
- The tab title starts with ⛏ (mining), ⏸ (parked) or ⚠ (a problem in the last 30 minutes).
- Normal messages only go to the menu. A browser notification appears only when something needs you, and problem messages start with "Problem:". The same kind of notification appears at most once every 6 hours, and reloading the page does not reset that (this part has only been checked with unit tests, not in daily use).
- If the campaign list comes back with 0 campaigns, that counts as a failure: you get a "Problem:" notification and it retries at the next check. (Twitch's first answer to a hidden page is sometimes an integrity-check error with an empty list; the script now waits for the full answer.)
- A campaign that needs a linked game account you have not linked gets one warning. If every campaign of the game being mined needs a missing link, it moves to the next listed game or parks. (Only checked against saved campaign data; no real unlinked campaign has come up yet.)
- If you use the parked tab to watch another channel, it lets you. It stops redirecting and unmutes the tab. When a listed game gets drops, it switches only once the tab is in the background; while you are looking at it, it just notifies you.

**Two Twitch tabs** are fine: only one tab mines at a time (a lock in Tampermonkey storage). Starting in another tab takes over.

**When the mining tab is gone** (closed, or the browser was restarted), another Twitch tab picks the job up by itself. It has to be on the inventory page, the category page of a watch-list game, or the channel that was being mined, and it has to stay in the background. Once the old tab has been silent for 5 minutes and this tab has been in the background for 5 minutes, it takes over, usually within about 10 minutes. No notification is shown. A tab that the browser restored but has not loaded yet runs nothing until you open or reload it. Tested: takeover from a category page after a reload. Not tested: a full round after a real browser restart (takeover, then switching to a stream and playing on its own).

## Known limits

- **Edge can discard a background tab** (for example under memory pressure). A discarded tab runs nothing until you click it. When it comes back, the script tells you how long it was gone. Edge's "Never put these sites to sleep" setting (Settings → System and performance) helps with sleeping tabs, but not with every discard.
- A campaign that needs a linked game account will not claim until you link it. After 3 failed claims you get a notification.- New campaigns are found from Twitch's campaign list and game directories. A campaign Twitch has not listed yet cannot be found.

## Privacy

- No server, no analytics. Nothing leaves your browser except what Twitch's own page already sends.
- The script never calls Twitch's API itself. It only reads the responses to requests Twitch's page makes anyway.
- A log of events (no tokens, no personal data) is kept in Tampermonkey storage for the last 5 tabs. "Export log" saves it to a file; nothing is uploaded.

## How it works (for developers)

- **Two layers.** The userscript wrapper runs in Tampermonkey's sandbox and owns the `GM_*` APIs. The body is injected into the page with `GM_addElement`, which works under Twitch's CSP. It has to run in the page to see Twitch's `fetch` and `WebSocket` traffic and the video player. The two layers talk over one random DOM event name: storage, notifications, menu, tab id, download, tab mute.
- **Reading Twitch.** The body wraps `fetch` to read GraphQL responses Twitch already requests. Operations used:
  - `Inventory`: drops progress and what can be claimed
  - `DropsPage_ClaimDropRewards`: the result of a claim
  - `DirectoryPage_Game`: live streams of a game with the drops filter
  - `ViewerDropsDashboard` and `DropCampaignDetails`: the campaign list, and allowed channels
  - It also listens to the PubSub `WebSocket` for drop progress and raids.
- **Hidden work iframes.** Inventory scans, claims, directory reads and the campaign list run in an off-screen iframe (`window.name` starts with `tdk-`) on the same origin. They post results back to the mining tab, so the video never navigates away for a check.
- **Staying alive in the background.**
  - **Frozen tabs.** A silent background tab gets frozen by Edge after about 14 minutes. Holding a Web Lock (`navigator.locks`) prevents that.
  - **Visibility.** `document.hidden` is reported as `false` to Twitch, so the player does not pause. The script itself reads the real value from `Document.prototype`.
  - **Muting.** Do not mute with the player's mute button: a muted background player gets paused after about 4 minutes. Use tab-level mute (`GM_audio`) instead.
- **One miner.** A lock in storage (tab id, token, heartbeat) decides which tab mines. Other tabs stay passive.
- **State.** Tampermonkey storage, keys starting with `tdk.`:
  - `tdk.state`: what the miner is doing
  - `tdk.lock`: which tab mines
  - `tdk.settings`: watch list, recent games
  - `tdk.msgs`: menu messages
  - `tdk.log.<tab>`: logs

## License

MIT. See [LICENSE](LICENSE).
