'use strict'

const api = window.netshellRoms

const elements = {
  coreLine: document.getElementById('core-line'),
  root: document.getElementById('roms-root'),
  summary: document.getElementById('summary'),
  platforms: document.getElementById('platforms'),
  empty: document.getElementById('empty'),
  error: document.getElementById('error'),
  filter: document.getElementById('filter'),
}

let state = null
let filter = ''

function showError(message) {
  elements.error.textContent = message
  elements.error.hidden = message === null || message === undefined
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

/** One row per ROM. The button asks the main process to start it and reports what happened. */
function gameRow(platform, game) {
  const row = document.createElement('li')
  row.className = 'game'

  const title = document.createElement('span')
  title.className = 'title'
  title.textContent = game.title
  title.title = game.file

  const extension = document.createElement('span')
  extension.className = 'badge'
  extension.textContent = game.extension.replace('.', '')

  const size = document.createElement('span')
  size.className = 'size'
  size.textContent = formatBytes(game.bytes)

  const play = document.createElement('button')
  play.className = 'primary'
  play.textContent = 'Play'
  play.disabled = platform.launcher === null
  play.title = platform.launcher === null ? 'Set an emulator for this platform first' : `Open with ${platform.launcher.name}`
  play.addEventListener('click', async () => {
    play.disabled = true
    showError(null)
    try {
      const result = await api.launch(platform.slug, game.path)
      elements.summary.dataset.last = `Started ${game.title} in ${result.emulator}.`
    } catch (error) {
      showError(error.message)
    } finally {
      play.disabled = platform.launcher === null
    }
  })

  row.append(title, extension, size, play)
  return row
}

function launcherLine(platform) {
  const line = document.createElement('div')
  line.className = 'launcher'

  const text = document.createElement('span')
  if (platform.launcher === null) {
    text.className = 'muted'
    text.textContent = 'No emulator set'
  } else {
    text.textContent = `${platform.launcher.name}${platform.launcher.source === 'core-map' ? ' (core map)' : ''}`
  }

  const actions = document.createElement('div')
  actions.className = 'row-actions'

  const set = document.createElement('button')
  set.className = 'ghost'
  set.textContent = platform.launcher === null ? 'Set emulator…' : 'Change…'
  set.addEventListener('click', async () => {
    set.disabled = true
    try {
      state = await api.setEmulator(platform.slug)
      render()
    } catch (error) {
      showError(error.message)
    } finally {
      set.disabled = false
    }
  })
  actions.append(set)

  if (platform.launcher !== null && platform.launcher.source === 'registry') {
    const clear = document.createElement('button')
    clear.className = 'ghost'
    clear.textContent = 'Use default'
    clear.addEventListener('click', async () => {
      clear.disabled = true
      try {
        state = await api.clearEmulator(platform.slug)
        render()
      } catch (error) {
        showError(error.message)
      } finally {
        clear.disabled = false
      }
    })
    actions.append(clear)
  }

  line.append(text, actions)
  return line
}

function platformCard(platform) {
  const card = document.createElement('section')
  card.className = 'panel platform'

  const head = document.createElement('div')
  head.className = 'platform-head'

  const name = document.createElement('h2')
  name.textContent = platform.name

  const count = document.createElement('span')
  count.className = 'badge'
  count.textContent = `${platform.games.length} game${platform.games.length === 1 ? '' : 's'}`

  const slug = document.createElement('code')
  slug.className = 'slug'
  slug.textContent = platform.slug
  slug.title = platform.folder

  head.append(name, count, slug)

  const list = document.createElement('ul')
  list.className = 'games'
  for (const game of platform.games) list.append(gameRow(platform, game))

  card.append(head, launcherLine(platform), list)
  return card
}

function matching(platform, needle) {
  if (needle.length === 0) return platform.games
  return platform.games.filter((game) => {
    return game.title.toLowerCase().includes(needle) || platform.name.toLowerCase().includes(needle)
  })
}

function render() {
  const { settings, platforms, totalGames, platformsKnown, coreVersion, emulators } = state

  elements.coreLine.textContent = `Core ${coreVersion} · ${platformsKnown} platforms · ${emulators.length} emulator${
    emulators.length === 1 ? '' : 's'
  } found`
  elements.root.textContent = settings.romsRoot

  const needle = filter.trim().toLowerCase()
  const shown = platforms
    .map((platform) => ({ platform, games: matching(platform, needle) }))
    .filter((entry) => entry.games.length > 0)

  elements.platforms.replaceChildren()
  for (const entry of shown) {
    elements.platforms.append(platformCard({ ...entry.platform, games: entry.games }))
  }

  const shownGames = shown.reduce((sum, entry) => sum + entry.games.length, 0)
  const parts = [`${shownGames} of ${totalGames} game${totalGames === 1 ? '' : 's'}`, `${shown.length} of ${platforms.length} platform${platforms.length === 1 ? '' : 's'} with ROMs`]
  if (elements.summary.dataset.last) parts.push(elements.summary.dataset.last)
  elements.summary.textContent = parts.join(' · ')

  elements.empty.hidden = totalGames > 0
}

async function refresh(load) {
  const button = document.getElementById('rescan')
  button.disabled = true
  try {
    state = await load()
    render()
    showError(null)
  } catch (error) {
    showError(error.message)
  } finally {
    button.disabled = false
  }
}

elements.filter.addEventListener('input', () => {
  filter = elements.filter.value
  if (state !== null) render()
})

document.getElementById('rescan').addEventListener('click', () => refresh(() => api.state()))

document.getElementById('pick-root').addEventListener('click', async (event) => {
  event.currentTarget.disabled = true
  try {
    state = await api.pickRoot()
    render()
  } catch (error) {
    showError(error.message)
  } finally {
    event.currentTarget.disabled = false
  }
})

refresh(() => api.state())

// --- The family accent ---------------------------------------------------------------------------
// One colour, six shades, read from NetShell's Settings → Theme. Polled rather than pushed, because
// this program has no channel back to the shell: cheap, and it picks a change up within a few
// seconds without a restart.

const ACCENT_FALLBACK = '#f2f2f2'

function shadeParts(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''))
  return match ? [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)] : null
}

function toHex(channels) {
  return '#' + channels.map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')
}

function mixTo(target, amount) {
  const channels = shadeParts(currentAccent) || [242, 242, 242]
  const towards = target === 'white' ? 255 : 0
  return toHex(channels.map((value) => value + (towards - value) * amount))
}

let currentAccent = ACCENT_FALLBACK

function applyAccent(accent) {
  const channels = shadeParts(accent)
  if (!channels) return
  currentAccent = accent
  const root = document.documentElement.style
  const luminance = (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) / 255
  root.setProperty('--accent', accent)
  root.setProperty('--accent-ink', luminance > 0.55 ? '#0a0a0a' : '#f5f5f5')
  root.setProperty('--shade-100', mixTo('white', 0.82))
  root.setProperty('--shade-200', mixTo('white', 0.62))
  root.setProperty('--shade-300', mixTo('white', 0.36))
  root.setProperty('--shade-400', accent)
  root.setProperty('--shade-500', mixTo('black', 0.3))
  root.setProperty('--shade-600', mixTo('black', 0.55))
}

async function syncShellAccent() {
  const bridge = window.netshellRoms
  if (!bridge || typeof bridge.accent !== 'function') return
  try {
    const accent = await bridge.accent()
    if (accent && accent !== currentAccent) applyAccent(accent)
  } catch {
    // the window keeps the accent it already has
  }
}

syncShellAccent()
setInterval(syncShellAccent, 4000)
