import { useCallback, useEffect, useRef, useState } from 'react'
import { checkCode, fetchDrill, submitPredict, submitReview } from '../api'
import type {
  CheckApiResponse,
  DrillDetailResponse,
  DrillMode,
  PredictResponse,
  Rating,
} from '../types'
import { LeanEditor } from './LeanEditor'
import { FormattedText } from './FormattedText'
import { IconBack, IconCheck, IconCross, IconEyeOff, IconHelp, IconPlay, IconRefresh } from './Icons'

const MODE_LABELS: Record<DrillMode, string> = {
  term_forge: 'Term Forge',
  bridge: 'Tactic Bridge',
  build_core: 'Build Core',
  diagnose: 'Break and Diagnose',
  predict: 'Type and Reduction Predict',
}

interface WorkspaceProps {
  drillId: string
  variantIndex: number
  sessionPosition?: { index: number; total: number; reason: string }
  onBack: () => void
  onCompleted: (nextDrill?: boolean) => void
  onOpenPlayground: (code: string) => void
  onOpenLesson: (nodeId: string) => void
}

export function Workspace({
  drillId,
  variantIndex,
  sessionPosition,
  onBack,
  onCompleted,
  onOpenPlayground,
  onOpenLesson,
}: WorkspaceProps) {
  const [detail, setDetail] = useState<DrillDetailResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeVariant, setActiveVariant] = useState<number>(variantIndex)
  const [code, setCode] = useState<string>('')
  const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 0, col: 0 })
  const [primerOpen, setPrimerOpen] = useState<boolean>(true)
  const [revealedHints, setRevealedHints] = useState<number>(0)
  const [showSolution, setShowSolution] = useState<boolean>(false)
  const [explicitXray, setExplicitXray] = useState<boolean>(false)

  const [checking, setChecking] = useState<boolean>(false)
  const [engineOffline, setEngineOffline] = useState<boolean>(false)
  const [checkResult, setCheckResult] = useState<CheckApiResponse | null>(null)

  const [selectedChoice, setSelectedChoice] = useState<number | null>(null)
  const [predictResult, setPredictResult] = useState<PredictResponse | null>(null)

  const [reviewSaved, setReviewSaved] = useState<string | null>(null)
  const [submittingReview, setSubmittingReview] = useState<boolean>(false)

  const startedAtRef = useRef<number>(Date.now())
  const debounceRef = useRef<number | null>(null)

  useEffect(() => {
    setActiveVariant(variantIndex)
  }, [drillId, variantIndex])

  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    setCheckResult(null)
    setPredictResult(null)
    setSelectedChoice(null)
    setRevealedHints(0)
    setShowSolution(false)
    setReviewSaved(null)
    startedAtRef.current = Date.now()

    fetchDrill(drillId, activeVariant)
      .then((res) => {
        if (cancelled) return
        setDetail(res)
        setCode(res.drill.starter_code)
        setEngineOffline(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : String(err))
      })

    return () => {
      cancelled = true
    }
  }, [drillId, activeVariant])

  const runLiveCheck = useCallback(
    async (src: string, line: number, col: number, verify: boolean) => {
      if (!detail || detail.drill.mode === 'predict') return
      setChecking(true)
      try {
        const elapsedSecs = Math.round((Date.now() - startedAtRef.current) / 1000)
        const res = await checkCode({
          drill_id: detail.drill.id,
          variant_index: detail.variant_index,
          code: src,
          cursor_line: line,
          cursor_col: col,
          verify,
          hints_used: revealedHints,
          elapsed_secs: elapsedSecs,
        })
        setCheckResult(res)
        setEngineOffline(false)
      } catch {
        setEngineOffline(true)
      } finally {
        setChecking(false)
      }
    },
    [detail, revealedHints],
  )

  // Debounced live Infoview update on edits or cursor movement
  useEffect(() => {
    if (!detail || detail.drill.mode === 'predict') return
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      void runLiveCheck(code, cursor.line, cursor.col, false)
    }, 450)
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current)
    }
  }, [code, cursor.line, cursor.col, detail, runLiveCheck])

  const handleVerify = () => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    void runLiveCheck(code, cursor.line, cursor.col, true)
  }

  const handlePredictSubmit = async () => {
    if (!detail || selectedChoice === null) return
    setChecking(true)
    try {
      const elapsedSecs = Math.round((Date.now() - startedAtRef.current) / 1000)
      const res = await submitPredict({
        drill_id: detail.drill.id,
        variant_index: detail.variant_index,
        choice_index: selectedChoice,
        elapsed_secs: elapsedSecs,
      })
      setPredictResult(res)
      setEngineOffline(false)
    } catch {
      setEngineOffline(true)
    } finally {
      setChecking(false)
    }
  }

  const handleRate = async (rating: Rating) => {
    if (!detail) return
    setSubmittingReview(true)
    try {
      const res = await submitReview(detail.node.id, rating)
      const hrs = res.next_due_in_hours
      const nextText =
        hrs < 1
          ? `${Math.max(1, Math.round(hrs * 60))} min`
          : hrs < 48
            ? `${hrs.toFixed(1)} hours`
            : `${(hrs / 24).toFixed(1)} days`
      setReviewSaved(`Scheduled ${detail.node.id} again in ${nextText}`)
      onCompleted(true)
    } finally {
      setSubmittingReview(false)
    }
  }

  if (loadError) {
    return (
      <div className="sheet error-banner">
        <div className="status-row">
          <IconCross size={18} />
          <span>Failed to load drill: {loadError}</span>
        </div>
        <button type="button" className="btn" onClick={onBack}>
          Return to overview
        </button>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="sheet loading-sheet">
        <span>Loading drill and warming Lean 4 Infoview</span>
      </div>
    )
  }

  const { drill, node } = detail
  const isPredict = drill.mode === 'predict'
  const isPassed = isPredict ? Boolean(predictResult?.correct) : Boolean(checkResult?.passed)
  const suggestedRating: Rating | null = isPredict
    ? (predictResult?.suggested_rating ?? null)
    : (checkResult?.suggested_rating ?? null)

  return (
    <div className="workspace-root">
      {/* Top drill bar */}
      <div className="sheet drill-topbar">
        <div className="drill-topbar-left">
          <button type="button" className="btn btn-icon" onClick={onBack}>
            <IconBack size={16} />
            <span>Back</span>
          </button>
          <div className="drill-heading">
            <div className="drill-kicker">
              <span>{node.id}</span>
              <span className="kicker-sep">/</span>
              <span>{MODE_LABELS[drill.mode]}</span>
              {sessionPosition && (
                <>
                  <span className="kicker-sep">/</span>
                  <span>
                    Session {sessionPosition.index + 1} of {sessionPosition.total}
                  </span>
                </>
              )}
            </div>
            <h1 className="drill-title">
              <FormattedText text={drill.title} />
            </h1>
          </div>
        </div>

        <div className="drill-topbar-right">
          {detail.total_variants > 0 && (
            <div className="segmented-inline" role="group" aria-label="Drill variant">
              <button
                type="button"
                className={`seg-btn ${activeVariant === 0 ? 'seg-active' : ''}`}
                onClick={() => setActiveVariant(0)}
              >
                Canonical
              </button>
              {Array.from({ length: detail.total_variants }, (_, i) => i + 1).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`seg-btn ${activeVariant === v ? 'seg-active' : ''}`}
                  onClick={() => setActiveVariant(v)}
                >
                  Variant {v}
                </button>
              ))}
            </div>
          )}

          <div
            className={`engine-badge ${
              engineOffline
                ? 'eng-blind'
                : checking
                  ? 'eng-info'
                  : isPassed
                    ? 'eng-ok'
                    : checkResult && (!checkResult.ok || checkResult.rule_violations.length > 0)
                      ? 'eng-bad'
                      : 'eng-idle'
            }`}
          >
            {engineOffline ? (
              <>
                <IconEyeOff size={15} />
                <span>Lean offline</span>
              </>
            ) : checking ? (
              <>
                <span className="pip-square pip-blue" />
                <span>Checking</span>
              </>
            ) : isPassed ? (
              <>
                <IconCheck size={15} />
                <span>Verified{checkResult ? ` (${checkResult.elapsed_ms} ms)` : ''}</span>
              </>
            ) : checkResult && (!checkResult.ok || checkResult.rule_violations.length > 0) ? (
              <>
                <IconCross size={15} />
                <span>Failed</span>
              </>
            ) : (
              <>
                <span className="pip-square pip-green" />
                <span>Lean 4 ready</span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Main 3-region grid */}
      <div className="workspace-grid">
        {/* Region 1: Task, Quick Reference & Lesson Link */}
        <section className="sheet pane-brief">
          <div className="pane-header">
            <h2 className="pane-title">Task & reference</h2>
            <div className="pane-header-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onOpenLesson(node.id)}
              >
                {node.lesson ? 'Open full lesson' : 'Concept overview'}
              </button>
              <button
                type="button"
                className="text-btn"
                onClick={() => setPrimerOpen((v) => !v)}
              >
                {primerOpen ? 'Hide quick-ref' : 'Quick-ref'}
              </button>
            </div>
          </div>

          {primerOpen && (
            <div className="primer-block">
              <div className="primer-node-label">
                {node.id} <FormattedText text={node.title} /> — quick reference
              </div>
              <p className="primer-text">
                <FormattedText text={node.primer} />
              </p>
              <pre className="example-pre">{node.example_code}</pre>
              <button
                type="button"
                className="text-btn"
                onClick={() => onOpenPlayground(node.example_code)}
              >
                Inspect example in playground
              </button>
            </div>
          )}

          <div className="prompt-block">
            <h3 className="subhead">Task</h3>
            <p className="prompt-text">
              <FormattedText text={drill.prompt} />
            </p>

            {!isPredict && (
              <div className="rules-grid">
                <div className="value-plate">
                  <span className="vp-label">Tactics</span>
                  <span className={`vp-val ${drill.forbid_tactics ? 'vp-filled' : ''}`}>
                    {drill.forbid_tactics ? 'Disabled (raw terms)' : 'Allowed'}
                  </span>
                </div>
                <div className="value-plate">
                  <span className="vp-label">Allowed axioms</span>
                  <span className="vp-val">
                    {drill.allowed_axioms.length === 0
                      ? 'None (pure)'
                      : drill.allowed_axioms.join(', ')}
                  </span>
                </div>
              </div>
            )}

            {drill.hints.length > 0 && (
              <div className="hints-block">
                <div className="hints-header">
                  <span className="subhead">Hints</span>
                  {revealedHints < drill.hints.length && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRevealedHints((h) => h + 1)}
                    >
                      <IconHelp size={15} />
                      <span>
                        Reveal hint {revealedHints + 1} of {drill.hints.length}
                      </span>
                    </button>
                  )}
                </div>
                {drill.hints.slice(0, revealedHints).map((hint, idx) => (
                  <div key={idx} className="hint-item">
                    <span className="hint-num">Hint {idx + 1}</span>
                    <p>
                      <FormattedText text={hint} />
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Region 2: Editor or Predict Panel */}
        <section className="sheet pane-editor">
          <div className="pane-header">
            <h2 className="pane-title">{isPredict ? 'Prediction snippet' : 'Lean 4 editor'}</h2>
            <span className="meta-label">
              {isPredict ? 'Kernel-verified on submit' : `Line ${cursor.line + 1}, col ${cursor.col + 1}`}
            </span>
          </div>

          {isPredict ? (
            <div className="predict-body">
              <LeanEditor value={drill.starter_code} readOnly showSymbolBar={false} />
              <div className="predict-question-box">
                <h3 className="subhead">
                  {drill.predict_question ? <FormattedText text={drill.predict_question} /> : null}
                </h3>
                <div className="predict-choices">
                  {drill.predict_choices.map((choice, idx) => {
                    const isSelected = selectedChoice === idx
                    const isCorrectChoice = predictResult?.correct_index === idx
                    const isWrongSelected =
                      predictResult && !predictResult.correct && isSelected
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={Boolean(predictResult)}
                        className={`choice-btn ${isSelected ? 'choice-selected' : ''} ${
                          predictResult && isCorrectChoice ? 'choice-correct' : ''
                        } ${isWrongSelected ? 'choice-wrong' : ''}`}
                        onClick={() => setSelectedChoice(idx)}
                      >
                        <span className="choice-index">{idx + 1}</span>
                        <span className="choice-text">
                          <FormattedText text={choice} />
                        </span>
                      </button>
                    )
                  })}
                </div>
                <div className="action-bar">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={selectedChoice === null || checking || Boolean(predictResult)}
                    onClick={() => void handlePredictSubmit()}
                  >
                    <IconPlay size={15} />
                    <span>Check prediction against Lean</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="editor-body">
              <LeanEditor
                value={code}
                onChange={setCode}
                onCursorChange={(line, col) => setCursor({ line, col })}
                onSubmitShortcut={handleVerify}
              />

              <div className="action-bar">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={checking}
                  onClick={handleVerify}
                >
                  <IconCheck size={15} />
                  <span>Verify proof</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setCode(drill.starter_code)
                    setCheckResult(null)
                  }}
                >
                  <IconRefresh size={15} />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowSolution((s) => !s)}
                >
                  <span>{showSolution ? 'Hide reference' : 'Reference solution'}</span>
                </button>
              </div>

              {showSolution && (
                <div className="solution-drawer">
                  <div className="pane-subheader">
                    <span>Reference solution</span>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => setCode(drill.reference_solution)}
                    >
                      Load into editor
                    </button>
                  </div>
                  <pre className="example-pre">{drill.reference_solution}</pre>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Region 3: Live Infoview, Diagnostics, Term X-Ray & FSRS Rating */}
        <section className="sheet pane-inspector">
          <div className="pane-header">
            <h2 className="pane-title">Infoview and Term X-Ray</h2>
            {checkResult && <span className="meta-label">{checkResult.elapsed_ms} ms</span>}
          </div>

          {/* Rule violations */}
          {checkResult && checkResult.rule_violations.length > 0 && (
            <div className="alert-box alert-bad">
              <div className="alert-title">
                <IconCross size={16} />
                <span>Verification rule failed</span>
              </div>
              {checkResult.rule_violations.map((v, i) => (
                <p key={i} className="alert-msg">
                  {v}
                </p>
              ))}
            </div>
          )}

          {/* Predict outcome */}
          {predictResult && (
            <div className={`alert-box ${predictResult.correct ? 'alert-ok' : 'alert-bad'}`}>
              <div className="alert-title">
                {predictResult.correct ? <IconCheck size={16} /> : <IconCross size={16} />}
                <span>{predictResult.correct ? 'Prediction matched Lean kernel' : 'Mismatch'}</span>
              </div>
              <p className="alert-msg">
                <FormattedText text={predictResult.explanation} />
              </p>
              {predictResult.lean_output.length > 0 && (
                <pre className="xray-pre">
                  {predictResult.lean_output.map((d) => d.message).join('\n')}
                </pre>
              )}
            </div>
          )}

          {/* Live Goal State */}
          {!isPredict && (
            <div className="inspector-section">
              <h3 className="subhead">Goal state at cursor</h3>
              {checkResult?.goal ? (
                <pre className="goal-pre">{checkResult.goal}</pre>
              ) : checkResult?.term_goal ? (
                <pre className="goal-pre">{checkResult.term_goal}</pre>
              ) : (
                <p className="muted-note">
                  Place cursor inside a tactic block or term expression to inspect the expected type.
                </p>
              )}
            </div>
          )}

          {/* Diagnostics */}
          {!isPredict && checkResult && checkResult.diagnostics.length > 0 && (
            <div className="inspector-section">
              <h3 className="subhead">Compiler diagnostics</h3>
              <ul className="diag-list">
                {checkResult.diagnostics.map((d, i) => (
                  <li
                    key={i}
                    className={`diag-item ${
                      d.severity === 1 ? 'diag-err' : d.severity === 2 ? 'diag-warn' : 'diag-info'
                    }`}
                  >
                    <div className="diag-loc">
                      Line {d.line + 1}, col {d.character + 1}
                    </div>
                    <pre className="diag-msg">{d.message}</pre>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Term X-Ray Panel */}
          {checkResult?.xray && (
            <div className="inspector-section xray-section">
              <div className="pane-subheader">
                <h3 className="subhead">Term X-Ray ({checkResult.xray.name})</h3>
                <div className="segmented-inline">
                  <button
                    type="button"
                    className={`seg-btn seg-xs ${!explicitXray ? 'seg-active' : ''}`}
                    onClick={() => setExplicitXray(false)}
                  >
                    Clean term
                  </button>
                  <button
                    type="button"
                    className={`seg-btn seg-xs ${explicitXray ? 'seg-active' : ''}`}
                    onClick={() => setExplicitXray(true)}
                  >
                    Explicit kernel
                  </button>
                </div>
              </div>

              <div className="xray-field">
                <span className="meta-label">Elaborated type</span>
                <pre className="xray-pre">{checkResult.xray.type}</pre>
              </div>

              {(explicitXray ? checkResult.xray.explicit_value : checkResult.xray.value) && (
                <div className="xray-field">
                  <span className="meta-label">
                    {explicitXray ? 'Kernel proof term (pp.explicit)' : 'Proof term'}
                  </span>
                  <pre className="xray-pre">
                    {explicitXray ? checkResult.xray.explicit_value : checkResult.xray.value}
                  </pre>
                </div>
              )}

              <div className="xray-field">
                <span className="meta-label">Kernel axiom audit</span>
                <div className="axiom-row">
                  {checkResult.xray.axioms.length === 0 ? (
                    <span className="axiom-clean">Zero axioms (pure constructive)</span>
                  ) : (
                    checkResult.xray.axioms.map((ax) => (
                      <span
                        key={ax}
                        className={`axiom-tag ${ax === 'Classical.choice' ? 'axiom-classical' : ''}`}
                      >
                        {ax}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Explanation after pass */}
          {!isPredict && checkResult?.passed && checkResult.explanation && (
            <div className="inspector-section explanation-box">
              <h3 className="subhead">Takeaway</h3>
              <p>
                <FormattedText text={checkResult.explanation} />
              </p>
            </div>
          )}

          {/* FSRS Spaced-Repetition Rating Bar */}
          {(isPassed || (isPredict && predictResult)) && (
            <div className="inspector-section fsrs-box">
              <h3 className="subhead">Record recall for {node.id} (FSRS-5)</h3>
              {reviewSaved ? (
                <div className="review-saved">
                  <IconCheck size={16} />
                  <span>{reviewSaved}</span>
                </div>
              ) : (
                <div className="rating-grid">
                  {(['again', 'hard', 'good', 'easy'] as Rating[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      disabled={submittingReview}
                      className={`rating-btn ${suggestedRating === r ? 'rating-suggested' : ''}`}
                      onClick={() => void handleRate(r)}
                    >
                      <span className="rating-name">
                        {r.charAt(0).toUpperCase() + r.slice(1)}
                      </span>
                      {suggestedRating === r && <span className="rating-rec">Suggested</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
