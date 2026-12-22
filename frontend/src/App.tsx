import { useCallback, useEffect, useState } from 'react'
import { fetchCurriculum, fetchSession } from './api'
import type { CurriculumResponse, SessionItem, SessionResponse } from './types'
import { DagMap } from './components/DagMap'
import { Workspace } from './components/Workspace'
import { Playground } from './components/Playground'
import { LessonView } from './components/LessonView'
import { SyntaxGuide } from './components/SyntaxGuide'
import { FormattedText } from './components/FormattedText'
import { IconMoon, IconPlay, IconRefresh, IconSun } from './components/Icons'

type Tab = 'session' | 'dag' | 'syntax' | 'playground'

function slotKindLabel(kind: SessionItem['kind']): string {
  switch (kind) {
    case 'prereq_warmup':
      return 'Prerequisite warm-up'
    case 'review':
      return 'Spaced review'
    case 'frontier':
      return 'New concept'
  }
}

export function App() {
  const [tab, setTab] = useState<Tab>('session')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem('lean-forge-theme')
    if (saved === 'light' || saved === 'dark') return saved
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  const [curriculum, setCurriculum] = useState<CurriculumResponse | null>(null)
  const [session, setSession] = useState<SessionResponse | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)

  const [activeDrill, setActiveDrill] = useState<{
    drillId: string
    variantIndex: number
    sessionIdx?: number
  } | null>(null)
  const [activeLesson, setActiveLesson] = useState<{
    nodeId: string
    nextDrill?: {
      drillId: string
      variantIndex: number
      sessionIdx?: number
    }
  } | null>(null)
  const [playgroundCode, setPlaygroundCode] = useState<string | undefined>(undefined)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('lean-forge-theme', theme)
  }, [theme])

  const reloadData = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([fetchCurriculum(), fetchSession(8)])
      setCurriculum(c)
      setSession(s)
      setLoadErr(null)
    } catch (err: unknown) {
      setLoadErr(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void reloadData()
  }, [reloadData])

  const nodeMap = new Map(curriculum?.nodes.map((n) => [n.id, n]) ?? [])

  const openSessionItem = (idx: number) => {
    if (!session || !session.items[idx]) return
    const item = session.items[idx]
    const node = nodeMap.get(item.node_id)
    if (item.kind === 'frontier' && node?.has_lesson && !node.lesson_read && node.reps === 0) {
      setActiveDrill(null)
      setActiveLesson({
        nodeId: item.node_id,
        nextDrill: {
          drillId: item.drill_id,
          variantIndex: item.variant_index,
          sessionIdx: idx,
        },
      })
      return
    }
    setActiveLesson(null)
    setActiveDrill({
      drillId: item.drill_id,
      variantIndex: item.variant_index,
      sessionIdx: idx,
    })
  }

  const handleDrillCompleted = async (advance?: boolean) => {
    await reloadData()
    if (advance && activeDrill?.sessionIdx !== undefined && session) {
      const nextIdx = activeDrill.sessionIdx + 1
      if (nextIdx < session.items.length) {
        const next = session.items[nextIdx]
        const nextNode = nodeMap.get(next.node_id)
        if (
          next.kind === 'frontier' &&
          nextNode?.has_lesson &&
          !nextNode.lesson_read &&
          nextNode.reps === 0
        ) {
          setActiveDrill(null)
          setActiveLesson({
            nodeId: next.node_id,
            nextDrill: {
              drillId: next.drill_id,
              variantIndex: next.variant_index,
              sessionIdx: nextIdx,
            },
          })
          return
        }
        setActiveDrill({
          drillId: next.drill_id,
          variantIndex: next.variant_index,
          sessionIdx: nextIdx,
        })
      }
    }
  }

  const drillTitleMap = new Map<string, { title: string; nodeTitle: string }>()
  if (curriculum) {
    for (const n of curriculum.nodes) {
      for (const d of n.drills) {
        drillTitleMap.set(d.id, { title: d.title, nodeTitle: n.title })
      }
    }
  }

  const inOverlay = Boolean(activeDrill || activeLesson)

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <button
              type="button"
              className="brand-btn"
              onClick={() => {
                setActiveDrill(null)
                setActiveLesson(null)
                setTab('session')
              }}
            >
              Lean Forge
            </button>

            <nav className="nav-tabs" aria-label="Primary sections">
              <button
                type="button"
                className={`nav-tab ${!inOverlay && tab === 'session' ? 'nav-tab-active' : ''}`}
                onClick={() => {
                  setActiveDrill(null)
                  setActiveLesson(null)
                  setTab('session')
                }}
              >
                Daily session
              </button>
              <button
                type="button"
                className={`nav-tab ${!inOverlay && tab === 'dag' ? 'nav-tab-active' : ''}`}
                onClick={() => {
                  setActiveDrill(null)
                  setActiveLesson(null)
                  setTab('dag')
                }}
              >
                Concept DAG
              </button>
              <button
                type="button"
                className={`nav-tab ${!inOverlay && tab === 'syntax' ? 'nav-tab-active' : ''}`}
                onClick={() => {
                  setActiveDrill(null)
                  setActiveLesson(null)
                  setTab('syntax')
                }}
              >
                Syntax
              </button>
              <button
                type="button"
                className={`nav-tab ${!inOverlay && tab === 'playground' ? 'nav-tab-active' : ''}`}
                onClick={() => {
                  setActiveDrill(null)
                  setActiveLesson(null)
                  setTab('playground')
                }}
              >
                Playground
              </button>
            </nav>
          </div>

          <div className="topbar-controls">
            {curriculum && (
              <span className="topbar-summary">
                {curriculum.summary.solved_drills} of {curriculum.summary.total_drills} drills
              </span>
            )}
            <button
              type="button"
              className="btn btn-icon"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="main-container">
        {loadErr && (
          <div className="sheet error-banner">
            <span>Backend unreachable: {loadErr}</span>
            <button type="button" className="btn" onClick={() => void reloadData()}>
              <IconRefresh size={15} />
              <span>Retry</span>
            </button>
          </div>
        )}

        {activeLesson ? (
          <LessonView
            nodeId={activeLesson.nodeId}
            nextDrill={activeLesson.nextDrill}
            onBack={() => {
              const returnDrill = activeLesson.nextDrill
              setActiveLesson(null)
              if (returnDrill && !activeDrill) {
                void reloadData()
              }
            }}
            onStartDrill={(drillId, variantIndex, sessionIdx) => {
              setActiveLesson(null)
              setActiveDrill({ drillId, variantIndex, sessionIdx })
            }}
            onOpenPlayground={(src) => {
              setPlaygroundCode(src)
              setActiveLesson(null)
              setActiveDrill(null)
              setTab('playground')
            }}
            onLessonRead={() => void reloadData()}
          />
        ) : activeDrill ? (
          <Workspace
            drillId={activeDrill.drillId}
            variantIndex={activeDrill.variantIndex}
            sessionPosition={
              activeDrill.sessionIdx !== undefined && session
                ? {
                    index: activeDrill.sessionIdx,
                    total: session.items.length,
                    reason: session.items[activeDrill.sessionIdx]?.reason ?? '',
                  }
                : undefined
            }
            onBack={() => {
              setActiveDrill(null)
              void reloadData()
            }}
            onCompleted={(adv) => void handleDrillCompleted(adv)}
            onOpenPlayground={(src) => {
              setPlaygroundCode(src)
              setActiveDrill(null)
              setTab('playground')
            }}
            onOpenLesson={(nodeId) => {
              setActiveLesson({
                nodeId,
                nextDrill: activeDrill,
              })
            }}
          />
        ) : tab === 'session' ? (
          <div className="session-view">
            {/* Key metrics strip */}
            {curriculum && (
              <section className="sheet metrics-strip" aria-label="Progress metrics">
                <div className="metric-cell">
                  <span className="metric-label">Drills verified</span>
                  <span className="metric-big">
                    {curriculum.summary.solved_drills}
                    <span className="metric-denom">/{curriculum.summary.total_drills}</span>
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">Nodes mastered</span>
                  <span className="metric-big">
                    {curriculum.summary.mastered_nodes}
                    <span className="metric-denom">/{curriculum.summary.total_nodes}</span>
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">Due for review</span>
                  <span
                    className={`metric-big ${curriculum.summary.due_nodes > 0 ? 'metric-warn' : ''}`}
                  >
                    {curriculum.summary.due_nodes}
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">Unlocked frontier</span>
                  <span className="metric-big">{curriculum.summary.available_nodes}</span>
                </div>
              </section>
            )}

            {/* Today's FSRS session queue */}
            <section className="sheet session-sheet">
              <header className="section-header">
                <div>
                  <h1 className="page-headline">Today's FSRS session</h1>
                  <p className="stage-summary">
                    Interleaved spaced reviews, prerequisite decay warm-ups, and unlocked frontier
                    drills verified live by Lean 4.
                  </p>
                </div>
                {session && session.items.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => openSessionItem(0)}
                  >
                    <IconPlay size={15} />
                    <span>Start session</span>
                  </button>
                )}
              </header>

              {session && session.items.length > 0 ? (
                <ul className="session-list">
                  {session.items.map((item, idx) => {
                    const info = drillTitleMap.get(item.drill_id)
                    const node = nodeMap.get(item.node_id)
                    const needsLesson =
                      item.kind === 'frontier' &&
                      Boolean(node?.has_lesson && !node.lesson_read && node.reps === 0)
                    return (
                      <li key={`${item.drill_id}-${idx}`} className="session-row">
                        <button
                          type="button"
                          className="session-row-btn"
                          onClick={() => openSessionItem(idx)}
                        >
                          <span className="session-idx">{String(idx + 1).padStart(2, '0')}</span>
                          <span className="session-node-id">{item.node_id}</span>
                          <span className="session-drill-main">
                            <span className="session-drill-title">
                              <FormattedText text={info?.title ?? item.drill_id} />
                            </span>
                            <span className="session-reason">
                              {needsLesson ? `Concept lesson + ${item.reason}` : item.reason}
                            </span>
                          </span>
                          <span className={`slot-tag slot-${item.kind}`}>
                            {needsLesson ? 'Lesson + drill' : slotKindLabel(item.kind)}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="empty-block">
                  <p>No scheduled drills remaining right now. Open the Concept DAG to explore any stage.</p>
                  <button type="button" className="btn" onClick={() => setTab('dag')}>
                    Browse Concept DAG
                  </button>
                </div>
              )}
            </section>

            {/* Recent activity list (plain ruled rows per deyao-web-design) */}
            {session && session.recent_attempts.length > 0 && (
              <section className="sheet history-sheet">
                <div className="pane-header">
                  <h2 className="pane-title">Recent verification attempts</h2>
                </div>
                <ul className="history-list">
                  {session.recent_attempts.map((a) => (
                    <li key={a.id} className="history-row">
                      <span
                        className={`status-pip ${a.passed ? 'pip-mastered' : 'pip-failed'}`}
                        aria-hidden="true"
                      />
                      <span className="history-node">{a.node_id}</span>
                      <span className="history-drill">
                        <FormattedText text={drillTitleMap.get(a.drill_id)?.title ?? a.drill_id} />
                      </span>
                      <span className="history-status">{a.passed ? 'Verified' : 'Failed'}</span>
                      <span className="history-time">{a.elapsed_secs}s</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : tab === 'dag' && curriculum ? (
          <DagMap
            curriculum={curriculum}
            onSelectDrill={(drillId, vIdx = 0) => setActiveDrill({ drillId, variantIndex: vIdx })}
            onOpenLesson={(nodeId) => setActiveLesson({ nodeId })}
          />
        ) : tab === 'syntax' ? (
          <SyntaxGuide />
        ) : (
          <Playground initialCode={playgroundCode} />
        )}
      </main>
    </div>
  )
}
