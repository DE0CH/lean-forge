import { useEffect, useState } from 'react'
import { checkPlayground, fetchNode, markLessonRead, unmarkLessonRead } from '../api'
import type { CheckApiResponse, DrillMode, NodeDetailResponse } from '../types'
import { FormattedText } from './FormattedText'
import { IconBack, IconCheck, IconCross, IconPlay, IconStar } from './Icons'

function plainHeaderLabel(s: string): string {
  return s.replace(/[`*]/g, '').trim()
}

const MODE_LABELS: Record<DrillMode, string> = {
  term_forge: 'Term Forge',
  bridge: 'Tactic Bridge',
  build_core: 'Build Core',
  diagnose: 'Diagnose',
  predict: 'Predict',
}

interface LessonViewProps {
  nodeId: string
  nextDrill?: {
    drillId: string
    variantIndex: number
    sessionIdx?: number
  }
  onBack: () => void
  onStartDrill: (drillId: string, variantIndex: number, sessionIdx?: number) => void
  onOpenPlayground: (code: string) => void
  onLessonRead?: () => void
}

type MdBlock =
  | { kind: 'h2'; text: string }
  | { kind: 'h3'; text: string }
  | { kind: 'hr' }
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'code'; lang: string; code: string }

function parseLessonMarkdown(md: string): MdBlock[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const blocks: MdBlock[] = []
  let i = 0

  const isTableSep = (line: string) => /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line)
  const isHr = (line: string) => /^\s*-{3,}\s*$/.test(line)
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim())

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    // Horizontal rule
    if (isHr(line)) {
      blocks.push({ kind: 'hr' })
      i++
      continue
    }

    // Fenced code block
    const fence = line.match(/^```(\S*)\s*$/)
    if (fence) {
      const lang = fence[1] || ''
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // consume closing fence
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // Headings
    if (line.startsWith('## ')) {
      blocks.push({ kind: 'h2', text: line.slice(3).trim() })
      i++
      continue
    }
    if (line.startsWith('### ')) {
      blocks.push({ kind: 'h3', text: line.slice(4).trim() })
      i++
      continue
    }

    // Blockquote / callout
    if (line.startsWith('>')) {
      const qLines: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) {
        qLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      blocks.push({ kind: 'quote', lines: qLines })
      continue
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]))
        i++
      }
      blocks.push({ kind: 'table', headers, rows })
      continue
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i++
      }
      blocks.push({ kind: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push({ kind: 'ol', items })
      continue
    }

    // Paragraph (join contiguous plain lines)
    const pLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !isHr(lines[i]) &&
      !lines[i].startsWith('```') &&
      !lines[i].startsWith('## ') &&
      !lines[i].startsWith('### ') &&
      !lines[i].startsWith('>') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i])
      i++
    }
    blocks.push({ kind: 'p', text: pLines.join('\n') })
  }

  return blocks
}

