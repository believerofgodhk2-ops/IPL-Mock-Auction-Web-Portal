// Writes dist/sw.js with a precache list of this exact build, so single player works offline straight after the first visit.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const dir = new URL('../apps/web/dist/', import.meta.url), files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !/\.(map|woff)$|^sw\.js$/.test(f.name)).map(f => (f.parentPath + '/' + f.name).replace(/\\/g, '/').split('/dist/')[1].replace(/^\/+/, '')).sort()
const hash = createHash('sha256'); for (const f of files) hash.update(f).update(readFileSync(new URL(f, dir)))
writeFileSync(new URL('sw.js', dir), `const V='auction-${hash.digest('hex').slice(0, 12)}',F=${JSON.stringify(files.map(f => '/' + f))}
addEventListener('install',e=>e.waitUntil(caches.open(V).then(c=>c.addAll(F))))
addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('auction-')&&x!==V).map(x=>caches.delete(x)))).then(()=>clients.claim())))
addEventListener('message',e=>{if(e.data==='skip')skipWaiting()})
addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/')||u.pathname==='/ws')return
if(e.request.mode==='navigate')return e.respondWith(caches.match('/index.html',{cacheName:V}).then(r=>r||fetch(e.request)))
e.respondWith(caches.match(u.pathname,{cacheName:V}).then(r=>r||fetch(e.request)))})
`)
console.log(`sw.js: ${files.length} files precached`)
