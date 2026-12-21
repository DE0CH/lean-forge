import { useCallback, useEffect, useRef, useState } from 'react'
import { checkPlayground } from '../api'
import type { CheckApiResponse } from '../types'
import { LeanEditor } from './LeanEditor'
import { IconPlay } from './Icons'

const DEFAULT_PLAYGROUND = `-- Experiment freely with Lean 4 core + #drill_xray
def swap {α β : Type} (p : α × β) : β × α := (p.2, p.1)

theorem swap_invol {α β : Type} (p : α × β) : swap (swap p) = p := rfl

#check @swap
#reduce swap (1, "lean")
#drill_xray swap_invol
`

interface PlaygroundProps {
  initialCode?: string
}

export function Playground({ initialCode }: PlaygroundProps) {
  const [code, setCode] = useState(initialCode || DEFAULT_PLAYGROUND)
  const [cursor, setCursor] = useState({ line: 0, col: 0 })
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<CheckApiResponse | null>(null)
  const [explicitXray, setExplicitXray] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (initialCode) setCode(initialCode)
  }, [initialCode])

  const runCheck = useCallback(async (src: string, line: number, col: number) => {
    setChecking(true)
    try {
      const res = await checkPlayground({ code: src, cursor_line: line, cursor_col: col })
      setResult(res)
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      void runCheck(code, cursor.line, cursor.col)
    }, 450)
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [code, cursor.line, cursor.col, runCheck])

  return (
    <div className="playground-grid">
      <section className="sheet pane-editor">
        <div className="pane-header">
          <h2 className="pane-title">Lean 4 playground</h2>
          <span className="meta-label">
            Supports #check, #reduce, #print axioms, and #drill_xray
          </span>
        </div>
        <div className="editor-body">
          <LeanEditor
            value={code}
            onChange={setCode}
            onCursorChange={(line, col) => setCursor({ line, col })}
            onSubmitShortcut={() => void runCheck(code, cursor.line, cursor.col)}
          />
          <div className="action-bar">
            <button
              type="button"
              className="btn btn-primary"
              disabled={checking}
              onClick={() => void runCheck(code, cursor.line, cursor.col)}
            >
              <IconPlay size={15} />
              <span>{checking ? 'Checking' : 'Evaluate'}</span>
            </button>
          </div>
        </div>
      </section>

      <section className="sheet pane-inspector">
        <div className="pane-header">
          <h2 className="pane-title">Infoview and output</h2>
          {result && <span className="meta-label">{result.elapsed_ms} ms</span>}
        </div>

        <div className="inspector-section">
          <h3 className="subhead">Goal state</h3>
          {result?.goal ? (
            <pre className="goal-pre">{result.goal}</pre>
          ) : result?.term_goal ? (
            <pre className="goal-pre">{result.term_goal}</pre>
          ) : (
            <p className="muted-note">No active tactic goal at cursor.</p>
          )}
        </div>

        {result && result.diagnostics.length > 0 && (
          <div className="inspector-section">
            <h3 className="subhead">Messages</h3>
            <ul className="diag-list">
              {result.diagnostics.map((d, i) => (
                <li
                  key={i}
                  className={`diag-item ${
                    d.severity === 1 ? 'diag-err' : d.severity === 2 ? 'diag-warn' : 'diag-info'
                  }`}
                >
                  <div className="diag-loc">Line {d.line + 1}</div>
                  <pre className="diag-msg">{d.message}</pre>
                </li>
              ))}
            </ul>
          </div>
        )}

        {result?.xray && (
          <div className="inspector-section xray-section">
            <div className="pane-subheader">
              <h3 className="subhead">Term X-Ray ({result.xray.name})</h3>
              <div className="segmented-inline">
                <button
                  type="button"
                  className={`seg-btn seg-xs ${!explicitXray ? 'seg-active' : ''}`}
                  onClick={() => setExplicitXray(false)}
                >
                  Clean
                </button>
                <button
                  type="button"
                  className={`seg-btn seg-xs ${explicitXray ? 'seg-active' : ''}`}
                  onClick={() => setExplicitXray(true)}
                >
                  Explicit
                </button>
              </div>
            </div>
            <pre className="xray-pre">
              {explicitXray ? result.xray.explicit_value : result.xray.value}
            </pre>
          </div>
        )}
      </section>
    </div>
  )
}
