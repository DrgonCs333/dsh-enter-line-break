import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const EDITOR_SELECTOR = '[data-composer-input]'
const CARD_SELECTOR = '[data-composer-card]'
const MENU_SELECTOR = '[data-trigger-menu] [role="listbox"][aria-activedescendant]'

class FakeElement {
  constructor({ editor = false, role = 'generic' } = {}) {
    this.editor = editor
    this.role = role
    this.isContentEditable = editor
    this.attributes = new Set()
    this.attributeValues = new Map()
    this.card = null
    this.activeTriggerMenu = false
    this.dispatched = []
  }

  setAttribute(name, value = '') {
    this.attributes.add(name)
    this.attributeValues.set(name, value)
  }

  hasAttribute(name) {
    return this.attributes.has(name)
  }

  closest(selector) {
    if (selector === EDITOR_SELECTOR) {
      if (this.role === 'editor') return this
      return this.role === 'editor-child' ? this.ownerEditor : null
    }
    if (selector === CARD_SELECTOR) {
      return this.role === 'editor' || this.role === 'editor-child' ? this.card : null
    }
    return null
  }

  querySelector(selector) {
    return selector === MENU_SELECTOR && this.activeTriggerMenu ? {} : null
  }

  dispatchEvent(event) {
    this.dispatched.push(event)
    const environment = this.ownerEditor?.environment ?? this.environment
    for (const listener of [...environment.listeners]) listener(event)
    return !event.defaultPrevented
  }
}

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type
    Object.assign(this, init)
    this.defaultPrevented = false
    this.immediatePropagationStopped = false
    this.preventDefaultCalls = 0
  }

  preventDefault() {
    this.defaultPrevented = true
    this.preventDefaultCalls += 1
  }

  stopImmediatePropagation() {
    this.immediatePropagationStopped = true
  }

  getModifierState(name) {
    return Boolean(this.modifiers?.has(name))
  }
}

function createEnvironment({ shortcuts, includeShortcuts = shortcuts !== undefined } = {}) {
  const listeners = new Set()
  const composition = { start: new Set(), end: new Set() }
  const cleanups = []
  const warnings = []
  let definition
  const environment = {
    listeners,
    cleanups,
    warnings,
    definition,
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value
        },
      },
      addEventListener(type, listener) {
        if (type === 'keydown') listeners.add(listener)
        else if (type === 'compositionstart') composition.start.add(listener)
        else if (type === 'compositionend') composition.end.add(listener)
        else assert.fail(`unexpected event type: ${type}`)
      },
      removeEventListener(type, listener) {
        if (type === 'keydown') {
          assert.equal(listeners.delete(listener), true, 'the installed listener is removed')
        } else if (type === 'compositionstart') {
          assert.equal(composition.start.delete(listener), true, 'the composition start listener is removed')
        } else if (type === 'compositionend') {
          assert.equal(composition.end.delete(listener), true, 'the composition end listener is removed')
        } else assert.fail(`unexpected event type: ${type}`)
      },
    },
  }

  const context = vm.createContext({
    window: environment.window,
    Element: FakeElement,
    HTMLElement: FakeElement,
    KeyboardEvent: FakeKeyboardEvent,
    queueMicrotask,
    console: { warn: (...args) => warnings.push(args) },
  })
  new vm.Script(source, { filename: 'client.js' }).runInContext(context)
  assert.equal(definition.id, '@local/enter-newline')
  environment.definition = definition

  const scope = {
    shortcuts,
    effect(factory) {
      cleanups.push(factory())
    },
  }
  const ctx = {
    effect(factory) {
      cleanups.push(factory())
    },
    inject(names, callback) {
      assert.deepEqual([...names], ['shortcuts'])
      if (includeShortcuts) callback(scope)
    },
  }
  environment.definition.factory().apply(ctx)
  environment.dispose = () => {
    for (const cleanup of cleanups.reverse()) cleanup?.()
  }
  environment.emit = event => {
    for (const listener of [...listeners]) listener(event)
  }
  environment.emitComposition = (type, target) => {
    const event = { type: `composition${type}`, target, composedPath: () => [target] }
    for (const listener of [...composition[type]]) listener(event)
  }
  environment.compositionListenerCount = () => composition.start.size + composition.end.size
  return environment
}

function keydown(overrides = {}) {
  const event = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    location: 0,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    ...overrides,
  })
  const target = overrides.target ?? new FakeElement({ role: 'editor' })
  event.target = target
  event.path = overrides.path ?? [target]
  event.composedPath = () => event.path
  target.ownerEditor ??= target
  target.environment ??= overrides.environment
  return { event, target }
}

