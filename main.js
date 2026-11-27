'use strict'

// NetShell ROMs - the library that reads what NetShell Setup set up.
//
// Everything it knows about platforms, cores and launch arguments comes from the vendored core:
//   core.platforms.all / acceptsExtension   which files count as a ROM, and for which platform
//   core.retroArchCores.getCoreFileName     the core a RetroArch-owned platform needs
//   core.emulatorConfig.formatArguments     the {rom} template, already quoted
//   core.EmulatorRegistry                   per-platform launcher, this app's own file
//   core.wiring.detectEmulators             what is installed, from disk
//
// It keeps exactly two files, both under its own userData folder: roms.json (ROM root, plus
// emulator paths picked by hand) and emulators.json (the registry). Nothing is shared with any
// other NetShell program, and nothing is read from a sibling application.

const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const core = require('./vendor/netshell-core')

const SMOKE = process.argv.includes('--smoke')
const DEFAULT_ROOT = path.join(os.homedir(), 'NetShell', 'ROMs')

// A ROM root with multi-disc sets nests a folder or two, but a runaway tree must not freeze the
// window: the scan stops descending at this depth and stops collecting at this many files.
const MAX_DEPTH = 3
const MAX_GAMES = 20000

app.setName('NetShell ROMs')

let mainWindow = null
let settings = null
let registry = null

function settingsFile() {
  return path.join(app.getPath('userData'), 'roms.json')
}

function registryFile() {
  return path.join(app.getPath('userData'), 'emulators.json')
}

function defaultSettings() {
  return { romsRoot: DEFAULT_ROOT, overrides: {} }
}

function currentSettings() {
  if (settings !== null) return settings

  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
    const defaults = defaultSettings()
    settings = {
      ...defaults,
      ...parsed,
      overrides: { ...defaults.overrides, ...(parsed.overrides || {}) },
    }
  } catch {
    settings = defaultSettings()
  }

  return settings
}

function saveSettings(patch = {}) {
  settings = { ...currentSettings(), ...patch }
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  fs.writeFileSync(settingsFile(), `${JSON.stringify(settings, null, 2)}\n`)
  return settings
}

function currentRegistry() {
  if (registry === null) registry = core.EmulatorRegistry.load(registryFile())
  return registry
}

function detectedEmulators() {
  return core.wiring.detectEmulators({ overrides: currentSettings().overrides })
}

/**
 * RetroArch is the one emulator the app can configure without asking: the core map says which
 * core a platform needs, and RetroArch is installed in a known place. Everything else is a
 * per-platform choice the user makes once.
 */
function retroArchLaunch(slug, found) {
  const coreFile = core.retroArchCores.getCoreFileName(slug)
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
 * then the core map plus RetroArch. Null means this app cannot start that platform yet.
 */
function launcherFor(slug, found) {
  const recorded = currentRegistry().for(slug)
  if (recorded !== null && typeof recorded.emulatorPath === 'string' && recorded.emulatorPath.length > 0) {
    return { config: recorded, source: 'registry' }
  }

  const automatic = retroArchLaunch(slug, found)
  return automatic === null ? null : { config: automatic, source: 'core-map' }
}

/** "RetroArch", "DuckStation", or the exe's own name - what the card shows next to a platform. */
function launcherName(launcher) {
  if (launcher === null) return null

  const exeName = path.basename(launcher.config.emulatorPath).toLowerCase()
  const known = core.wiring.EMULATORS.find((emulator) => {
    return emulator.exeNames.some((candidate) => candidate.toLowerCase() === exeName)
  })

  return known ? known.name : path.basename(launcher.config.emulatorPath, path.extname(launcher.config.emulatorPath))
}

/** Collects the files in one platform folder that the table says are ROMs for that platform. */
function listRoms(folder, platform) {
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
      if (!core.platforms.acceptsExtension(platform, extension)) continue

      let bytes = 0
      try {
        bytes = fs.statSync(full).size
      } catch {}

      games.push({
        title: path.basename(entry.name, path.extname(entry.name)),
        file: entry.name,
        path: full,
        extension,
        bytes,
      })

      if (games.length >= MAX_GAMES) return
    }
  }

  walk(folder, MAX_DEPTH)
  return games
}

