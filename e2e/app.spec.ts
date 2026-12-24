import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const start = async (p: Page, o: { team?: string; seconds?: string; seed?: string } = {}) => {
  await p.goto('/new/single?team=' + (o.team ?? 'CSK')); await p.getByLabel('Countdown').selectOption(o.seconds ?? '30'); await p.getByLabel('Replay seed').fill(o.seed ?? '7')
  await p.getByRole('button', { name: 'Go to the briefing' }).click(); await p.getByRole('button', { name: 'Start the auction' }).click(); await expect(p.getByRole('region', { name: 'Current lot' })).toBeVisible()
}
const secs = async (p: Page) => Number(await p.getByRole('timer').innerText()), yes = (p: Page) => p.getByRole('button', { name: 'Yes, continue' }).click(), lot = (p: Page) => p.getByRole('region', { name: 'Current lot' })
const noSideScroll = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)

test('home shows modes, data status and ten franchises, with no sideways scroll @phone', async ({ page }) => {
  await page.goto('/'); await expect(page.getByRole('heading', { level: 1 })).toHaveText('IPL 2027 Mock Auction'); await expect(page.getByText('Data as of 16 December 2026')).toBeVisible(); await expect(page.getByText('Verification: partly verified')).toBeVisible()
  const pick = (n: string) => page.getByRole('button', { name: `Select mode: ${n}` }), panels = page.locator('.mode-opts:visible'); await expect(page.locator('.modes h2')).toHaveText(['Single player', 'Multiplayer mode', 'Spectate']); await expect(page.getByRole('button', { name: /^Select mode/ })).toHaveText(['Select mode', 'Select mode', 'Select mode']); await expect(panels).toHaveCount(0)
  for (const [n, heads] of [['Single player', ['Choose your franchise']], ['Multiplayer mode', ['Host a room', 'Join a room']], ['Spectate', ['Watch a room']]] as const) { await pick(n).click(); await expect(pick(n)).toHaveAttribute('aria-expanded', 'true'); await expect(panels).toHaveCount(1); await expect(panels.locator('h3')).toHaveText([...heads]); await noSideScroll(page) }
  await pick('Spectate').click(); await expect(panels).toHaveCount(0)
  await expect(page.locator('.fr')).toHaveCount(10); await expect(page.locator('.pickb:visible')).toHaveCount(0); await noSideScroll(page)
})
test('single player: countdown opens at 30, bid by button and by key, pause holds the clock @phone', async ({ page }) => {
  await start(page); expect(await secs(page)).toBeGreaterThanOrEqual(28); await noSideScroll(page)
  await page.waitForTimeout(1500); await page.getByRole('button', { name: /^Bid/ }).click(); await expect(page.getByText('You hold the highest bid')).toBeVisible(); expect(await secs(page)).toBeGreaterThanOrEqual(28)
  await page.getByRole('button', { name: 'Pause' }).first().click(); const t = await secs(page); await page.waitForTimeout(1500); expect(await secs(page)).toBe(t); await page.getByRole('button', { name: 'Resume' }).first().click()
  await page.getByRole('button', { name: 'Next player' }).click(); await expect(page.getByRole('dialog').getByText(/^Skip /)).toBeVisible(); await yes(page); await expect(page.getByText(/Lot 2/).first()).toBeVisible()
  await page.keyboard.press('b'); await expect(page.getByText('You hold the highest bid')).toBeVisible()
})
test('single player: teams appear right after the mode, then setup keeps the choice @phone', async ({ page }) => {
  await page.goto('/'); await expect(page.getByRole('button', { name: /Rajasthan Royals/ })).toBeHidden(); await page.getByRole('button', { name: 'Select mode: Single player' }).click(); await expect(page.locator('.pickb:visible')).toHaveCount(11); await page.getByRole('button', { name: /Rajasthan Royals/ }).click()
  await expect(page.locator('.chosen')).toContainText('Rajasthan Royals'); await page.getByRole('button', { name: 'Change franchise' }).click(); await page.getByRole('button', { name: /Gujarat Titans/ }).click(); await expect(page.locator('.chosen')).toContainText('Gujarat Titans'); await noSideScroll(page); await page.getByRole('button', { name: 'Go to the briefing' }).click(); await expect(page.getByRole('heading', { name: 'Gujarat Titans briefing' })).toBeVisible()
})
test('SOLD and UNSOLD get full animations in real time and a compact toast at speed', async ({ page }) => {
  await start(page); await page.getByRole('button', { name: /^Bid/ }).click(); await page.getByRole('button', { name: 'Hammer' }).click()
  await expect(page.locator('.verdict.sold .stamp')).toHaveText('SOLD'); await expect(page.locator('.confetti')).toBeAttached(); await expect(lot(page)).toHaveClass(/is-sold/)
  await expect(page.getByText(/Lot 2/).first()).toBeVisible({ timeout: 8000 }); await page.getByRole('button', { name: 'Manual unsold' }).click(); await expect(page.locator('.verdict.unsold .stamp')).toHaveText('UNSOLD')
  await page.getByRole('button', { name: '15x' }).click(); await expect(page.locator('.mini')).toBeVisible({ timeout: 15_000 }); await expect(page.locator('.verdict')).toHaveCount(0)
})
test('host tools: manual sold, purse edit, select set, undo a lot', async ({ page }) => {
  await start(page, { team: 'MI' }); await page.getByRole('button', { name: 'Manual sold' }).click(); const d = page.getByRole('dialog'); await d.getByLabel('Franchise').selectOption('GT'); await d.getByLabel('Price in crore').fill('3'); await d.getByRole('button', { name: 'Mark sold' }).click()
  const gt = page.getByRole('region', { name: 'Franchises' }).getByRole('button', { name: /GT/ }); await expect(gt).toContainText('₹5.75 Cr'); await expect(gt).toContainText('2 slots')
  await page.getByRole('button', { name: 'Reset', exact: true }).click(); await page.getByRole('button', { name: 'This lot only' }).click(); await yes(page); await expect(gt).toContainText('₹8.75 Cr')
  await page.getByRole('button', { name: 'Edit purses' }).click(); await page.getByLabel('GT purse, in crore').fill('60'); await page.keyboard.press('Enter'); await page.getByRole('button', { name: 'Close' }).click(); await expect(gt).toContainText('₹60.00 Cr')
  await page.getByRole('button', { name: 'Select set' }).click(); await page.getByRole('button', { name: /^FA1/ }).click(); await page.getByRole('button', { name: 'Go to FA1' }).click(); await yes(page); await expect(page.getByText(/set FA1/)).toBeVisible()
})
test('acceleration round end to end, results and exports', async ({ page }) => {
  await start(page, { seconds: '5' }); await page.getByRole('button', { name: 'Manual unsold' }).click(); await page.getByRole('button', { name: 'Go to acceleration round' }).click(); await yes(page)
  await expect(page.getByRole('heading', { name: 'Acceleration round' })).toBeVisible(); await expect(page.getByText(/Nominated by/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Nominate player' }).click(); await page.getByLabel('Search players').fill('Nahid'); await page.getByRole('button', { name: 'Nominate Nahid Rana' }).click(); await page.getByRole('button', { name: /View nominations/ }).click()
  await expect(page.locator('li', { hasText: 'Nahid Rana' }).getByText(/Nominated by .*CSK/)).toBeVisible(); await page.getByRole('button', { name: 'Accept Nahid Rana' }).click()
  await page.getByRole('button', { name: 'Add player' }).click(); await page.getByRole('button', { name: /^Add all unsold/ }).click(); await page.getByRole('button', { name: /Proposed list \(2\)/ }).click(); await page.getByRole('button', { name: /^Move Nahid Rana down/ }).click(); await expect(page.locator('.order li').nth(1)).toContainText('Nahid Rana')
  await page.getByRole('button', { name: 'Finalise acceleration list' }).click(); await yes(page); await expect(page.getByRole('button', { name: 'Reopen list' })).toBeVisible(); await page.getByRole('button', { name: 'Start acceleration round' }).click(); await expect(page.getByText(/acceleration round/).first()).toBeVisible()
  await page.getByRole('button', { name: '15x' }).click(); await expect(page.getByRole('heading', { name: 'Auction results' })).toBeVisible({ timeout: 40_000 })
  for (const [b, ext, head] of [['Export CSV', 'csv', '\uFEFFLot'], ['Export JSON', 'json', '{'], ['Export PDF', 'pdf', '%PDF']] as const) { const [f] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: b }).click()]); expect(f.suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`)); expect(readFileSync((await f.path())!, 'utf8').startsWith(head)).toBe(true) }
  await page.getByRole('button', { name: 'Audit log' }).click(); await expect(page.getByText(/Acceleration list finalised/).first()).toBeVisible(); await page.getByRole('button', { name: 'Home', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Finished auctions' })).toBeVisible()
})
test('custom pool: upload CSV and Excel, fix an error, play only those players', async ({ page }) => {
  const X = await import('@e965/xlsx'); await page.goto('/new/single?team=CSK&pool=custom'); const file = page.locator('input[type=file]')
  await file.setInputFiles('data/samples/custom-pool-sample.csv'); await expect(page.getByText('14 players ready.')).toBeVisible()
  const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['Player', 'Type', 'Base Price (Cr)'], ['Ana One', 'Batter', 0.5], ['Bo Two', 'Wizard', 1], ['Cy Three', 'Spinner', 0.3]]))
  for (const bookType of ['xlsx', 'biff8'] as const) await file.setInputFiles({ name: bookType === 'xlsx' ? 'p.xlsx' : 'p.xls', mimeType: 'application/octet-stream', buffer: X.write(wb, { type: 'buffer', bookType }) })
  await expect(page.getByText('1 row needs fixing before you can start.')).toBeVisible(); await expect(page.getByRole('button', { name: 'Go to the briefing' })).toBeDisabled(); await page.getByLabel('role for Bo Two').fill('Pace bowler'); await expect(page.getByText('3 players ready.')).toBeVisible()
  await page.getByRole('button', { name: 'Go to the briefing' }).click(); await page.getByRole('button', { name: 'Start the auction' }).click(); await expect(page.getByRole('heading', { name: 'Ana One' })).toBeVisible(); await page.getByRole('button', { name: 'Select set' }).click(); await expect(page.locator('.setlist li')).toHaveCount(1); await expect(page.locator('.rows li')).toHaveCount(3)
})
test('leaving saves the auction and resuming restores it', async ({ page }) => {
  await start(page); await page.getByRole('button', { name: /^Bid/ }).click(); await page.getByRole('button', { name: 'Hammer' }).click(); await page.getByRole('button', { name: 'Leave' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  await page.getByRole('button', { name: 'Resume your auction' }).click(); await expect(page.getByText('Picked up where you left off').first()).toBeVisible(); await expect(page.getByRole('region', { name: 'Franchises' }).getByRole('button', { name: /CSK/ })).toContainText('6 slots')
})
test('multiplayer: open lobby, live bids, spectator, reconnect', async ({ browser, page }) => {
  await page.goto('/new/host'); await page.getByLabel('Your name').fill('Asha'); await page.getByText('Wisher mode').click(); await expect(page.getByText('Every other team gets its own invite link')).toBeVisible(); await page.getByRole('button', { name: 'Create room' }).click(); await expect(page.getByRole('heading', { name: /^Room / })).toBeVisible(); const code = page.url().split('/').pop()!
  const ctx = await browser.newContext(), g = await ctx.newPage(); await g.goto('/room/' + code); await g.getByLabel('Your name').fill('Ravi'); await g.getByRole('button', { name: 'Join room' }).click(); await expect(g.getByRole('button', { name: /Chennai.*Taken by Asha/ })).toBeDisabled(); await g.getByRole('button', { name: /Mumbai Indians/ }).click(); await expect(g.getByRole('heading', { name: 'Mumbai Indians briefing' })).toBeVisible()
  const sctx = await browser.newContext(), s = await sctx.newPage(); await s.goto('/'); await s.getByRole('button', { name: 'Select mode: Spectate' }).click(); await s.getByRole('region', { name: 'Spectate' }).getByLabel('Room code').fill(code); await s.getByRole('button', { name: 'Watch' }).click(); await expect(s.getByText('You are watching.')).toBeVisible()
  await expect(s.getByRole('heading', { name: 'Unassigned teams (8)' })).toBeVisible(); await s.getByRole('button', { name: /Kolkata Knight Riders/ }).click(); await expect(s.getByRole('region', { name: 'Team details' })).toContainText('Unassigned, view only'); await expect(s.getByRole('button', { name: /Copy link|Copy all|Bid|Nominate/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Start the auction' }).click(); await g.getByRole('button', { name: /^Bid/ }).click(); for (const x of [page, s]) await expect(x.locator('.leader')).toContainText('Mumbai Indians')
  await expect(s.getByRole('button', { name: /^Bid/ })).toHaveCount(0); await expect(g.getByRole('region', { name: 'Host controls' })).toHaveCount(0); const [a, b] = await Promise.all([secs(page), secs(g)]); expect(Math.abs(a - b)).toBeLessThanOrEqual(1)
  await ctx.setOffline(true); await g.evaluate(() => 0); await g.reload().catch(() => {}); await ctx.setOffline(false); await g.goto('/room/' + code); await expect(g.locator('.leader')).toContainText('That is you')
  await page.getByRole('button', { name: 'Hammer' }).click(); await expect(s.locator('.stamp')).toHaveText('SOLD'); await expect(g.locator('.stamp')).toHaveText('SOLD')
})
test('host-assigned link opens the right franchise and hides its token', async ({ browser, page, request }) => {
  const r = await (await request.post('/api/rooms', { data: { mode: 'assigned', name: 'Host', team: 'CSK' } })).json(); await page.goto('/'); await page.evaluate(([c, t]) => localStorage.setItem('seat:' + c, t), [r.code, r.token]); await page.context().grantPermissions(['clipboard-read', 'clipboard-write']); await page.goto('/room/' + r.code)
  await expect(page.locator('.links input')).toHaveCount(9); const urls = await page.locator('.links input').evaluateAll(async els => { for (let i = 0; i < 50 && els.some(e => !(e as HTMLInputElement).value.includes('token=')); i++) await new Promise(r => setTimeout(r, 100)); return els.map(e => (e as HTMLInputElement).value) }); expect(urls).toHaveLength(9); expect(new Set(urls).size).toBe(9); expect(urls.every(u => /\/room\/\w{6}\?team=\w+&token=/.test(u))).toBe(true)
  await page.locator('.links li', { hasText: 'RR' }).getByRole('button', { name: 'Copy link' }).click(); await expect(page.getByText('Link copied.')).toBeVisible(); const url = new URL(await page.evaluate(() => navigator.clipboard.readText()))
  const g = await (await browser.newContext()).newPage(); await g.goto(url.pathname + url.search); await expect(g.getByText('You have been invited to run Rajasthan Royals.')).toBeVisible(); expect(g.url()).not.toContain('token'); await g.getByLabel('Your name').fill('Ravi'); await g.getByRole('button', { name: 'Join room' }).click(); await expect(g.getByText('You have RR.')).toBeVisible()
})
test('shows a reconnecting state when the server connection drops', async ({ page, request }) => {
  const r = await (await request.post('/api/rooms', { data: { mode: 'open', name: 'Host', team: 'CSK' } })).json(); let cut = () => {}; let block = false
  await page.routeWebSocket('**/ws', ws => { if (block) return ws.close(); const up = ws.connectToServer(); cut = () => { block = true; void up.close(); void ws.close() } }); await page.goto('/'); await page.evaluate(([c, t]) => localStorage.setItem('seat:' + c, t), [r.code, r.token]); await page.goto('/room/' + r.code); await page.getByRole('button', { name: 'Start the auction' }).click(); await expect(lot(page)).toBeVisible()
  cut(); await expect(page.getByText(/Connection lost. Reconnecting/)).toBeVisible(); block = false; await expect(page.getByText(/Connection lost/)).toHaveCount(0, { timeout: 15_000 })
})
test('PWA: installable manifest, and single player works offline after the first visit', async ({ page, context }) => {
  await page.goto('/'); const m = await (await page.request.get('/manifest.webmanifest')).json(); expect(m.icons.map((i: { sizes: string; purpose: string }) => i.sizes + i.purpose).sort()).toEqual(['192x192any', '192x192maskable', '512x512any', '512x512maskable'])
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForFunction(() => !!navigator.serviceWorker.controller); await context.setOffline(true); await page.goto('/new/single?team=RR'); await page.getByRole('button', { name: 'Go to the briefing' }).click(); await page.getByRole('button', { name: 'Start the auction' }).click(); await expect(lot(page)).toBeVisible(); await expect(page.getByText('Offline: single player only')).toBeVisible()
})
test('accessibility: no serious axe findings on the main screens', async ({ page }) => {
  const { AxeBuilder } = await import('@axe-core/playwright'); const check = async (n: string) => { const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze(); expect(r.violations.map(v => `${n}: ${v.id} ${v.nodes.slice(0, 3).map(x => x.target + ' ' + x.any.map(a => a.message)).join(' | ')}`)).toEqual([]) }
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/'); await expect(page.locator('.fr')).toHaveCount(10); await check('home'); await page.getByRole('button', { name: 'Select mode: Single player' }).click(); await check('home, team choice'); await page.goto('/new/single?team=CSK'); await check('setup'); await start(page); await page.getByRole('button', { name: 'Pause' }).first().click(); await check('stage'); await page.getByRole('button', { name: 'Go to acceleration round' }).click(); await yes(page); await expect(page.getByRole('heading', { name: 'Acceleration round' })).toBeVisible(); await check('prep')
  await page.getByRole('button', { name: 'Quit auction' }).click(); await yes(page); await expect(page.getByRole('heading', { name: 'Auction results' })).toBeVisible(); await check('results')
})
