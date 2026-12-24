# Architecture

## One engine

`Auction` in `packages/engine/src/engine.ts` holds the whole auction as plain JSON and changes it in two ways only:

- `advance(ms)` moves auction time forward, runs the AI and resolves lots.
- `act(actor, intent)` handles a request from an identified person and returns success, a refusal with a message, or a request for confirmation.

Single player runs this class in the browser. Multiplayer runs it on the server and clients only send intents. Playback speed multiplies the time passed to `advance`, so the rules are identical at 1x, 4x and 15x. All randomness comes from a seeded generator inside the state, so the same seed and the same human actions replay the same auction.

Money is always an integer number of lakh.

## Decisions the brief left open

| Topic | What the app does |
|---|---|
| Lot order | Official set order. After the last set, preparation for the acceleration round opens |
| Skipped players | Stay available. Selecting their set or using Bring up puts them back on the block |
| Skipping in the acceleration round | The player comes back once, after the approved order |
| Pass | Records that a franchise is out for now. It can still bid later in the lot. Passing does not shorten the countdown |
| Reset, this lot | Clears the bids. During the result pause it also undoes the sale and refunds the purse |
| Reset, whole auction | Returns to the lobby with starting purses. The audit log is kept |
| Choosing a team | Offered only after a mode is chosen. Single player shows the teams at once. Hosts get a separate link for each team as soon as the room opens |
| Team links | One seat per link. A link never displaces someone who already holds the team, and a new link cancels the old one |
| Spectators | Can look at every team, assigned or not, and cannot take one |
| Every squad full | The auction ends |
| Wisher mode | AI off. Franchises nobody takes do not bid |

## AI franchises

For each role the AI compares what a balanced 25-player squad needs with what the franchise has (`needs` in `ai.ts`), and recomputes it from the squad every time, so each purchase shifts priorities. Before each lot it sets a ceiling from estimated value, need, personality, how many alternatives remain, missed targets and a budget that holds money back for other open roles. During the lot it deliberates, hesitates, bids or steps back, and logs why.

Quality uses percentiles within the current pool, never fixed rupee amounts, which is how the same logic works for custom pools. Results of the real auction nudge estimated values and which franchises like which players. They do not decide outcomes.

## Multiplayer

- Clients connect to `/ws` and send a signed seat token first. Tokens are HMAC-signed and carry a version, so the host can revoke them.
- Every message is validated and rate limited. Message ids only go up, so a resent bid is refused.
- The server brings its clock to the current instant before handling a bid. Arrival order is therefore exact and nothing is accepted after zero.
- Host actions carry the marker of the lot they were made on. A double click, or a click on a screen that is out of date, is refused.
- After each change the server sends only the changed sections. Tests hold these under 4 KB. A client receives the full state once, when it connects.
- The AI seed is hidden from shared rooms until the auction ends, because it could be used to work out AI ceilings.

SQLite stores the room state plus participants, invitations, custom pools, results, bids and audit rows. After a restart a live room comes back paused, with the same seats, and the host resumes it.

## Limits

One server process owns each room in memory. A single process handles many rooms, but running several processes needs routing by room code.
