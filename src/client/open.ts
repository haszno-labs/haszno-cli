import { spawn } from 'node:child_process'

/** The platform's URL opener, started without a shell. */
export function openerCommand(url: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): [string, string[]] | undefined {
  if (platform === 'darwin') return ['open', [url]]
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]]
  // Without a display there is nothing to open a browser on.
  return env['DISPLAY'] || env['WAYLAND_DISPLAY'] ? ['xdg-open', [url]] : undefined
}

/** True when the opener started; false means the caller should print the URL. */
export function openUrl(url: string): Promise<boolean> {
  const command = openerCommand(url)
  if (!command) return Promise.resolve(false)
  return new Promise((resolve) => {
    try {
      const child = spawn(command[0], command[1], { stdio: 'ignore', detached: true })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}
