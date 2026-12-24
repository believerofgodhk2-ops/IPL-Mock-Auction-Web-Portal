# Acceptance status

Checked on 24 December 2026. "Tested" means an automated test in this repository covers it.

## Section 36

| Item | Status |
|---|---|
| Full auction completes in each applicable mode | Tested in the engine over whole auctions with several seeds. Multiplayer flows are tested over the network, but not one complete 295-player room |
| Countdown opens at 30 s; human and AI bids reset it | Tested |
| No bids gives UNSOLD; otherwise SOLD to the highest bidder | Tested |
| SOLD updates purse, slots and overseas slots | Tested |
| Manual SOLD and UNSOLD, and purse edits, synchronise | Tested |
| No duplicate open-lobby teams without permission | Tested |
| Host-assigned rooms refuse unauthorised bids | Tested |
| Invitation links open the right lobby; reconnection restores the team | Tested |
| Official and custom pools in all modes | Tested in single player and open lobby. Host-assigned uses the same code |
| AI skips covered roles and logs reasons; CSK priorities adjust | Tested |
| Animations play, and shrink at speed | Tested |
| PWA offline single player; reconnecting state | Tested |
| Android APK and AAB | **Not built.** The project is complete, but the Android SDK was not reachable. Use CI or the steps in NATIVE.md |
| Desktop and iOS | Linux AppImage built, and the packaged app was run. Windows and macOS installers and iOS have CI jobs and instructions |
| CSV, JSON and PDF exports | CSV and JSON contents tested. The PDF is tested as a valid download |
| Pool and purses verified against official sources | **Partly.** See DATA.md: PBKS and GT purses are unresolved |

## Section 41

Every item is covered by engine tests, and the main path also by network and browser tests: skipping, set navigation both ways, early preparation, nominations from all ten franchises, merged duplicates, accept, reject, add, remove, reorder, save, finalise, lock, reopen, host-only start, host order, AI participation rules and audit entries.

## Performance and accessibility

| Target | Result |
|---|---|
| First load under 3 s on a mid-range phone | About 2 s with 1.6 Mbps, 150 ms latency and a 4x slower CPU, simulated |
| 60 fps | 60 fps on the auction stage with a 4x slower CPU, simulated |
| Live messages under 4 KB | Tested. The first message on joining is larger because it carries the pool |
| WCAG 2.1 AA | No automated findings on five main screens. A manual screen-reader pass has not been done |

## Not done here

- Public deployment, which needs your domain and hosting.
- Store signing, submission, and testing on physical devices.
- Real-browser runs in Safari, Firefox and Edge. Automated browser tests use Chromium.
