import { EditorView, keymap } from '@codemirror/view'
import type { Extension } from '@codemirror/state'

/** VS Code Lean 4 compatible backslash abbreviations -> Unicode glyphs */
export const LEAN_ABBREVS: Record<string, string> = {
  to: '→',
  r: '→',
  imp: '→',
  l: '←',
  gets: '←',
  iff: '↔',
  lr: '↔',
  forall: '∀',
  all: '∀',
  exists: '∃',
  ex: '∃',
  lam: 'λ',
  fun: 'λ',
  and: '∧',
  or: '∨',
  not: '¬',
  neg: '¬',
  n: '¬',
  '<': '⟨',
  langle: '⟨',
  '>': '⟩',
  rangle: '⟩',
  a: 'α',
  alpha: 'α',
  b: 'β',
  beta: 'β',
  g: 'γ',
  gamma: 'γ',
  d: 'δ',
  delta: 'δ',
  s: 'σ',
  sigma: 'σ',
  t: 'τ',
  tau: 'τ',
  G: 'Γ',
  Gamma: 'Γ',
  Sigma: 'Σ',
  S: 'Σ',
  Pi: 'Π',
  P: 'Π',
  times: '×',
  x: '×',
  cdot: '·',
  '.': '·',
  ne: '≠',
  le: '≤',
  ge: '≥',
  in: '∈',
  notin: '∉',
  tri: '▸',
  tR: '▸',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  Nat: 'ℕ',
  Int: 'ℤ',
  top: '⊤',
  bot: '⊥',
  vdash: '⊢',
}

export const QUICK_SYMBOLS: { glyph: string; hint: string }[] = [
  { glyph: '→', hint: '\\to' },
  { glyph: '←', hint: '\\l' },
  { glyph: '↔', hint: '\\iff' },
  { glyph: '∀', hint: '\\forall' },
  { glyph: '∃', hint: '\\exists' },
  { glyph: '∧', hint: '\\and' },
  { glyph: '∨', hint: '\\or' },
  { glyph: '¬', hint: '\\not' },
  { glyph: '⟨', hint: '\\<' },
  { glyph: '⟩', hint: '\\>' },
  { glyph: '▸', hint: '\\tri' },
  { glyph: '·', hint: '\\.' },
  { glyph: 'α', hint: '\\a' },
  { glyph: 'β', hint: '\\b' },
  { glyph: 'γ', hint: '\\g' },
  { glyph: 'Σ', hint: '\\Sigma' },
  { glyph: '×', hint: '\\times' },
  { glyph: '≠', hint: '\\ne' },
]

function tryExpandAtCursor(view: EditorView, trailingChar: string): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const pos = sel.head
  const line = view.state.doc.lineAt(pos)
  const before = line.text.slice(0, pos - line.from)
  const match = before.match(/\\([A-Za-z0-9<>.]+)$/)
  if (!match) return false
  const key = match[1]
  const glyph = LEAN_ABBREVS[key]
  if (!glyph) return false
  const replaceFrom = pos - match[0].length
  view.dispatch({
    changes: { from: replaceFrom, to: pos, insert: glyph + trailingChar },
    selection: { anchor: replaceFrom + glyph.length + trailingChar.length },
  })
  return true
}

/** CodeMirror 6 extension that expands Lean `\abbrev` on Tab, Space, or punctuation. */
export function leanUnicodeInput(): Extension {
  const triggerHandler = EditorView.inputHandler.of((view, _from, _to, text) => {
    if (text === ' ' || text === ')' || text === ']' || text === ',' || text === ':' || text === ';') {
      if (tryExpandAtCursor(view, text)) {
        return true
      }
    }
    return false
  })

  const tabExpand = keymap.of([
    {
      key: 'Tab',
      run: (view) => tryExpandAtCursor(view, ''),
    },
  ])

  return [tabExpand, triggerHandler]
}
