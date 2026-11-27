'use strict'

// The library behind a ROM grid: which folder holds a platform's games, which files in it are
// playable, and which emulator starts one.
//
// The apps keep their own settings - the ROM root, the per-platform registry, the dialogs - and
// this module does the reading and the resolving, so NetShell's Gaming tab and NetShell ROMs list
// and start the same library the same way.
//
//   core.library.scan({ romsRoot })                            every platform folder with games in it
//   core.library.scan({ romsRoot, registry })                  ... letting the registry's picks win
//   core.library.launch({ romsRoot, slug, romPath, registry }) start one ROM; throws when it cannot
//   core.library.buildCommand(launcher, romPath)               the exe and argv, without starting it
//
// The registry is passed in, never created here: it is the app's file, and an app without one
// simply gets the core map plus RetroArch.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const platforms = require('./platforms')
const retroArchCores = require('./retroarch-cores')
const emulatorConfig = require('./emulator-config')
const wiring = require('./emulator-wiring')

// A multi-disc set nests a folder or two; a runaway tree must not freeze a window, so the scan
// stops descending at this depth and stops collecting at this many files.
const DEFAULT_MAX_DEPTH = 3
const DEFAULT_MAX_GAMES = 20000

function platformFor(platform) {
  if (typeof platform !== 'string') return platform
  const found = platforms.find(platform)
  if (found === null) throw new Error(`"${platform}" is not in the platform table.`)
  return found
}

/** The files in one platform folder that the table says are ROMs for that platform. */
function listRoms(folder, platform, { maxDepth = DEFAULT_MAX_DEPTH, maxGames = DEFAULT_MAX_GAMES } = {}) {
  const known = platformFor(platform)
  const games = []

  const walk = (directory, remainingDepth) => {
    let entries
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }

    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(directory, entry.name)

      if (entry.isDirectory()) {
        if (remainingDepth > 0) walk(full, remainingDepth - 1)
        continue
      }
      if (!entry.isFile()) continue

      const extension = path.extname(entry.name).toLowerCase()
      if (!platforms.acceptsExtension(known, extension)) continue

      let bytes = 0
      try {
        bytes = fs.statSync(full).size
      } catch {}

      games.push({
        id: full,
        title: path.basename(entry.name, path.extname(entry.name)),
        file: entry.name,
        path: full,
        extension,
        bytes,
      })

      if (games.length >= maxGames) return
    }
  }

  walk(folder, maxDepth)
  return games
}

/**
 * Splits a command-line template into argv, dropping the quoting the template owns. Electron is
 * given an array and quotes the paths itself, so a ROM in "C:\Roms\Sony PlayStation" survives.
 */
function splitArguments(template) {
  const tokens = []
  const pattern = /"([^"]*)"|(\S+)/g
  let match

  while ((match = pattern.exec(template)) !== null) {
    const token = match[1] ?? match[2]
    if (token.length > 0) tokens.push(token)
  }

  return tokens
}

/** RetroArch, when the core map gives this platform a core and RetroArch is installed here. */
function retroArchLaunch(slug, found) {
  const coreFile = retroArchCores.getCoreFileName(slug)
  if (coreFile === null) return null

  const retroArch = found.find((emulator) => emulator.id === 'retroarch')
  if (!retroArch) return null

  return {
    emulatorPath: retroArch.exePath,
    argumentTemplate: `-L "${path.join(retroArch.installDir, 'cores', coreFile)}" "{rom}"`,
  }
}

/**
 * The launcher for one platform: the registry first, because that is the user's explicit choice,
 * then the core map plus RetroArch. Null means nothing here can start that platform yet.
 */
function launcherFor(slug, { registry = null, found } = {}) {
  const installed = found ?? wiring.detectEmulators()

  if (registry !== null && typeof registry.for === 'function') {
    const recorded = registry.for(slug)
    if (recorded !== null && typeof recorded.emulatorPath === 'string' && recorded.emulatorPath.length > 0) {
      return { config: recorded, source: 'registry' }
    }
  }

  const automatic = retroArchLaunch(slug, installed)
  return automatic === null ? null : { config: automatic, source: 'core-map' }
}

