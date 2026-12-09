# Focus Points

Focus Points is a personal productivity game for Chrome 116 or later. Earn or lose points while browsing configured websites, build streaks, unlock achievements, and compare daily scores with friends.

## Install

1. On GitHub, click **Code → Download ZIP**, then unzip the downloaded file. If you already have a copy of this folder, you can use it directly.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped project folder—the folder containing `manifest.json`.
4. Open **Focus Points** from Chrome’s toolbar. Pin it for easy access to the live score next to your active tab.
5. Click **Add site** to choose a domain and its scoring direction. A pasted URL is saved as its domain. Rules cover subdomains, with the most specific rule taking priority.

To count downloaded PDFs opened in Chrome, open the Focus Points card's **Details** page in `chrome://extensions` and enable **Allow access to file URLs**.

## Update an existing installation

1. Download the latest ZIP from GitHub and unzip it to a temporary location.
2. Copy the files inside the new project folder into the folder you originally loaded in Chrome. Replace the matching files, including the contents of subfolders.
3. Open `chrome://extensions` and click **Reload** on your existing **Focus Points** card.

Updating in the same folder carries over your saved scores, history, streak, and site rules in that Chrome profile.

## Scores

- **All-time score** includes every point earned or lost in this Chrome profile, including your saved balance from earlier versions.
- **Today** shows the net points earned and lost since local midnight. Both scores update as you play.
- **Score history** lists past days with scoring activity, newest first. Daily recording starts with version 0.2.0.
- The face smiles while you earn points, sheds a tear while you lose points, and looks neutral while scoring is paused.
- The background is green while earning, blue while paused, and red while losing.

## Scoring

- Productive sites start at **+1 point per second**. Unproductive sites start at **−1 point per second**. Other sites pause scoring.
- Downloaded PDFs opened as local files in Chrome count as productive and continue the productive streak automatically.
- The productive streak adds up time on all of your productive sites. Unlisted sites, switching apps, and closing Chrome pause the streak. Bringing an unproductive site to the foreground resets it immediately.
- The rate doubles every **1,800 seconds** by default: it starts at 1 point per second, then becomes 2, 4, and 8. The total multiplier is capped at **8×**, including any power-up. Change the interval in the global settings; it applies to all sites and to both points earned and points lost. A previously saved interval is retained. Each total caps at approximately 9 trillion points in either direction.
- Time on productive sites counts toward a shared productive streak, and time on unproductive sites counts toward a shared unproductive streak. Neutral sites pause the current streak. Switching to the opposite kind of site resets it.
- Hands-free reading counts. Time also counts if you step away and leave the tab in front on an unlocked computer.
- Your scores and productive streak are saved in your Chrome profile. Scoring pauses when Chrome is closed, the laptop sleeps, or the screen locks.

## Activity, power-ups, and achievements

- **Daily activity** shows productive time in green and unproductive time in red, with darker shades for longer streaks. Gaps are neutral or unrecorded. The timeline begins recording after this version is installed; earlier activity cannot be reconstructed.
- Earn one **double-points power-up** for every 100,000 positive points earned, regardless of losses. It doubles gains and losses for one hour of elapsed time, combined with the streak multiplier up to the 8× total cap. At the cap it cannot increase the rate further. Using another while one is active adds an hour. Old versions only saved a net score, so a positive existing balance is used as the minimum known amount previously earned; historical gains offset by losses cannot be recovered.
- **Achievements** include each full local hour of recorded productive time, a reward power-up for completing all 24 hours, daily point milestones, a negative day, and periods without recorded productive activity. Hours may be earned on different days. The no-activity achievements count full calendar days after recording begins; time outside Chrome or with the extension off is unobserved.
- Additional online-hour achievements count any recorded time on a productive HTTP or HTTPS website during each local clock hour. Completing all 24 earns a separate achievement. Accurate productive-website observations start with version 0.8.3; earlier online-hour unlocks are reset because the old records also included neutral and unproductive websites.
- The unproductive-visit achievements are for completing a day with fewer than 3, 5, or 10 recorded openings of unproductive websites. A day with zero openings qualifies. Reloading or moving between pages on the same website does not count as another opening; switching away and returning does. Only full days after this feature starts recording count.
- **Switch this site for 1 hour** temporarily reverses the current website's productive or unproductive classification after confirmation. It affects only that hostname and returns automatically after one hour of elapsed time. You can switch it back early from the list of active switches, even while visiting another site. Permanent site rules are unchanged.

Focus Points uses local Chrome storage for your site rules and balance. The extension runs on your device.

## Friends leaderboard

The **Friends** tab can share your chosen display name and daily net score with friends. Everyone needs to install this extension. If this GitHub repository is private, each friend needs access to it, or you can share the extension files with them directly.

The shared server is already configured. Choose a display name, click **Join friends**, and allow Chrome's requested server access. To add a friend, click **Create invite** and send them the code. Your friend can enter it while joining, or enter it under **Friend's invite code** if they have already joined. Invite codes are single-use and expire after 24 hours. Once accepted, you can both see each other's scores.

Scores update about once a minute while Chrome is running and when you refresh the leaderboard. Each date is based on the player's local time zone, and scores are self-reported.

Using Friends is optional. The server receives your display name, the score and date; your website list and browsing history remain local. You can remove friends or delete your account from the Friends tab. To use a different server, enter its HTTPS address in the advanced settings. Server hosting requirements are described in [leaderboard-server/README.md](leaderboard-server/README.md).

## Development and tests

The extension runs directly from its files; no build step or dependency installation is required. To run the automated extension tests, install Node.js 22 or later and run:

```sh
node --experimental-default-type=module --test tests/*.js tests/*.mjs
```

The separate leaderboard service has no dependencies. Its setup and test command are in [leaderboard-server/README.md](leaderboard-server/README.md).
