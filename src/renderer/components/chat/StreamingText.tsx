import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  parseMarkdown,
  sanitizeUrl,
  type BlockNode,
  type InlineNode,
  type TableAlignment,
} from './markdown'

interface StreamingTextProps {
  text: string
  isStreaming: boolean
}

const HEADING_CLASSES: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'mt-3 first:mt-0 pb-1 border-b border-surface-200 dark:border-surface-700/70 text-lg font-bold text-surface-900 dark:text-surface-50',
  2: 'mt-3 first:mt-0 pb-1 border-b border-surface-200/80 dark:border-surface-700/50 text-base font-bold text-surface-900 dark:text-surface-50',
  3: 'mt-2.5 first:mt-0 text-[15px] font-semibold text-surface-900 dark:text-surface-100',
  4: 'mt-2 first:mt-0 text-sm font-semibold text-surface-800 dark:text-surface-100',
  5: 'mt-2 first:mt-0 text-xs font-semibold uppercase tracking-wide text-surface-700 dark:text-surface-200',
  6: 'mt-2 first:mt-0 text-xs font-semibold text-surface-600 dark:text-surface-300',
}

function alignmentClass(alignment: TableAlignment | undefined): string {
  switch (alignment) {
    case 'center':
      return 'text-center'
    case 'right':
      return 'text-right'
    default:
      return 'text-left'
  }
}

function canEmbedCursor(block: BlockNode): boolean {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return true
    case 'code':
      return !block.closed
    case 'blockquote':
      return (
        block.blocks.length > 0 &&
        canEmbedCursor(block.blocks[block.blocks.length - 1])
      )
    case 'list': {
      const lastItem = block.items[block.items.length - 1]
      return (
        Boolean(lastItem && lastItem.length > 0) &&
        canEmbedCursor(lastItem[lastItem.length - 1])
      )
    }
    case 'table':
    case 'hr':
      return false
  }
}

interface CodeBlockProps {
  language: string
  value: string
  showCursor: boolean
}

