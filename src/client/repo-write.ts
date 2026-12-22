import { redactGitHubTokens } from './cli-error.js'
import { post, type HttpOptions } from './http.js'
import type { AddRepoCommitInput, ProposeRepoChangeInput } from './types.js'

export const maxRepoFileBytes = 1_000_000
export const maxRepoChangeBytes = 3_000_000
const maxRepoJsonBytes = 4_000_000

export class RepoInputError extends Error {}

function rejectToken(text: string | undefined, message: string): void {
  if (text !== undefined && redactGitHubTokens(text) !== text) throw new RepoInputError(message)
}

export async function postRepoWrite<T>(
  path: string,
  body: ProposeRepoChangeInput | AddRepoCommitInput | { body: string },
  opts: HttpOptions,
): Promise<T> {
  if ('title' in body) {
    rejectToken(body.title, 'A pull request címe GitHub-tokent tartalmaz.')
    rejectToken(body.body, 'A pull request leírása GitHub-tokent tartalmaz.')
    rejectToken(body.commitMessage, 'A commit üzenete GitHub-tokent tartalmaz.')
  } else if ('message' in body) {
    rejectToken(body.message, 'A commit üzenete GitHub-tokent tartalmaz.')
  } else {
    rejectToken(body.body, 'A hozzászólás GitHub-tokent tartalmaz.')
  }

  if ('files' in body) {
    let totalBytes = 0
    for (const file of body.files) {
      if (!('content' in file)) continue
      const bytes = Buffer.byteLength(file.content)
      if (bytes > maxRepoFileBytes) throw new RepoInputError(`A fájl mérete meghaladja az 1 MB-ot: ${file.path}`)
      totalBytes += bytes
      if (totalBytes > maxRepoChangeBytes) throw new RepoInputError('A módosítások együttes mérete meghaladja a 3 MB-ot.')
      rejectToken(file.content, `A fájl GitHub-tokent tartalmaz: ${file.path}`)
    }
  }

  if (Buffer.byteLength(JSON.stringify(body)) > maxRepoJsonBytes) {
    throw new RepoInputError('A JSON-kérés mérete meghaladja a 4 MB-ot.')
  }
  return post(path, body, opts)
}
