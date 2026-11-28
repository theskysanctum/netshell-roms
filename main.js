'use strict'

// NetShell ROMs - the library that reads what NetShell Setup set up.
//
// Everything it knows about platforms, cores and launch arguments comes from the vendored core:
//   core.library.scan / core.library.launch   the listing and the resolution, shared with NetShell
//   core.EmulatorRegistry                     per-platform launcher, this app's own file
//   core.wiring.detectEmulators               what is installed, from disk
//
// It keeps its own files under its own userData folder: roms.json (emulator paths picked by hand)
// and emulators.json (the registry). The folders are not its own — the games folder, the drive pools
// and the emulators folder come from the shell's shared settings (paths.js), so a library on
// another drive is the same library the launcher and the other programs read.

const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const core = require('./vendor/netshell-core')
const paths = require('./paths')

const SMOKE = process.argv.includes('--smoke')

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
  return { overrides: {} }
}

function currentSettings() {
  if (settings === null) {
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
  }

  // The folders belong to Settings → Advanced, so they are read fresh each time rather than saved
  // here: one choice covers every program, and a change made in the shell shows up on the next scan.
  const shared = paths.read()
  return { ...settings, romsRoot: shared.romsRoot, pools: shared.pools, emulatorsRoot: shared.emulatorsRoot }
}

function saveSettings(patch = {}) {
  // Only this app's own settings are stored here; the folders are the shell's.
  const { romsRoot, pools, emulatorsRoot, ...own } = { ...currentSettings(), ...patch }
  settings = own
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  fs.writeFileSync(settingsFile(), `${JSON.stringify(settings, null, 2)}\n`)
  return currentSettings()
}

function currentRegistry() {
  if (registry === null) registry = core.EmulatorRegistry.load(registryFile())
  return registry
}

function detectedEmulators() {
  // One level into the shared emulators folder, which is where NetShell Store installs.
  return core.wiring.detectEmulators({
    overrides: currentSettings().overrides,
    extraRoots: paths.emulatorRoots(),
  })
}

/** The folder a ROM was read from: the root its platform has to be launched against. */
function rootFor(romPath) {
  const file = path.resolve(romPath).toLowerCase()
  return paths.romRoots().find((root) => {
    const base = path.resolve(root).toLowerCase()
    return file === base || file.startsWith(`${base}${path.sep}`)
  }) || ''
}

/**
 * The whole library: one entry per platform folder that actually holds something playable.
 *
 * The games folder and every drive pool are read as one library, so a collection split across
 * drives is listed once, with all of its games.
 */
function scan() {
  const found = detectedEmulators()
  const roots = paths.romRoots()
  const merged = new Map()
  let coreVersion = null
  let platformsKnown = 0
  let totalGames = 0

  for (const root of roots) {
    let base
    try {
      base = core.library.scan({ romsRoot: root, registry: currentRegistry(), found })
    } catch {
      // A missing or unreadable pool costs its own games, not the rest of the library.
      continue
    }
    if (coreVersion === null) {
      coreVersion = base.coreVersion
      platformsKnown = base.platformsKnown
    }
    totalGames += base.totalGames

    for (const platform of base.platforms) {
      const entry = merged.get(platform.slug)
      if (entry === undefined) {
        merged.set(platform.slug, { ...platform, folder: root, games: [...platform.games] })
        continue
      }
      entry.games = [...entry.games, ...platform.games]
      entry.count = entry.games.length
      if (entry.launcher === null && platform.launcher !== null) entry.launcher = platform.launcher
    }
  }

  return {
    settings: currentSettings(),
    romsRoot: roots[0],
    roots,
    coreVersion: coreVersion ?? core.platforms.coreVersion(),
    platformsKnown: platformsKnown || core.platforms.all().length,
    totalGames,
    emulators: found.map((emulator) => ({ id: emulator.id, name: emulator.name, exePath: emulator.exePath })),
    platforms: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }
}

/** Starts one ROM with the emulator its platform resolves to; the core owns the check and spawn. */
function launch(slug, romPath) {
  return core.library.launch({
    romsRoot: rootFor(romPath),
    slug,
    romPath,
    registry: currentRegistry(),
    found: detectedEmulators(),
  })
}

function registerHandlers() {
  ipcMain.handle('roms:state', () => scan())

  ipcMain.handle('roms:pick-root', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose the games folder',
      defaultPath: currentSettings().romsRoot,
      properties: ['openDirectory', 'createDirectory'],
    })

    if (result.canceled || result.filePaths.length === 0) return scan()

    // Written to the shared settings, so every other NetShell program reads the same folder.
    paths.write({ romsRoot: result.filePaths[0] })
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
    backgroundColor: '#0a0a0a',
    // The window wears the glyph its tile wears, so the bar, Alt-Tab and the taskbar agree.
    icon: path.join(__dirname, 'assets', 'icon.png'),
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

// The accent NetShell's Settings → Theme holds. These programs are built and shipped on their own,
// so they read the shell's settings file rather than sharing a module with it: no coupling, and the
// window still opens in the right colour when it is started on its own.
function shellAccent() {
  try {
    const file = path.join(app.getPath('appData'), 'netshell', 'settings.json')
    const prefs = JSON.parse(fs.readFileSync(file, 'utf8'))
    const accent = String(prefs.accent || '')
    return /^#[0-9a-f]{6}$/i.test(accent) ? accent.toLowerCase() : '#f2f2f2'
  } catch {
    return '#f2f2f2'
  }
}

ipcMain.handle('theme:accent', () => shellAccent())
