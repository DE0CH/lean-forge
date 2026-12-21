import { useState } from 'react'
import type { CurriculumResponse, DrillMode, NodeStatus, NodeView } from '../types'
import { IconStar } from './Icons'
import { FormattedText } from './FormattedText'

const MODE_LABELS: Record<DrillMode, string> = {
  term_forge: 'Term Forge',
  bridge: 'Tactic Bridge',
  build_core: 'Build Core',
  diagnose: 'Diagnose',
  predict: 'Predict',
}

function statusLabel(status: NodeStatus): string {
  switch (status) {
    case 'mastered':
      return 'Mastered'
    case 'review_due':
      return 'Review due'
    case 'decaying':
      return 'Decaying'
    case 'learning':
      return 'Learning'
    case 'available':
      return 'Ready'
    case 'locked':
      return 'Locked'
  }
}

interface DagMapProps {
  curriculum: CurriculumResponse
  onSelectDrill: (drillId: string, variantIndex?: number) => void
}

export function DagMap({ curriculum, onSelectDrill }: DagMapProps) {
  const [selectedStage, setSelectedStage] = useState<string>('ALL')
  const [expandedNode, setExpandedNode] = useState<string | null>(null)

  const stagesToShow =
    selectedStage === 'ALL'
      ? curriculum.stages
      : curriculum.stages.filter((s) => s.id === selectedStage)

  const nodesByStage = new Map<string, NodeView[]>()
  for (const n of curriculum.nodes) {
    const arr = nodesByStage.get(n.stage_id) ?? []
    arr.push(n)
    nodesByStage.set(n.stage_id, arr)
  }

  return (
    <div className="dag-view">
      {/* Stage filter bar */}
      <div className="sheet filter-sheet">
        <div className="segmented-row" role="tablist" aria-label="Filter by stage">
          <button
            type="button"
            className={`seg-btn ${selectedStage === 'ALL' ? 'seg-active' : ''}`}
            onClick={() => setSelectedStage('ALL')}
          >
            All {curriculum.stages.length} stages
          </button>
          {curriculum.stages.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`seg-btn ${selectedStage === s.id ? 'seg-active' : ''}`}
              onClick={() => setSelectedStage(s.id)}
            >
              {s.id}
            </button>
          ))}
        </div>
      </div>

      {/* Stage sheets */}
      {stagesToShow.map((stage) => {
        const nodes = nodesByStage.get(stage.id) ?? []
        const solvedInStage = nodes.reduce(
          (acc, n) => acc + n.drills.filter((d) => d.solved_count > 0).length,
          0,
        )
        const totalInStage = nodes.reduce((acc, n) => acc + n.drills.length, 0)

        return (
          <section key={stage.id} className="sheet stage-sheet">
            <header className="stage-header">
              <div className="stage-title-group">
                <span className="stage-code">{stage.id}</span>
                <div>
                  <h2 className="stage-title">{stage.title}</h2>
                  <p className="stage-summary">{stage.summary}</p>
                </div>
              </div>
              <div className="stage-meta">
                <span className="num-figure">
                  {solvedInStage}/{totalInStage}
                </span>
                <span className="meta-label">drills verified</span>
              </div>
            </header>

            <div className="node-grid">
              {nodes.map((node) => {
                const isExpanded = expandedNode === node.id
                return (
                  <article key={node.id} className={`node-card node-${node.status}`}>
                    <div className="node-header">
                      <div className="node-id-title">
                        <span className="node-id">{node.id}</span>
                        <h3 className="node-title">
                          <FormattedText text={node.title} />
                        </h3>
                      </div>
                      <div className="status-pip-wrap">
                        <span className={`status-pip pip-${node.status}`} aria-hidden="true" />
                        <span className="status-text">{statusLabel(node.status)}</span>
                      </div>
                    </div>

                    <div className="node-meta-row">
                      <span className="meta-label">
                        {node.prereqs.length > 0
                          ? `Requires ${node.prereqs.join(', ')}`
                          : 'Entry node'}
                      </span>
                      {node.reps > 0 && (
                        <span className="meta-metrics">
                          S {node.stability.toFixed(1)}d / R {Math.round(node.retrievability * 100)}%
                        </span>
                      )}
                    </div>

                    <div className="node-primer-toggle">
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setExpandedNode(isExpanded ? null : node.id)}
                      >
                        {isExpanded ? 'Hide mental model' : 'Read mental model'}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="node-primer-box">
                        <p className="primer-text">
                          <FormattedText text={node.primer} />
                        </p>
                        <pre className="example-pre">{node.example_code}</pre>
                      </div>
                    )}

                    <ul className="drill-list">
                      {node.drills.map((d) => (
                        <li key={d.id} className="drill-row">
                          <button
                            type="button"
                            className="drill-row-btn"
                            onClick={() => onSelectDrill(d.id, 0)}
                          >
                            <span
                              className={`drill-pip ${d.solved_count > 0 ? 'drill-pip-done' : ''}`}
                              aria-hidden="true"
                            />
                            <span className="drill-row-title">
                              {d.capstone && (
                                <span className="capstone-icon" title="Stage capstone">
                                  <IconStar size={14} />
                                </span>
                              )}
                              <FormattedText text={d.title} />
                            </span>
                            <span className="drill-mode-tag">{MODE_LABELS[d.mode]}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </article>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
