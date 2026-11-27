'use strict'

// netshell-core - the shared capability behind the NetShell apps.
//
//   const core = require('./vendor/netshell-core')
//
//   core.platforms.ensureSlugFoldersExist(romRoot)
//   core.platforms.romFolder(romRoot, 'psx')             // guarded against unknown slugs
//   core.retroArchCores.getCoreFileName('snes')          // 'snes9x_libretro.dll', or null
//
//   const registry = core.EmulatorRegistry.load(path.join(appData, 'emulators.json'))
//   registry.set('psx', duckStationExe)
//   registry.save(path.join(appData, 'emulators.json'))
//
//   const found = core.wiring.detectEmulators()      // what is installed, from disk
//   core.wiring.wireBios(found[0], { biosRoot, romsRoot })   // BIOS folder in that emulator's config
//   core.configFile.setIniValue(file, 'BIOS', 'SearchDirectory', dir)   // the writer underneath
//
//   core.library.scan({ romsRoot, registry })        // every platform folder with games in it
//   core.library.launch({ romsRoot, slug, romPath }) // start one, with the emulator it resolves to
//
// Everything is synchronous and dependency-free, so it works unchanged in Electron's main
// process, in a preload script, and in plain Node scripts/tests. No build step, no bundler.

const platforms = require('./platforms')
const retroArchCores = require('./retroarch-cores')
const emulatorConfig = require('./emulator-config')
const { EmulatorRegistry } = require('./emulator-registry')
const configFile = require('./config-file')
const wiring = require('./emulator-wiring')
const library = require('./library')

module.exports = {
  platforms,
  retroArchCores,
  emulatorConfig,
  EmulatorRegistry,
  configFile,
  wiring,
  library,
}
