import pkg from '../../package.json'

const envVersion = import.meta.env.VITE_APP_VERSION as string | undefined

/** Frontend application version — resolved from package.json, overridable via VITE_APP_VERSION. */
export const APP_VERSION: string = envVersion && envVersion.length > 0 ? envVersion : pkg.version

/** The version to show: `dev` on the dev server, like the API in development. */
export const BUILD_VERSION: string = import.meta.env.DEV ? 'dev' : APP_VERSION

/** `0.17.0` as `v0.17.0`; `dev` stays as it is. */
export const versionLabel = (version: string): string => (/^\d/.test(version) ? `v${version}` : version)
