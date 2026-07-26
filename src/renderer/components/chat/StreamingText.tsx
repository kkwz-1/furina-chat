import React from 'react'

interface StreamingTextProps {
  text: string
  isStreaming: boolean
}

/**
 * 流式文本显示
 * 支持轻量 markdown：**加粗**、*斜体*、`行内代码`
 * 流式过程中末尾显示闪烁光标
 */
const StreamingText: React.FC<StreamingTextProps> = ({
  text,
  isStreaming,
}) => {
  return (
    <span className="whitespace-pre-wrap break-words">
      {renderLines(text)}
      {isStreaming && <span className="typing-cursor" />}
    </span>
  )
}

function renderLines(raw: string): React.ReactNode[] {
  return raw.split('\n').map((line, lineIdx) => {
    const parts = line.split(/(\*\*.*?\*\*|\*[^*].*?\*|`.*?`)/g)

    return (
      <span key={lineIdx}>
        {lineIdx > 0 && <br />}
        {parts.map((part, partIdx) => {
          if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
            return (
              <strong
                key={`b-${lineIdx}-${partIdx}`}
                className="font-semibold text-amber-700 dark:text-pink-200"
              >
                {part.slice(2, -2)}
              </strong>
            )
          }
          if (
            part.startsWith('*') &&
            part.endsWith('*') &&
            !part.startsWith('**') &&
            part.length > 2
          ) {
            return (
              <em
                key={`e-${lineIdx}-${partIdx}`}
                className="italic text-surface-500 dark:text-surface-300"
              >
                {part.slice(1, -1)}
              </em>
            )
          }
          if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
            return (
              <code
                key={`c-${lineIdx}-${partIdx}`}
                className="px-1 py-0.5 rounded bg-surface-200 dark:bg-surface-700 text-amber-700 dark:text-pink-300 text-xs"
              >
                {part.slice(1, -1)}
              </code>
            )
          }
          return <span key={`t-${lineIdx}-${partIdx}`}>{part}</span>
        })}
      </span>
    )
  })
}

export default React.memo(StreamingText)