/** "RetroArch", "DuckStation", or the exe's own name - what a card shows next to a platform. */
function launcherName(launcher) {
  if (launcher === null) return null

  const exeName = path.basename(launcher.config.emulatorPath).toLowerCase()
  const known = wiring.EMULATORS.find((emulator) => {
    return emulator.exeNames.some((candidate) => candidate.toLowerCase() === exeName)
  })

  return known ? known.name : path.basename(launcher.config.emulatorPath, path.extname(launcher.config.emulatorPath))
}

/** The executable and argv that start one ROM, without starting it. */
function buildCommand(launcher, romPath) {
  const config = launcher && launcher.config ? launcher.config : launcher
  const { emulatorPath, argumentTemplate } = emulatorConfig.normalizeConfig(config ?? {})
  if (emulatorPath === null) throw new Error('That launcher has no emulator path.')

  return {
    emulatorPath,
    args: splitArguments(emulatorConfig.formatArguments({ emulatorPath, argumentTemplate }, romPath)),
  }
}

/** One entry per platform folder that actually holds something playable. */
function scan({ romsRoot, registry = null, found, maxDepth, maxGames } = {}) {
  if (typeof romsRoot !== 'string' || romsRoot.length === 0) {
    throw new Error('scan needs a romsRoot - the folder holding one sub-folder per platform slug.')
  }

  const installed = found ?? wiring.detectEmulators()
  const listed = []
  let totalGames = 0

  for (const platform of platforms.all()) {
    const folder = path.join(romsRoot, platform.slug)
    const games = listRoms(folder, platform, { maxDepth, maxGames })
    if (games.length === 0) continue

    const launcher = launcherFor(platform.slug, { registry, found: installed })
    totalGames += games.length

    listed.push({
      slug: platform.slug,
      name: platform.name,
      category: platform.category,
      folder,
      count: games.length,
      games,
      launcher: launcher === null
        ? null
        : {
            name: launcherName(launcher),
            emulatorPath: launcher.config.emulatorPath,
            argumentTemplate: launcher.config.argumentTemplate,
            source: launcher.source,
          },
    })
  }

  listed.sort((a, b) => a.name.localeCompare(b.name))

  return {
    romsRoot,
    coreVersion: platforms.coreVersion(),
    platformsKnown: platforms.all().length,
    emulators: installed.map((emulator) => ({ id: emulator.id, name: emulator.name, exePath: emulator.exePath })),
    totalGames,
    platforms: listed,
  }
}

/**
 * Starts one ROM with the emulator its platform resolves to. Everything that can go wrong is a
 * thrown Error with a sentence the window can show: an unknown platform, a file outside the root
 * the caller scanned (a path is never a licence to start something else), a missing ROM, no
 * emulator, or an emulator that has been uninstalled since.
 */
function launch({ romsRoot, slug, romPath, registry = null, found } = {}) {
  const platform = platforms.find(slug)
  if (platform === null) throw new Error(`"${slug}" is not in the platform table.`)

  if (typeof romPath !== 'string' || romPath.length === 0) throw new Error('launch needs a ROM path.')
  const root = path.resolve(String(romsRoot || ''))
  const resolved = path.resolve(romPath)
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`${path.basename(resolved)} is not in ${root}.`)
  }
  if (!fs.existsSync(resolved)) throw new Error(`${path.basename(resolved)} is not there any more.`)

  const launcher = launcherFor(platform.slug, { registry, found: found ?? wiring.detectEmulators() })
  if (launcher === null) throw new Error(`No emulator for ${platform.name} yet - pick one, or install RetroArch.`)
  if (!fs.existsSync(launcher.config.emulatorPath)) {
    throw new Error(`${launcher.config.emulatorPath} is not installed any more.`)
  }

  const { emulatorPath, args } = buildCommand(launcher, resolved)
  const child = spawn(emulatorPath, args, { detached: true, stdio: 'ignore' })
  child.unref()

  return { platform: platform.name, emulator: launcherName(launcher), args }
}

module.exports = {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_GAMES,
  listRoms,
  splitArguments,
  retroArchLaunch,
  launcherFor,
  launcherName,
  buildCommand,
  scan,
  launch,
}