function RunnableLeanBlock({
  code,
  onOpenPlayground,
}: {
  code: string
  onOpenPlayground: (code: string) => void
}) {
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<CheckApiResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const handleRun = async () => {
    setRunning(true)
    setErr(null)
    try {
      const res = await checkPlayground({ code })
      setResult(res)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="lesson-code-card">
      <div className="lesson-code-bar">
        <span className="lesson-code-lang">Lean 4</span>
        <div className="lesson-code-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={running}
            onClick={() => void handleRun()}
          >
            <IconPlay size={13} />
            <span>{running ? 'Checking...' : 'Run in Lean'}</span>
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => onOpenPlayground(code)}
          >
            Open in playground
          </button>
        </div>
      </div>
      <pre className="lesson-code-pre">{code}</pre>
      {err && <div className="lesson-run-err">Error: {err}</div>}
      {result && (
        <div className={`lesson-run-out ${result.ok ? 'lesson-run-ok' : 'lesson-run-bad'}`}>
          <div className="lesson-run-header">
            <span className="lesson-run-status">
              {result.ok ? <IconCheck size={14} /> : <IconCross size={14} />}
              <span>{result.ok ? 'Type-checked cleanly' : 'Lean reported an error'}</span>
            </span>
            <span className="meta-label">{result.elapsed_ms} ms</span>
          </div>
          {result.diagnostics.length > 0 && (
            <ul className="lesson-run-diags">
              {result.diagnostics.map((d, idx) => (
                <li
                  key={idx}
                  className={
                    d.severity === 1
                      ? 'lesson-diag-err'
                      : d.severity === 2
                        ? 'lesson-diag-warn'
                        : 'lesson-diag-info'
                  }
                >
                  <span className="lesson-diag-loc">L{d.line + 1}:</span> {d.message}
                </li>
              ))}
            </ul>
          )}
          {result.xray && (
            <div className="lesson-xray-mini">
              <div>
                <span className="meta-label">Type: </span>
                <code>{result.xray.type}</code>
              </div>
              {result.xray.value && (
                <div>
                  <span className="meta-label">Term: </span>
                  <code>{result.xray.value}</code>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function LessonView({
  nodeId,
  nextDrill,
  onBack,
  onStartDrill,
  onOpenPlayground,
  onLessonRead,
}: LessonViewProps) {
  const [detail, setDetail] = useState<NodeDetailResponse | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [marking, setMarking] = useState(false)
  const [markErr, setMarkErr] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setDetail(null)
    setLoadErr(null)
    setMarkErr(null)
    fetchNode(nodeId)
      .then((res) => {
        if (active) setDetail(res)
      })
      .catch((e: unknown) => {
        if (active) setLoadErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      active = false
    }
  }, [nodeId])

  const handleToggleRead = async () => {
    if (!detail || marking) return
    const nextRead = !detail.lesson_read
    setMarking(true)
    setMarkErr(null)
    try {
      if (nextRead) {
        await markLessonRead(nodeId)
      } else {
        await unmarkLessonRead(nodeId)
      }
      setDetail((prev) => (prev ? { ...prev, lesson_read: nextRead } : prev))
      onLessonRead?.()
    } catch (e: unknown) {
      setMarkErr(e instanceof Error ? e.message : String(e))
    } finally {
      setMarking(false)
    }
  }

  const handleStartDrill = (targetDrillId?: string, variantIndex = 0, sessionIdx?: number) => {
    const id = targetDrillId ?? nextDrill?.drillId ?? detail?.drills[0]?.id
    if (id) {
      onStartDrill(
        id,
        targetDrillId ? variantIndex : (nextDrill?.variantIndex ?? 0),
        targetDrillId ? sessionIdx : nextDrill?.sessionIdx,
      )
    } else {
      onBack()
    }
  }

  if (loadErr) {
    return (
      <div className="sheet error-banner">
        <span>Failed to load lesson: {loadErr}</span>
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="sheet loading-sheet">
        <p className="muted-note">Loading concept lesson...</p>
      </div>
    )
  }

  const { node, stage, drills } = detail
  const markdown = node.lesson ?? `${node.primer}\n\n\`\`\`lean\n${node.example_code}\n\`\`\``
  const blocks = parseLessonMarkdown(markdown)
  const firstUnsolved = drills.find((d) => d.solved_count === 0) ?? drills[0]

  return (
    <div className="lesson-shell">
      <div className="sheet lesson-topbar">
        <div className="drill-topbar-left">
          <button type="button" className="btn btn-sm" onClick={onBack}>
            <IconBack size={15} />
            <span>Back</span>
          </button>
          <div>
            <div className="breadcrumb">
              <span>{stage.id}</span>
              <span className="sep">/</span>
              <span>{node.id}</span>
              <span className="sep">/</span>
              <span>Concept lesson</span>
              {detail.lesson_read && (
                <>
                  <span className="sep">/</span>
                  <span className="lesson-read-badge">Read</span>
                </>
              )}
            </div>
            <h1 className="drill-title">
              <FormattedText text={node.title} />
            </h1>
          </div>
        </div>

        <div className="lesson-topbar-actions">
          <button
            type="button"
            className={`btn btn-sm ${detail.lesson_read ? 'btn-read-done' : ''}`}
            aria-pressed={detail.lesson_read}
            disabled={marking}
            title={detail.lesson_read ? 'Click to mark as unread' : 'Mark this lesson as read'}
            onClick={() => void handleToggleRead()}
          >
            <IconCheck size={15} />
            <span>{detail.lesson_read ? 'Read (mark unread)' : 'Mark as read'}</span>
          </button>

          {(nextDrill || firstUnsolved) && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                handleStartDrill(
                  nextDrill?.drillId ?? firstUnsolved?.id,
                  nextDrill?.variantIndex ?? 0,
                  nextDrill?.sessionIdx,
                )
              }
            >
              <IconPlay size={15} />
              <span>{nextDrill ? 'Go to session drill' : 'Go to drills'}</span>
            </button>
          )}
        </div>
      </div>

      {markErr && (
        <div className="sheet error-banner">
          <span>Failed to update read status: {markErr}</span>
        </div>
      )}

      <article className="sheet lesson-article">
        {!node.lesson && (
          <div className="lesson-fallback-note">
            Quick overview — a full deep-dive lesson for {node.id} is coming next.
          </div>
        )}

        {blocks.map((b, idx) => {
          switch (b.kind) {
            case 'h2':
              return (
                <h2 key={idx} className="lesson-h2">
                  <FormattedText text={b.text} />
                </h2>
              )
            case 'h3':
              return (
                <h3 key={idx} className="lesson-h3">
                  <FormattedText text={b.text} />
                </h3>
              )
            case 'hr':
              return <hr key={idx} className="lesson-hr" />
            case 'p':
              return (
                <p key={idx} className="lesson-p">
                  <FormattedText text={b.text} />
                </p>
              )
            case 'ul':
              return (
                <ul key={idx} className="lesson-ul">
                  {b.items.map((item, i) => (
                    <li key={i}>
                      <FormattedText text={item} />
                    </li>
                  ))}
                </ul>
              )
            case 'ol':
              return (
                <ol key={idx} className="lesson-ol">
                  {b.items.map((item, i) => (
                    <li key={i}>
                      <FormattedText text={item} />
                    </li>
                  ))}
                </ol>
              )
            case 'quote':
              return (
                <blockquote key={idx} className="lesson-callout">
                  {b.lines.map((line, i) => (
                    <p key={i}>
                      <FormattedText text={line} />
                    </p>
                  ))}
                </blockquote>
              )
            case 'table':
              return (
                <div key={idx} className="lesson-table-wrap">
                  <table className="lesson-table">
                    <thead>
                      <tr>
                        {b.headers.map((h, i) => (
                          <th key={i}>
                            <FormattedText text={h} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td key={ci} data-label={plainHeaderLabel(b.headers[ci] ?? '')}>
                              <FormattedText text={cell} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            case 'code':
              if (b.lang === 'lean') {
                return (
                  <RunnableLeanBlock
                    key={idx}
                    code={b.code}
                    onOpenPlayground={onOpenPlayground}
                  />
                )
              }
              return (
                <pre key={idx} className="lesson-plain-pre">
                  {b.code}
                </pre>
              )
          }
        })}
      </article>

      <section className="sheet lesson-practice-card">
        <div className="lesson-practice-head">
          <div>
            <h2 className="pane-title">Practice {node.id}</h2>
            <p className="stage-summary">
              {detail.lesson_read
                ? 'Lesson marked as read. Apply what you read — every drill checks live against Lean 4.'
                : 'This lesson stays unread until you mark it read manually. Opening drills will not mark it read.'}
            </p>
          </div>
          <div className="lesson-practice-actions">
            <button
              type="button"
              className={`btn ${detail.lesson_read ? 'btn-read-done' : 'btn-primary'}`}
              aria-pressed={detail.lesson_read}
              disabled={marking}
              onClick={() => void handleToggleRead()}
            >
              <IconCheck size={15} />
              <span>{detail.lesson_read ? 'Marked read (mark unread)' : 'Mark as read'}</span>
            </button>

            {(nextDrill || firstUnsolved) && (
              <button
                type="button"
                className={`btn ${detail.lesson_read ? 'btn-primary' : ''}`}
                onClick={() =>
                  handleStartDrill(
                    nextDrill?.drillId ?? firstUnsolved?.id,
                    nextDrill?.variantIndex ?? 0,
                    nextDrill?.sessionIdx,
                  )
                }
              >
                <IconPlay size={15} />
                <span>{nextDrill ? 'Start session drill' : 'Start drills'}</span>
              </button>
            )}
          </div>
        </div>

        <ul className="drill-list">
          {drills.map((d) => (
            <li key={d.id} className="drill-row">
              <button
                type="button"
                className="drill-row-btn"
                onClick={() => handleStartDrill(d.id, 0, undefined)}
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
      </section>
    </div>
  )
}