function setupComposer({ editor = true, activeTriggerMenu = false } = {}) {
  const environment = createEnvironment()
  const editorElement = new FakeElement({ editor, role: 'editor' })
  const card = new FakeElement({ role: 'card' })
  card.activeTriggerMenu = activeTriggerMenu
  editorElement.card = card
  editorElement.environment = environment
  editorElement.ownerEditor = editorElement
  return { environment, editor: editorElement, card }
}

test('plain Enter is prevented and replayed once as Shift+Enter', () => {
  const { environment, editor } = setupComposer()
  const { event } = keydown({ target: editor, repeat: true })
  environment.emit(event)

  assert.equal(event.defaultPrevented, true)
  assert.equal(event.preventDefaultCalls, 1)
  assert.equal(event.immediatePropagationStopped, true)
  assert.equal(editor.dispatched.length, 1)
  const replay = editor.dispatched[0]
  assert.equal(replay.type, 'keydown')
  assert.equal(replay.key, 'Enter')
  assert.equal(replay.code, 'Enter')
  assert.equal(replay.shiftKey, true)
  assert.equal(replay.ctrlKey, false)
  assert.equal(replay.metaKey, false)
  assert.equal(replay.altKey, false)
  assert.equal(replay.repeat, true)
  assert.equal(replay.isComposing, false)
  assert.equal(replay.bubbles, true)
  assert.equal(replay.cancelable, true)
  assert.equal(replay.composed, true)
  assert.equal(replay.keyCode, 13)
  assert.equal(replay.which, 13)
  assert.equal(replay.defaultPrevented, false)
})

test('a text leaf inside the editor still replays on that leaf', () => {
  const { environment, editor } = setupComposer()
  const leaf = new FakeElement({ role: 'editor-child' })
  leaf.ownerEditor = editor
  leaf.environment = environment
  const { event } = keydown({ target: leaf })
  environment.emit(event)
  assert.equal(leaf.dispatched.length, 1)
  assert.equal(editor.dispatched.length, 0)
})

for (const [name, modifier] of Object.entries({
  Ctrl: { ctrlKey: true },
  Meta: { metaKey: true },
  Alt: { altKey: true },
  Shift: { shiftKey: true },
  AltGraph: { modifiers: new Set(['AltGraph']) },
})) {
  test(`${name}+Enter is left to DSH`, () => {
    const { environment, editor } = setupComposer()
    const { event } = keydown({ target: editor, ...modifier })
    environment.emit(event)
    assert.equal(event.defaultPrevented, false)
    assert.equal(event.immediatePropagationStopped, false)
    assert.equal(editor.dispatched.length, 0)
  })
}

test('IME composition is left to the input method', () => {
  for (const override of [{ isComposing: true }, { keyCode: 229 }]) {
    const { environment, editor } = setupComposer()
    const { event } = keydown({ target: editor, ...override })
    environment.emit(event)
    assert.equal(event.defaultPrevented, false)
    assert.equal(editor.dispatched.length, 0)
  }
})

test('the composer composition marker prevents interception', () => {
  const { environment, editor } = setupComposer()
  editor.setAttribute('data-composer-composing')
  const { event } = keydown({ target: editor })
  environment.emit(event)
  assert.equal(event.defaultPrevented, false)
  assert.equal(editor.dispatched.length, 0)
})

test('compositionend keeps a short guard for the input method closing Enter', async () => {
  const { environment, editor } = setupComposer()
  environment.emitComposition('start', editor)
  const during = keydown({ target: editor }).event
  environment.emit(during)
  assert.equal(during.defaultPrevented, false, 'Enter during composition stays with the IME')

  environment.emitComposition('end', editor)
  const closing = keydown({ target: editor, isComposing: false, keyCode: 13 }).event
  environment.emit(closing)
  assert.equal(closing.defaultPrevented, false, 'a late closing keydown stays with the IME')
  assert.equal(editor.dispatched.length, 0)

  await new Promise(resolve => setTimeout(resolve, 20))
  const after = keydown({ target: editor }).event
  environment.emit(after)
  assert.equal(after.defaultPrevented, true, 'ordinary Enter is intercepted after the guard')
  assert.equal(editor.dispatched.length, 1)
})

test('non-editable, disabled, and non-composer controls are untouched', () => {
  const readonly = setupComposer({ editor: false })
  const readonlyKey = keydown({ target: readonly.editor }).event
  readonly.environment.emit(readonlyKey)
  assert.equal(readonlyKey.defaultPrevented, false)
  assert.equal(readonly.editor.dispatched.length, 0)

  const disabled = setupComposer()
  disabled.editor.setAttribute('aria-disabled', 'true')
  const disabledKey = keydown({ target: disabled.editor }).event
  disabled.environment.emit(disabledKey)
  assert.equal(disabledKey.defaultPrevented, false)
  assert.equal(disabled.editor.dispatched.length, 0)

  const environment = createEnvironment()
  const search = new FakeElement({ role: 'search' })
  const searchKey = keydown({ target: search }).event
  environment.emit(searchKey)
  assert.equal(searchKey.defaultPrevented, false)
  assert.equal(search.dispatched.length, 0)
})

