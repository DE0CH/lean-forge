import { Fragment } from 'react'

interface FormattedTextProps {
  text: string
}

/**
 * Renders plain prose containing inline `code` spans and **bold** spans
 * without pulling in a full markdown parser.
 */
export function FormattedText({ text }: FormattedTextProps) {
  const parts: Array<{ kind: 'text' | 'code' | 'bold' | 'italic'; value: string }> = []
  const tokenRe = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: 'text', value: text.slice(lastIndex, match.index) })
    }
    if (match[1] !== undefined) {
      parts.push({ kind: 'code', value: match[1] })
    } else if (match[2] !== undefined) {
      parts.push({ kind: 'bold', value: match[2] })
    } else if (match[3] !== undefined) {
      parts.push({ kind: 'italic', value: match[3] })
    }
    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < text.length) {
    parts.push({ kind: 'text', value: text.slice(lastIndex) })
  }

  return (
    <>
      {parts.map((part, idx) => {
        if (part.kind === 'code') {
          return (
            <code key={idx} className="inline-code">
              {part.value}
            </code>
          )
        }
        if (part.kind === 'bold') {
          return (
            <strong key={idx}>
              <FormattedText text={part.value} />
            </strong>
          )
        }
        if (part.kind === 'italic') {
          return (
            <em key={idx}>
              <FormattedText text={part.value} />
            </em>
          )
        }
        return <Fragment key={idx}>{part.value}</Fragment>
      })}
    </>
  )
}
