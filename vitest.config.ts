import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// The client falls back to ~/.config/haszno/config.json and caches files there. A fresh, empty "home" for every run:
// the suite never reads the developer's real credentials, nor what an earlier run left behind.
const home = mkdtempSync(join(tmpdir(), 'haszno-test-home-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))

export default defineConfig({
  test: { env: { HOME: home, USERPROFILE: home } },
})