test('a non-Enter key or an already handled event passes through', () => {
  const { environment, editor } = setupComposer()
  const letter = keydown({ target: editor, key: 'a', code: 'KeyA' }).event
  environment.emit(letter)
  assert.equal(letter.defaultPrevented, false)
  assert.equal(editor.dispatched.length, 0)

  const handled = keydown({ target: editor }).event
  handled.defaultPrevented = true
  environment.emit(handled)
  assert.equal(handled.preventDefaultCalls, 0)
  assert.equal(editor.dispatched.length, 0)
})

test('Enter selects a highlighted trigger-menu candidate instead of breaking the line', () => {
  const { environment, editor } = setupComposer({ activeTriggerMenu: true })
  const { event } = keydown({ target: editor })
  environment.emit(event)
  assert.equal(event.defaultPrevented, false)
  assert.equal(editor.dispatched.length, 0)
})

test('Enter with an open menu but no highlighted candidate becomes a newline', () => {
  const { environment, editor } = setupComposer()
  const { event } = keydown({ target: editor })
  environment.emit(event)
  assert.equal(editor.dispatched.length, 1)
  assert.equal(editor.dispatched[0].shiftKey, true)
})

test('disposal removes keyboard and composition listeners', () => {
  const { environment, editor } = setupComposer()
  assert.equal(environment.listeners.size, 1)
  assert.equal(environment.compositionListenerCount(), 2)
  environment.dispose()
  assert.equal(environment.compositionListenerCount(), 0)
  const { event } = keydown({ target: editor })
  environment.emit(event)
  assert.equal(event.defaultPrevented, false)
  assert.equal(editor.dispatched.length, 0)
})