const CodeBlock: React.FC<CodeBlockProps> = React.memo(
  ({ language, value, showCursor }) => {
    const [copied, setCopied] = useState(false)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    useEffect(() => {
      return () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
        }
      }
    }, [])

    const handleCopy = useCallback(() => {
      if (!navigator.clipboard?.writeText) return
      void navigator.clipboard
        .writeText(value)
        .then(() => {
          setCopied(true)
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current)
          }
          timerRef.current = setTimeout(() => {
            setCopied(false)
            timerRef.current = null
          }, 1800)
        })
        .catch(() => {
          // Ignore clipboard write rejections (e.g. unfocused window)
        })
    }, [value])

    const displayLanguage = language || 'text'

    return (
      <div className="my-2.5 overflow-hidden rounded-xl border border-surface-200 bg-surface-50 dark:border-surface-700/80 dark:bg-surface-950">
        <div className="flex items-center justify-between gap-2 border-b border-surface-200 bg-surface-200/70 px-3 py-1.5 text-xs text-surface-600 dark:border-surface-800 dark:bg-surface-900 dark:text-surface-400">
          <span className="truncate font-mono text-[11px] font-medium tracking-wide">
            {displayLanguage}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
              copied
                ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300'
                : 'text-surface-600 hover:bg-surface-300/60 hover:text-surface-900 dark:text-surface-300 dark:hover:bg-surface-800 dark:hover:text-white'
            }`}
            aria-label={copied ? '已复制代码' : '复制代码'}
          >
            {copied ? (
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
              </svg>
            ) : (
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
              </svg>
            )}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
        <pre className="max-w-full overflow-x-auto p-3 font-mono text-xs leading-relaxed text-surface-800 dark:text-surface-100 select-text">
          <code>
            {value}
            {showCursor && <span className="typing-cursor" />}
          </code>
        </pre>
      </div>
    )
  },
)

CodeBlock.displayName = 'CodeBlock'

function renderInlineNodes(nodes: InlineNode[], keyPrefix: string): React.ReactNode {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.value}</React.Fragment>
      case 'break':
        return <br key={key} />
      case 'code':
        return (
          <code
            key={key}
            className="rounded border border-surface-300/60 bg-surface-200/90 px-1.5 py-0.5 font-mono text-[0.85em] text-amber-700 dark:border-surface-700/70 dark:bg-surface-900/90 dark:text-amber-300"
          >
            {node.value}
          </code>
        )
      case 'strong':
        return (
          <strong
            key={key}
            className="font-semibold text-amber-700 dark:text-amber-300"
          >
            {renderInlineNodes(node.children, key)}
          </strong>
        )
      case 'emphasis':
        return (
          <em
            key={key}
            className="italic text-surface-600 dark:text-surface-300"
          >
            {renderInlineNodes(node.children, key)}
          </em>
        )
      case 'strikethrough':
        return (
          <del
            key={key}
            className="line-through text-surface-400 dark:text-surface-500"
          >
            {renderInlineNodes(node.children, key)}
          </del>
        )
      case 'link': {
        const safeUrl = sanitizeUrl(node.url)
        if (!safeUrl) {
          return (
            <span key={key}>{renderInlineNodes(node.label, key)}</span>
          )
        }
        return (
          <a
            key={key}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-amber-700 underline decoration-amber-500/50 underline-offset-2 transition-colors hover:text-amber-600 hover:decoration-amber-500 dark:text-amber-400 dark:hover:text-amber-300"
          >
            {renderInlineNodes(node.label, key)}
          </a>
        )
      }
    }
  })
}

function renderHeading(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  content: React.ReactNode,
  key: string,
): React.ReactNode {
  const className = HEADING_CLASSES[level]
  switch (level) {
    case 1:
      return <h1 key={key} className={className}>{content}</h1>
    case 2:
      return <h2 key={key} className={className}>{content}</h2>
    case 3:
      return <h3 key={key} className={className}>{content}</h3>
    case 4:
      return <h4 key={key} className={className}>{content}</h4>
    case 5:
      return <h5 key={key} className={className}>{content}</h5>
    case 6:
      return <h6 key={key} className={className}>{content}</h6>
  }
}

function renderBlocks(
  blocks: BlockNode[],
  keyPrefix: string,
  embedCursorInLast: boolean,
): React.ReactNode {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`
    const isLast = index === blocks.length - 1
    const showCursorHere = embedCursorInLast && isLast

    switch (block.type) {
      case 'paragraph':
        return (
          <p key={key} className="leading-relaxed">
            {renderInlineNodes(block.children, key)}
            {showCursorHere && <span className="typing-cursor" />}
          </p>
        )
      case 'heading':
        return renderHeading(
          block.level,
          <>
            {renderInlineNodes(block.children, key)}
            {showCursorHere && <span className="typing-cursor" />}
          </>,
          key,
        )
      case 'code':
        return (
          <CodeBlock
            key={key}
            language={block.language}
            value={block.value}
            showCursor={showCursorHere && !block.closed}
          />
        )
      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="space-y-1.5 rounded-r-lg border-l-2 border-amber-500/70 bg-surface-200/40 py-1.5 pl-3 pr-2.5 text-surface-600 dark:border-amber-400/70 dark:bg-surface-900/50 dark:text-surface-300"
          >
            {renderBlocks(block.blocks, key, showCursorHere)}
          </blockquote>
        )
      case 'list': {
        const items = block.items.map((itemBlocks, itemIdx) => {
          const itemKey = `${key}-li-${itemIdx}`
          const isLastItem = itemIdx === block.items.length - 1
          return (
            <li
              key={itemKey}
              className="leading-relaxed [&>ol]:mt-1 [&>p]:my-0 [&>ul]:mt-1"
            >
              {renderBlocks(itemBlocks, itemKey, showCursorHere && isLastItem)}
            </li>
          )
        })
        if (block.ordered) {
          return (
            <ol
              key={key}
              start={block.start !== 1 ? block.start : undefined}
              className="list-decimal space-y-1 pl-5 marker:text-amber-600 dark:marker:text-amber-400"
            >
              {items}
            </ol>
          )
        }
        return (
          <ul
            key={key}
            className="list-disc space-y-1 pl-5 marker:text-amber-600 dark:marker:text-amber-400"
          >
            {items}
          </ul>
        )
      }
      case 'table':
        return (
          <div
            key={key}
            className="my-2 max-w-full overflow-x-auto rounded-lg border border-surface-200 dark:border-surface-700/80"
          >
            <table className="w-full border-collapse text-xs">
              <thead className="bg-surface-200/70 dark:bg-surface-900/80">
                <tr>
                  {block.headers.map((headerCells, colIdx) => (
                    <th
                      key={`${key}-th-${colIdx}`}
                      className={`border-b border-surface-200 px-3 py-2 font-semibold text-surface-800 dark:border-surface-700 dark:text-surface-100 ${alignmentClass(block.alignments[colIdx])}`}
                    >
                      {renderInlineNodes(headerCells, `${key}-th-${colIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-200/70 dark:divide-surface-800">
                {block.rows.map((row, rowIdx) => (
                  <tr
                    key={`${key}-tr-${rowIdx}`}
                    className="even:bg-surface-100/50 dark:even:bg-surface-900/30"
                  >
                    {row.map((cell, colIdx) => (
                      <td
                        key={`${key}-td-${rowIdx}-${colIdx}`}
                        className={`px-3 py-1.5 text-surface-700 dark:text-surface-200 ${alignmentClass(block.alignments[colIdx])}`}
                      >
                        {renderInlineNodes(cell, `${key}-td-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      case 'hr':
        return (
          <hr
            key={key}
            className="my-3 border-0 border-t border-surface-300/80 dark:border-surface-700"
          />
        )
    }
  })
}

/**
 * 流式 Markdown 文本渲染组件
 * 零依赖安全 AST 渲染：标题、代码块（带一键复制）、引用、列表、表格、分割线及行内样式
 * 流式过程中末尾平滑显示闪烁光标
 */
const StreamingText: React.FC<StreamingTextProps> = ({
  text,
  isStreaming,
}) => {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  const lastBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null
  const cursorEmbedded = isStreaming && lastBlock !== null && canEmbedCursor(lastBlock)

  return (
    <div className="space-y-2.5 break-words select-text">
      {renderBlocks(blocks, 'md', cursorEmbedded)}
      {isStreaming && !cursorEmbedded && <span className="typing-cursor" />}
    </div>
  )
}

export default React.memo(StreamingText)
