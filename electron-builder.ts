import type { Configuration } from 'electron-builder'

const sqlite = '**/node_modules/better-sqlite3-multiple-ciphers'

const config: Configuration = {
  appId: 'io.github.shyanorn.local-ledger',
  productName: 'Local Ledger',
  directories: { output: 'release' },
  files: [
    'out/**',
    // The package ships sources and prebuilds for every platform; keep only
    // the N-API binary of the target.
    `!${sqlite}/{deps,src}/**`,
    `!${sqlite}/binding.gyp`,
    `!${sqlite}/prebuilds/!(\${platform}-\${arch}).node`,
  ],
  // Every native module ships N-API prebuilds; nothing is rebuilt for Electron.
  npmRebuild: false,
  // No auto-update (D006), so no update feed is written into the app.
  publish: null,
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    // The renderer is served from app://, never from file://.
    grantFileProtocolExtraPrivileges: false,
    enableCookieEncryption: true,
  },
  mac: {
    target: ['dmg'],
    category: 'public.app-category.finance',
    // Ad-hoc signature: unsigned apps do not run on arm64 Macs (D006).
    identity: '-',
    hardenedRuntime: true,
    // No spaces, so release file names need no quoting.
    artifactName: 'local-ledger-${version}-mac-${arch}.${ext}',
  },
  win: {
    target: ['nsis'],
    artifactName: 'local-ledger-${version}-windows-${arch}-setup.${ext}',
  },
  linux: {
    // An AppImage names x64 x86_64; the name matches the other downloads.
    // Ubuntu and Debian install the deb, whose AppArmor profile lets the
    // sandbox start where Ubuntu restricts user namespaces (D063); other
    // distributions run the AppImage.
    target: [
      { target: 'deb', arch: ['x64'] },
      { target: 'AppImage', arch: ['x64'] },
    ],
    // Not a personal address: the package's metadata is public.
    maintainer: 'Aaron Yang <sHyanorn@users.noreply.github.com>',
    // The deb's one-line summary, which is empty without it.
    synopsis: 'Personal finance with an encrypted database',
    artifactName: 'local-ledger-${version}-linux-x64.${ext}',
    // electron-builder's AppImage default passes a switch that turns the
    // sandbox off, which the app refuses (D010).
    executableArgs: [],
  },
}

export default config
