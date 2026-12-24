# Auction data

## Updating the official pool

Edit the files in `data/official`, then run `npm run data`. No code changes are needed.

| File | Contents |
|---|---|
| `players.csv` | One row per player: serial, set, name, country, age, role, bowling (P or S), status (C capped, U uncapped, A associate), base price in lakh, 2026 team |
| `franchises.json` | Purses, slots, retirement refunds, colours, AI personality and role emphasis |
| `retained.txt` | Retained squads as name / roles / rating. `*` marks overseas |
| `goa_results.csv` | Real sale prices, used only to scale AI scouting |
| `meta.json` | The date, verification status and caveats shown in the app |

Role letters: O opener, M middle order, F finisher, K wicketkeeper, A all-rounder, P pace, S spin.

## Where it came from, and how far it is verified

| Data | Source | Status |
|---|---|---|
| 295 players, 40 sets, order, base prices, capped status | IPL auction list PDF dated 16 December 2026 | Taken from the official list by an automated reader. Base prices also agree with the published sold list for the 68 players sold |
| Withdrawn players | Present on the IPL list of 3 December, absent on 16 December | Six players |
| Purses | Your specification | Eight reconcile with the IPL site (money left plus money spent). PBKS and GT do not |
| Open and overseas slots | Your specification | All ten reconcile with 25-player squads and 8 overseas |
| Retained squads | IPL site for CSK, PBKS and GT. A press list for the other seven | Player and overseas counts match for all ten |
| Estimated value, ratings, batting positions | This project | Estimates, labelled as such |

The 3 December list had 282 players in 39 sets. By auction morning it had 19 additions, 6 withdrawals and a new set, BA2, which is why the app has 295 players in 40 sets. The official list places late additions such as Conway and Nahid Rana in ordinary sets, so the app does too. They are marked as late additions and can be added to the acceleration round in one click if still unsold.

**To settle before a public release:** the IPL site's totals imply a starting purse of ₹24.60 Cr for PBKS (specification: ₹25.60 Cr) and ₹9.05 Cr for GT (specification: ₹8.75 Cr). Change `franchises.json` if the IPL figures are right, then update `meta.json`.

## Custom pools

Hosts upload `.xlsx`, `.xls` or `.csv` in the app. Name, role and base price are required. Header names are flexible. A unit in the cell or the header (Cr, lakh) decides the scale, and a bare number of 20 or less is read as crore. Unrecognised columns are kept and shown on the player card. A sample is in `data/samples`.

PDF export uses the standard PDF fonts, so names in non-Latin scripts will not print correctly there. CSV and JSON are unaffected.
