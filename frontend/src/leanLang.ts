import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { EditorView } from '@codemirror/view'
import type { Extension } from '@codemirror/state'

const KEYWORDS = new Set([
  'def',
  'theorem',
  'lemma',
  'example',
  'inductive',
  'structure',
  'class',
  'instance',
  'where',
  'extends',
  'namespace',
  'end',
  'section',
  'open',
  'import',
  'variable',
  'universe',
  'match',
  'with',
  'nomatch',
  'fun',
  'let',
  'in',
  'if',
  'then',
  'else',
  'by',
  'calc',
  'have',
  'show',
  'from',
  'macro',
  'syntax',
  'elab',
  'termination_by',
  'decreasing_by',
  'mutual',
  'private',
  'protected',
  'noncomputable',
  'partial',
  'deriving',
])

const TACTICS = new Set([
  'intro',
  'intros',
  'exact',
  'apply',
  'refine',
  'cases',
  'induction',
  'generalizing',
  'revert',
  'generalize',
  'constructor',
  'exists',
  'rw',
  'simp',
  'simp_all',
  'rfl',
  'decide',
  'omega',
  'assumption',
  'trivial',
  'contradiction',
  'by_cases',
  'funext',
  'propext',
  'change',
  'split',
  'first',
  'repeat',
  'next',
  'rename_i',
])

const BUILTINS = new Set([
  'Prop',
  'Type',
  'Sort',
  'Nat',
  'Int',
  'Bool',
  'String',
  'List',
  'Option',
  'Unit',
  'Fin',
  'True',
  'False',
  'And',
  'Or',
  'Not',
  'Iff',
  'Eq',
  'Exists',
  'Sigma',
  'Subtype',
  'Decidable',
  'Quot',
  'Coe',
  'sorry',
])

interface LeanState {
  blockCommentDepth: number
}

const leanStreamParser = StreamLanguage.define<LeanState>({
  startState: () => ({ blockCommentDepth: 0 }),
  token(stream, state) {
    if (state.blockCommentDepth > 0) {
      while (!stream.eol()) {
        if (stream.match('/-')) {
          state.blockCommentDepth++
        } else if (stream.match('-/')) {
          state.blockCommentDepth--
          if (state.blockCommentDepth === 0) break
        } else {
          stream.next()
        }
      }
      return 'comment'
    }

    if (stream.eatSpace()) return null

    if (stream.match('--')) {
      stream.skipToEnd()
      return 'comment'
    }

    if (stream.match('/-')) {
      state.blockCommentDepth = 1
      return 'comment'
    }

    if (stream.peek() === '"') {
      stream.next()
      while (!stream.eol()) {
        const ch = stream.next()
        if (ch === '\\') {
          stream.next()
        } else if (ch === '"') {
          break
        }
      }
      return 'string'
    }

    if (stream.match(/^#[A-Za-z_][A-Za-z0-9_]*/)) {
      return 'meta'
    }

    if (stream.match(/^[0-9]+/)) {
      return 'number'
    }

    if (stream.match(/^[A-Za-z_][A-Za-z0-9_']*/)) {
      const word = stream.current()
      if (word === 'sorry') return 'invalid'
      if (KEYWORDS.has(word)) return 'keyword'
      if (TACTICS.has(word)) return 'operatorKeyword'
      if (BUILTINS.has(word)) return 'typeName'
      return 'variableName'
    }

    if (stream.match(/^(→|←|↔|∀|∃|λ|∧|∨|¬|⟨|⟩|▸|Σ|Π|×|≠|≤|≥|:=|=>|\|\||&&|::|\+\+)/)) {
      return 'operator'
    }

    stream.next()
    return null
  },
})

const swissHighlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--syn-kw)', fontWeight: '600' },
  { tag: t.operatorKeyword, color: 'var(--syn-tac)', fontWeight: '600' },
  { tag: t.typeName, color: 'var(--syn-type)' },
  { tag: t.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: t.string, color: 'var(--st-ok)' },
  { tag: t.number, color: 'var(--syn-num)' },
  { tag: t.operator, color: 'var(--syn-op)' },
  { tag: t.meta, color: 'var(--st-info)', fontWeight: '600' },
  { tag: t.invalid, color: 'var(--st-bad)', fontWeight: '700', textDecoration: 'underline' },
])

export const swissEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--panel)',
    color: 'var(--ink)',
    fontFamily: 'var(--mono)',
    fontSize: '14px',
    lineHeight: '1.6',
    border: '1px solid var(--rule)',
  },
  '.cm-content': {
    padding: '12px 0',
    caretColor: 'var(--ink)',
    minHeight: '220px',
  },
  '.cm-line': {
    padding: '0 14px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--ground)',
    color: 'var(--muted)',
    borderRight: '1px solid var(--rule)',
    minWidth: '40px',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--editor-active-line)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--editor-active-line)',
    color: 'var(--ink)',
    fontWeight: '600',
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--ink)',
    borderLeftWidth: '2px',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--editor-selection) !important',
  },
  '&.cm-focused': {
    outline: '3px solid var(--st-info)',
    outlineOffset: '-1px',
  },
})

export function leanLanguageSupport(): Extension {
  return [leanStreamParser, syntaxHighlighting(swissHighlight), swissEditorTheme]
}
