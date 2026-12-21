import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { leanLanguageSupport } from '../leanLang'
import { leanUnicodeInput, QUICK_SYMBOLS } from '../unicode'

interface LeanEditorProps {
  value: string
  readOnly?: boolean
  onChange?: (val: string) => void
  onCursorChange?: (line: number, col: number) => void
  onSubmitShortcut?: () => void
  showSymbolBar?: boolean
}

export function LeanEditor({
  value,
  readOnly = false,
  onChange,
  onCursorChange,
  onSubmitShortcut,
  showSymbolBar = true,
}: LeanEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onCursorRef = useRef(onCursorChange)
  const onSubmitRef = useRef(onSubmitShortcut)
  onChangeRef.current = onChange
  onCursorRef.current = onCursorChange
  onSubmitRef.current = onSubmitShortcut

  useEffect(() => {
    if (!hostRef.current) return
    const extensions = [
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      leanLanguageSupport(),
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            onSubmitRef.current?.()
            return true
          },
        },
      ]),
      ...(!readOnly ? [leanUnicodeInput(), keymap.of([indentWithTab])] : []),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onChangeRef.current?.(update.state.doc.toString())
        }
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head
          const line = update.state.doc.lineAt(head)
          onCursorRef.current?.(line.number - 1, head - line.from)
        }
      }),
    ]

    const state = EditorState.create({
      doc: value,
      extensions,
    })
    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // Re-create only if readOnly mode flips
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      })
    }
  }, [value])

  const insertSymbol = (glyph: string) => {
    const view = viewRef.current
    if (!view || readOnly) return
    const sel = view.state.selection.main
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: glyph },
      selection: { anchor: sel.from + glyph.length },
    })
    view.focus()
  }

  return (
    <div className="editor-wrap">
      {showSymbolBar && !readOnly && (
        <div className="symbol-bar" role="toolbar" aria-label="Lean Unicode symbols">
          {QUICK_SYMBOLS.map((s) => (
            <button
              key={s.glyph}
              type="button"
              className="symbol-btn"
              title={`Insert ${s.glyph} (${s.hint} + Tab)`}
              onClick={() => insertSymbol(s.glyph)}
            >
              {s.glyph}
            </button>
          ))}
        </div>
      )}
      <div ref={hostRef} className="cm-host" />
    </div>
  )
}
