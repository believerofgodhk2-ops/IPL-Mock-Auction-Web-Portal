import { defineConfig, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'

/** `--mode single` folds everything into one offline HTML file (single player only). */
const inline = (): Plugin => ({
  name: 'inline-single', enforce: 'post',
  generateBundle(_, b) {
    const html = b['index.html']
    if (html?.type !== 'asset') return
    let h = String(html.source)
    for (const [k, f] of Object.entries(b)) {
      if (f.type === 'chunk') { h = h.replace(/<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/, '').replace('</body>', () => `<script type="module">${f.code.replace(/__VITE_PRELOAD__\w*/g, 'void 0').replace(/<\/script/g, '<\\/script')}</script></body>`); delete b[k] }
      else if (k.endsWith('.css')) { h = h.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${f.source}</style>`); delete b[k] }
    }
    html.source = h.replace(/<link rel="(manifest|icon|apple-touch-icon|modulepreload)"[^>]*>\n?/g, '').replace('</title>', '</title>\n<meta name="claude:search" content="A playable mock cricket player auction. Pick one of ten franchises, bid against nine computer-run teams with a 30 second countdown, manage purse and squad slots, and review results. Dark navy stadium look with gold accents. Also known as an auction simulator game.">')
  },
})
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'single' ? [inline()] : [])],
  // The preview cannot download files, so the PDF library is left out of it.
  resolve: mode === 'single' ? { alias: [{ find: /^jspdf(-autotable)?$/, replacement: fileURLToPath(new URL('./src/lib/no-pdf.ts', import.meta.url)) }] } : {},
  publicDir: mode === 'single' ? false : 'public',
  server: { proxy: { '/api': 'http://localhost:8787', '/ws': { target: 'ws://localhost:8787', ws: true } } },
  build: { target: 'es2022', outDir: mode === 'single' ? 'dist-single' : 'dist', ...(mode === 'single' && { assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false, rollupOptions: { output: { codeSplitting: false } } }) },
}))