function fakeShortcuts({ seeded = true } = {}) {
  const listeners = new Set()
  const send = { id: 'fixed.send', keys: ['Enter'], bindings: [{ code: 'Enter', modifiers: [] }] }
  const newline = { id: 'fixed.newline', keys: ['Shift', '+', 'Enter'], bindings: [{ code: 'Enter', modifiers: ['shift'] }] }
  let snapshot = []
  const catalog = {
    getSnapshot() {
      return snapshot.map(row => ({ ...row, keys: [...row.keys] }))
    },
    set(value) {
      snapshot = value
      for (const listener of [...listeners]) listener()
    },
  }
  const registry = {
    fixedCommands: new Map(),
    fixedCatalog: catalog,
    refreshes: 0,
    refreshFixedLabels() {
      this.refreshes += 1
      catalog.set([...this.fixedCommands.values()].map(row => ({ ...row, keys: [...row.keys] })))
    },
  }
  function register(command) {
    if (registry.fixedCommands.has(command.id)) throw new Error(`Duplicate shortcut command: ${command.id}`)
    registry.fixedCommands.set(command.id, command)
    registry.refreshFixedLabels()
    return () => {
      if (registry.fixedCommands.get(command.id) !== command) return
      registry.fixedCommands.delete(command.id)
      registry.refreshFixedLabels()
    }
  }
  const shortcuts = {
    registry,
    fixedCatalog: {
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
  const originalRefresh = registry.refreshFixedLabels
  const disposeSend = seeded ? register(send) : undefined
  const disposeNewline = seeded ? register(newline) : undefined
  return {
    shortcuts, registry, send, newline, catalog, register, originalRefresh,
    disposeSend, disposeNewline,
  }
}

test('shortcut reference adapts keys without replacing the rows owned by the shortcut registry', () => {
  const { shortcuts, registry, send, newline, catalog, originalRefresh } = fakeShortcuts()
  const environment = createEnvironment({ shortcuts })

  assert.equal(registry.fixedCommands.get('fixed.send'), send, 'owner keeps its original command identity')
  assert.equal(registry.fixedCommands.get('fixed.newline'), newline, 'owner keeps its original command identity')
  assert.deepEqual(Array.from(send.keys), ['Enter'], 'the owner object is not mutated')
  assert.deepEqual(Array.from(newline.keys), ['Shift', '+', 'Enter'], 'the owner object is not mutated')
  let rows = catalog.getSnapshot()
  let shownSend = rows.find(row => row.id === 'fixed.send')
  let shownNewline = rows.find(row => row.id === 'fixed.newline')
  assert.deepEqual(shownSend.keys, [])
  assert.deepEqual(shownSend.bindings, send.bindings)
  assert.deepEqual(shownNewline.keys, ['Enter'])
  assert.deepEqual(shownNewline.bindings, newline.bindings)
  assert.ok(registry.refreshes >= 1)
  assert.deepEqual(environment.warnings, [])

  environment.dispose()
  assert.equal(registry.refreshFixedLabels, originalRefresh, 'the registry method is restored')
  assert.equal(registry.fixedCommands.get('fixed.send'), send)
  assert.equal(registry.fixedCommands.get('fixed.newline'), newline)
  rows = catalog.getSnapshot()
  assert.deepEqual(rows.find(row => row.id === 'fixed.send').keys, ['Enter'])
  assert.deepEqual(rows.find(row => row.id === 'fixed.newline').keys, ['Shift', '+', 'Enter'])
})

test('shortcut rows registered after the plugin loads are presented correctly', async () => {
  const { shortcuts, registry, send, newline, catalog, register, originalRefresh } = fakeShortcuts({ seeded: false })
  const environment = createEnvironment({ shortcuts })
  assert.equal(registry.fixedCommands.size, 0)

  register(send)
  register(newline)
  await new Promise(resolve => queueMicrotask(resolve))
  const rows = catalog.getSnapshot()
  assert.deepEqual(rows.find(row => row.id === 'fixed.send').keys, [])
  assert.deepEqual(rows.find(row => row.id === 'fixed.newline').keys, ['Enter'])
  assert.equal(registry.fixedCommands.get('fixed.send'), send)
  assert.equal(registry.fixedCommands.get('fixed.newline'), newline)
  environment.dispose()
  assert.equal(registry.refreshFixedLabels, originalRefresh)
})

test('the upstream owner can unload and re-register its fixed rows while presentation is adapted', () => {
  const { shortcuts, registry, send, newline, catalog, register, disposeSend, disposeNewline, originalRefresh } = fakeShortcuts()
  const environment = createEnvironment({ shortcuts })

  disposeSend()
  assert.equal(registry.fixedCommands.has('fixed.send'), false, 'owner disposal still removes its row')
  assert.equal(catalog.getSnapshot().some(row => row.id === 'fixed.send'), false)
  disposeNewline()
  assert.equal(registry.fixedCommands.has('fixed.newline'), false, 'owner disposal still removes its row')
  assert.equal(catalog.getSnapshot().some(row => row.id === 'fixed.newline'), false)

  const sendAgain = { ...send }
  const newlineAgain = { ...newline }
  const disposeSendAgain = register(sendAgain)
  const disposeNewlineAgain = register(newlineAgain)
  const rows = catalog.getSnapshot()
  assert.equal(registry.fixedCommands.get('fixed.send'), sendAgain)
  assert.equal(registry.fixedCommands.get('fixed.newline'), newlineAgain)
  assert.deepEqual(rows.find(row => row.id === 'fixed.send').keys, [])
  assert.deepEqual(rows.find(row => row.id === 'fixed.newline').keys, ['Enter'])
  assert.deepEqual(Array.from(sendAgain.keys), ['Enter'])
  assert.deepEqual(Array.from(newlineAgain.keys), ['Shift', '+', 'Enter'])

  disposeSendAgain()
  disposeNewlineAgain()
  environment.dispose()
  assert.equal(registry.refreshFixedLabels, originalRefresh)
})

test('overlapping hot-reload instances do not leave patched rows behind', async () => {
  const { shortcuts, registry, send, newline, catalog, originalRefresh } = fakeShortcuts()
  const first = createEnvironment({ shortcuts })
  const second = createEnvironment({ shortcuts })
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.send').keys, [])
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.newline').keys, ['Enter'])

  first.dispose()
  await new Promise(resolve => queueMicrotask(resolve))
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.send').keys, [])
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.newline').keys, ['Enter'])
  assert.notEqual(registry.refreshFixedLabels, originalRefresh, 'the surviving instance adopts the wrapper')

  second.dispose()
  assert.equal(registry.refreshFixedLabels, originalRefresh)
  assert.equal(registry.fixedCommands.get('fixed.send'), send)
  assert.equal(registry.fixedCommands.get('fixed.newline'), newline)
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.send').keys, ['Enter'])
  assert.deepEqual(catalog.getSnapshot().find(row => row.id === 'fixed.newline').keys, ['Shift', '+', 'Enter'])
})

test('missing shortcut internals are tolerated and warning failures do not disable core behavior', () => {
  const environment = createEnvironment({ shortcuts: {} })
  const editor = new FakeElement({ editor: true, role: 'editor' })
  editor.ownerEditor = editor
  editor.environment = environment
  const { event } = keydown({ target: editor })
  environment.emit(event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(editor.dispatched.length, 1)
  environment.dispose()

  const broken = {
    get registry() {
      throw new Error('incompatible private registry')
    },
  }
  const another = createEnvironment({ shortcuts: broken })
  assert.equal(another.warnings.length, 1)
  assert.equal(another.listeners.size, 1)
  another.dispose()
})