/** The whole library: one entry per platform folder that actually holds something playable. */
function scan() {
  const { romsRoot } = currentSettings()
  const found = detectedEmulators()
  const platforms = []
  let totalGames = 0

  for (const platform of core.platforms.all()) {
    const folder = path.join(romsRoot, platform.slug)
    const games = listRoms(folder, platform)
    if (games.length === 0) continue

    const launcher = launcherFor(platform.slug, found)
    totalGames += games.length

    platforms.push({
      slug: platform.slug,
      name: platform.name,
      category: platform.category,
      folder,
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

  platforms.sort((a, b) => a.name.localeCompare(b.name))

  return {
    settings: currentSettings(),
    coreVersion: core.platforms.coreVersion(),
    platformsKnown: core.platforms.all().length,
    emulators: found.map((emulator) => ({ id: emulator.id, name: emulator.name, exePath: emulator.exePath })),
    totalGames,
    platforms,
  }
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

function launch(slug, romPath) {
  const platform = core.platforms.find(slug)
  if (platform === null) throw new Error(`"${slug}" is not in the platform table.`)
  if (typeof romPath !== 'string' || !fs.existsSync(romPath)) throw new Error(`${romPath} is not there any more.`)

  const launcher = launcherFor(slug, detectedEmulators())
  if (launcher === null) {
    throw new Error(`No emulator set for ${platform.name}. Point this app at one first.`)
  }

  const { emulatorPath, argumentTemplate } = launcher.config
  if (!fs.existsSync(emulatorPath)) throw new Error(`${emulatorPath} is not installed any more.`)

  const args = splitArguments(core.emulatorConfig.formatArguments({ emulatorPath, argumentTemplate }, romPath))
  const child = spawn(emulatorPath, args, { detached: true, stdio: 'ignore' })
  child.unref()

  return { platform: platform.name, emulator: path.basename(emulatorPath), args }
}

function registerHandlers() {
  ipcMain.handle('roms:state', () => scan())

  ipcMain.handle('roms:pick-root', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose the ROM root',
      defaultPath: currentSettings().romsRoot,
      properties: ['openDirectory', 'createDirectory'],
    })

    if (result.canceled || result.filePaths.length === 0) return scan()

    saveSettings({ romsRoot: result.filePaths[0] })
    return scan()
  })

  ipcMain.handle('roms:set-emulator', async (_event, slug) => {
    if (!core.platforms.isKnownSlug(slug)) throw new Error(`"${slug}" is not in the platform table.`)

    const result = await dialog.showOpenDialog(mainWindow, {
      title: `Choose the emulator for ${core.platforms.find(slug).name}`,
      properties: ['openFile'],
      filters: [{ name: 'Executables', extensions: ['exe'] }],
    })

    if (result.canceled || result.filePaths.length === 0) return scan()

    currentRegistry().set(slug, result.filePaths[0])
    currentRegistry().save(registryFile())
    return scan()
  })

  ipcMain.handle('roms:clear-emulator', (_event, slug) => {
    currentRegistry().remove(slug)
    currentRegistry().save(registryFile())
    return scan()
  })

  ipcMain.handle('roms:launch', (_event, slug, romPath) => launch(slug, romPath))
}

function createWindow({ show = true } = {}) {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    show,
    backgroundColor: '#0a0e14',
    title: 'NetShell ROMs',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  mainWindow.removeMenu()
  mainWindow.loadFile(path.join(__dirname, 'index.html'))
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  return mainWindow
}

registerHandlers()

/**
 * --smoke: boots Electron, loads the real window hidden, and reports what the renderer ended up
 * showing plus any renderer error, so a broken preload, CSP or renderer exception fails a check
 * instead of only showing up when someone opens the window.
 */
function runSmoke() {
  const errors = []
  const window = createWindow({ show: false })

  window.webContents.on('console-message', (...args) => {
    const details = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : null
    const level = details ? details.level : args[1]
    const message = details ? details.message : args[2]
    if (level === 'error' || level === 3) errors.push(String(message))
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    errors.push(`renderer gone: ${details.reason}`)
  })

  window.webContents.once('did-finish-load', async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))

    let rendered = null
    try {
      rendered = await window.webContents.executeJavaScript(
        `({
          cards: document.querySelectorAll('.platform').length,
          rows: document.querySelectorAll('.game').length,
          playable: document.querySelectorAll('.game button:not(:disabled)').length,
          coreLine: document.getElementById('core-line').textContent,
          root: document.getElementById('roms-root').textContent,
          summary: document.getElementById('summary').textContent,
        })`,
      )
    } catch (error) {
      errors.push(`executeJavaScript: ${error.message}`)
    }

    const state = scan()
    process.stdout.write(
      `${JSON.stringify({
        ok: errors.length === 0,
        coreVersion: state.coreVersion,
        platformsKnown: state.platformsKnown,
        totalGames: state.totalGames,
        platforms: state.platforms.map((platform) => `${platform.slug}:${platform.games.length}`),
        emulators: state.emulators.map((emulator) => emulator.id),
        settingsFile: settingsFile(),
        rendered,
        errors,
      })}\n`,
    )

    app.quit()
  })
}

app.whenReady().then(() => {
  if (SMOKE) {
    runSmoke()
    return
  }

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
