window.__ModuleLoader__.load({
  id: '@local/enter-newline',
  factory() {
    const EDITOR_SELECTOR = '[data-composer-input]'
    const ACTIVE_TRIGGER_MENU_SELECTOR = '[data-trigger-menu] [role="listbox"][aria-activedescendant]'
    const ADAPTED_MARKER = Symbol.for('@local/enter-newline/adapted-fixed-row')
    const syntheticKeydowns = new WeakSet()
    const composingEditors = new WeakSet()
    const compositionGraceUntil = new WeakMap()
    const COMPOSITION_GRACE_MS = 10

    function composerFromEvent(event) {
      const target = event.composedPath?.().find(node => node instanceof Element) ?? event.target
      return target instanceof Element ? target.closest(EDITOR_SELECTOR) : null
    }

    /**
     * Return the DSH composer that owns a keyboard event, or null when the
     * event belongs to another control or to the inert workspace trigger.
     */
    function editableComposer(event) {
      if (event.defaultPrevented || event.key !== 'Enter') return null
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null
      if (event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return null
      const target = event.composedPath?.().find(node => node instanceof Element) ?? event.target
      if (!(target instanceof Element)) return null
      const editor = target.closest(EDITOR_SELECTOR)
      if (!(editor instanceof HTMLElement) || !editor.isContentEditable) return null
      if (editor.hasAttribute('aria-disabled') || editor.hasAttribute('data-composer-composing')) return null
      if (composingEditors.has(editor) || Date.now() < (compositionGraceUntil.get(editor) ?? 0)) return null
      return { editor, target }
    }

    /**
     * Keep Enter as the menu's selection gesture while a trigger candidate is
     * highlighted. With no candidate highlighted, DSH itself would have fallen
     * through to its old send gesture, so the plugin's newline behavior applies.
     */
    function hasActiveTriggerMenu(editor) {
      const card = editor.closest('[data-composer-card]')
      return card !== null && card.querySelector(ACTIVE_TRIGGER_MENU_SELECTOR) !== null
    }

    function insertNewline(event, editor, target) {
      event.preventDefault()
      event.stopImmediatePropagation()
      // Replaying the gesture as Shift+Enter uses the composer's own line-break
      // path. Tags, mentions, quotes, undo and draft persistence stay owned by
      // the editor; this plugin never writes draft state itself.
      const newline = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        location: event.location,
        repeat: event.repeat,
        isComposing: false,
        bubbles: true,
        cancelable: true,
        composed: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        keyCode: 13,
        which: 13,
        view: window,
      })
      syntheticKeydowns.add(newline)
      target.dispatchEvent(newline)
    }

    function onKeydown(event) {
      if (syntheticKeydowns.has(event)) return
      const composer = editableComposer(event)
      if (composer === null || hasActiveTriggerMenu(composer.editor)) return
      insertNewline(event, composer.editor, composer.target)
    }

    function onCompositionStart(event) {
      const editor = composerFromEvent(event)
      if (editor === null) return
      composingEditors.add(editor)
      compositionGraceUntil.delete(editor)
    }

    function onCompositionEnd(event) {
      const editor = composerFromEvent(event)
      if (editor === null) return
      composingEditors.delete(editor)
      // DSH's keymap keeps a short guard after compositionend for Safari's
      // late closing Enter. The root's composition marker clears immediately,
      // so the plugin mirrors that guard rather than trusting only the marker.
      compositionGraceUntil.set(editor, Date.now() + COMPOSITION_GRACE_MS)
    }

    /**
     * DSH 0.4 exposes no public way to relabel a built-in fixed shortcut.
     * Presentation is therefore adapted in the live registry when its shape is
     * available, while the original command entries stay reserved. Core input
     * behavior above does not depend on this adapter, and disposal restores it.
     */
    function adaptShortcutReference(shortcuts) {
      const registry = shortcuts?.registry
      if (typeof registry?.fixedCommands?.get !== 'function') return undefined
      if (typeof registry.refreshFixedLabels !== 'function') return undefined
      const catalog = registry.fixedCatalog
      if (typeof catalog?.getSnapshot !== 'function' || typeof catalog.set !== 'function') return undefined
      if (typeof shortcuts.fixedCatalog?.subscribe !== 'function') return undefined

      let disposed = false
      let scheduled = false
      let owned = false
      let originalRefresh
      let wrappedRefresh
      const labels = [
        ['fixed.send', []],
        ['fixed.newline', ['Enter']],
      ]

      const adaptCatalog = () => {
        if (disposed) return
        const rows = catalog.getSnapshot()
        let changed = false
        const next = rows.map((row) => {
          const label = labels.find(([id]) => id === row.id)
          if (label === undefined) return row
          const keys = label[1]
          if (row.keys.length === keys.length && row.keys.every((key, index) => key === keys[index])) return row
          changed = true
          return { ...row, keys }
        })
        if (changed) catalog.set(next)
      }
      const ensureWrapped = () => {
        if (disposed || owned) return
        // Another plugin instance can still own the wrapper during hot reload.
        // Its disposal restores the raw renderer, which notifies this
        // subscriber and lets the surviving instance adopt the presentation.
        if (registry.refreshFixedLabels[ADAPTED_MARKER] === true) return
        originalRefresh = registry.refreshFixedLabels
        wrappedRefresh = function refreshFixedLabelsForEnterNewline(...args) {
          const result = originalRefresh.apply(this, args)
          adaptCatalog()
          return result
        }
        Object.defineProperty(wrappedRefresh, ADAPTED_MARKER, { value: true })
        registry.refreshFixedLabels = wrappedRefresh
        owned = true
        // Render the current rows through the new wrapper. Owners keep their
        // original command objects in fixedCommands, so their own disposers
        // and re-registrations continue to compare identities successfully.
        registry.refreshFixedLabels()
      }
      const schedule = () => {
        if (disposed || scheduled) return
        scheduled = true
        queueMicrotask(() => {
          scheduled = false
          ensureWrapped()
        })
      }

      ensureWrapped()
      const unsubscribe = shortcuts.fixedCatalog.subscribe(schedule)
      return () => {
        disposed = true
        unsubscribe()
        if (owned && registry.refreshFixedLabels === wrappedRefresh) {
          // Restore the exact method the registry owned before the adapter,
          // then publish unmodified presentation for any surviving instance.
          registry.refreshFixedLabels = originalRefresh
          registry.refreshFixedLabels()
        }
      }
    }

    return {
      apply(ctx) {
        ctx.effect(() => {
          window.addEventListener('keydown', onKeydown, true)
          window.addEventListener('compositionstart', onCompositionStart, true)
          window.addEventListener('compositionend', onCompositionEnd, true)
          return () => {
            window.removeEventListener('keydown', onKeydown, true)
            window.removeEventListener('compositionstart', onCompositionStart, true)
            window.removeEventListener('compositionend', onCompositionEnd, true)
          }
        }, 'enter-newline: composer keyboard and composition guard')

        ctx.inject(['shortcuts'], (scope) => {
          let dispose
          try {
            dispose = adaptShortcutReference(scope.shortcuts)
          } catch (error) {
            console.warn('[enter-newline] shortcut reference was not adapted:', error)
            return
          }
          if (dispose !== undefined) {
            scope.effect(() => dispose, 'enter-newline: shortcut reference')
          }
        })
      },
    }
  },
})
