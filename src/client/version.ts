import manifest from '../../package.json' with { type: 'json' }

/** CLI version for User-Agent, from package.json. */
export const CLI_VERSION: string = manifest.version
