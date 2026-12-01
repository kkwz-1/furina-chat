export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'emphasis'; children: InlineNode[] }
  | { type: 'strikethrough'; children: InlineNode[] }
  | { type: 'link'; label: InlineNode[]; url: string }
  | { type: 'break' }

export type TableAlignment = 'left' | 'center' | 'right' | null

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: 'code'; language: string; value: string; closed: boolean }
  | { type: 'blockquote'; blocks: BlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: BlockNode[][] }
  | {
      type: 'table'
      headers: InlineNode[][]
      alignments: TableAlignment[]
      rows: InlineNode[][][]
    }
  | { type: 'hr' }
  | { type: 'paragraph'; children: InlineNode[] }

const MAX_NESTING_DEPTH = 16
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/
const HR_RE = /^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*))?$/
const BLOCKQUOTE_RE = /^[ \t]{0,3}> ?(.*)$/
const UNORDERED_LIST_RE = /^([ \t]*)([-*+])[ \t]+(.*)$/
const ORDERED_LIST_RE = /^([ \t]*)(\d{1,9})\.[ \t]+(.*)$/
const TABLE_DELIMITER_CELL_RE = /^:?-{1,}:?$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const ESCAPABLE_CHARS = new Set([
  '\\',
  '`',
  '*',
  '_',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
  '#',
  '+',
  '-',
  '.',
  '!',
  '|',
  '~',
  '>',
])

/**
 * Validates and normalizes a URL for safe rendering in chat links.
 * Only `http:` and `https:` schemes are permitted.
 */
export function sanitizeUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
    return null
  }
  // Reject protocol-relative URLs or whitespace inside the URL
  if (trimmed.startsWith('//') || /\s/.test(trimmed)) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }

  return parsed.href
}

export function parseMarkdown(input: string): BlockNode[] {
  if (!input) {
    return []
  }
  const normalized = input.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  return parseBlocks(lines, 0)
}

interface FenceMatch {
  markerChar: '`' | '~'
  markerLength: number
  language: string
}

function matchFenceOpen(line: string): FenceMatch | null {
  const match = FENCE_OPEN_RE.exec(line)
  if (!match) return null
  const fence = match[1]
  const info = match[2] ?? ''
  const markerChar = fence[0] as '`' | '~'
  // CommonMark: backtick fence info strings cannot contain backticks
  if (markerChar === '`' && info.includes('`')) {
    return null
  }
  const language = info.trim().split(/\s+/)[0] ?? ''
  return {
    markerChar,
    markerLength: fence.length,
    language,
  }
}

function isFenceClose(line: string, fence: FenceMatch): boolean {
  const trimmed = line.replace(/^[ \t]{0,3}/, '').replace(/[ \t]+$/, '')
  if (trimmed.length < fence.markerLength) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== fence.markerChar) return false
  }
  return true
}

function isHorizontalRule(line: string): boolean {
  return HR_RE.test(line)
}

function matchHeading(
  line: string,
): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const match = HEADING_RE.exec(line)
  if (!match) return null
  const level = match[1].length as 1 | 2 | 3 | 4 | 5 | 6
  const rawText = (match[2] ?? '').trim()
  // Strip optional closing sequence of `#` preceded by whitespace
  const cleaned = rawText.replace(/[ \t]+#+$/, '').replace(/^#+$/, '')
  return { level, text: cleaned }
}

interface ListMarkerMatch {
  indent: number
  ordered: boolean
  start: number
  contentIndent: number
  content: string
}

function countIndent(whitespace: string): number {
  let width = 0
  for (let i = 0; i < whitespace.length; i++) {
    width += whitespace[i] === '\t' ? 2 : 1
  }
  return width
}

function matchListMarker(line: string): ListMarkerMatch | null {
  if (isHorizontalRule(line)) return null

  const ulMatch = UNORDERED_LIST_RE.exec(line)
  if (ulMatch) {
    const indent = countIndent(ulMatch[1])
    const markerAndSpace = line.length - ulMatch[3].length
    return {
      indent,
      ordered: false,
      start: 1,
      contentIndent: countIndent(line.slice(0, markerAndSpace).replace(/[^\t]/g, ' ')),
      content: ulMatch[3],
    }
  }

  const olMatch = ORDERED_LIST_RE.exec(line)
  if (olMatch) {
    const indent = countIndent(olMatch[1])
    const markerAndSpace = line.length - olMatch[3].length
    return {
      indent,
      ordered: true,
      start: Number.parseInt(olMatch[2], 10),
      contentIndent: countIndent(line.slice(0, markerAndSpace).replace(/[^\t]/g, ' ')),
      content: olMatch[3],
    }
  }

  return null
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim()
  const cells: string[] = []
  let current = ''
  let inCode = false
  let codeTicks = 0

  let start = 0
  let end = trimmed.length
  if (trimmed.startsWith('|')) start = 1
  if (end > start && trimmed[end - 1] === '|') {
    // Only strip trailing pipe if not escaped
    let backslashes = 0
    for (let k = end - 2; k >= start && trimmed[k] === '\\'; k--) {
      backslashes++
    }
    if (backslashes % 2 === 0) {
      end--
    }
  }

  let i = start
  while (i < end) {
    const ch = trimmed[i]
    if (ch === '\\' && !inCode && i + 1 < end && trimmed[i + 1] === '|') {
      current += '|'
      i += 2
      continue
    }
    if (ch === '`') {
      let run = 0
      while (i + run < end && trimmed[i + run] === '`') run++
      if (!inCode) {
        inCode = true
        codeTicks = run
      } else if (run === codeTicks) {
        inCode = false
        codeTicks = 0
      }
      current += trimmed.slice(i, i + run)
      i += run
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      i++
      continue
    }
    current += ch
    i++
  }
  cells.push(current.trim())
  return cells
}

function parseTableDelimiterRow(line: string): TableAlignment[] | null {
  if (!line.includes('|')) return null
  const cells = splitTableCells(line)
  if (cells.length === 0) return null

  const alignments: TableAlignment[] = []
  for (const cell of cells) {
    if (!TABLE_DELIMITER_CELL_RE.test(cell)) {
      return null
    }
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) {
      alignments.push('center')
    } else if (right) {
      alignments.push('right')
    } else if (left) {
      alignments.push('left')
    } else {
      alignments.push(null)
    }
  }
  return alignments
}

function isTableStart(lines: string[], index: number): TableAlignment[] | null {
  if (index + 1 >= lines.length) return null
  const headerLine = lines[index]
  const delimiterLine = lines[index + 1]
  if (!headerLine.includes('|')) return null

  const alignments = parseTableDelimiterRow(delimiterLine)
  if (!alignments) return null

  const headerCells = splitTableCells(headerLine)
  if (headerCells.length !== alignments.length) return null
  if (headerCells.every((cell) => cell === '')) return null

  return alignments
}

function dedentLine(line: string, maxSpaces: number): string {
  let removed = 0
  let i = 0
  while (i < line.length && removed < maxSpaces) {
    if (line[i] === ' ') {
      removed += 1
      i++
    } else if (line[i] === '\t') {
      removed += 2
      i++
    } else {
      break
    }
  }
  return line.slice(i)
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index]
  if (line.trim() === '') return true
  if (matchFenceOpen(line)) return true
  if (isHorizontalRule(line)) return true
  if (matchHeading(line)) return true
  if (BLOCKQUOTE_RE.test(line)) return true
  if (isTableStart(lines, index)) return true
  const listMarker = matchListMarker(line)
  if (listMarker && listMarker.indent <= 3) return true
  return false
}

function parseBlocks(lines: string[], depth: number): BlockNode[] {
  const blocks: BlockNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      i++
      continue
    }

    // 1. Fenced code block (gracefully handles unclosed streaming fences)
    const fence = matchFenceOpen(line)
    if (fence) {
      i++
      const codeLines: string[] = []
      let closed = false
      while (i < lines.length) {
        if (isFenceClose(lines[i], fence)) {
          closed = true
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      blocks.push({
        type: 'code',
        language: fence.language,
        value: codeLines.join('\n'),
        closed,
      })
      continue
    }

    // 2. Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // 3. ATX Heading
    const heading = matchHeading(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: parseInline(heading.text),
      })
      i++
      continue
    }

    // 4. Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length) {
        const quoteMatch = BLOCKQUOTE_RE.exec(lines[i])
        if (!quoteMatch) break
        quoteLines.push(quoteMatch[1])
        i++
      }
      const nestedBlocks =
        depth < MAX_NESTING_DEPTH
          ? parseBlocks(quoteLines, depth + 1)
          : [{ type: 'paragraph' as const, children: parseInline(quoteLines.join('\n')) }]
      blocks.push({
        type: 'blockquote',
        blocks: nestedBlocks,
      })
      continue
    }

    // 5. GFM Table
    const tableAlignments = isTableStart(lines, i)
    if (tableAlignments) {
      const headerCells = splitTableCells(lines[i])
      const headers = headerCells.map((cell) => parseInline(cell))
      i += 2

      const rows: InlineNode[][][] = []
      while (i < lines.length) {
        const rowLine = lines[i]
        if (rowLine.trim() === '' || !rowLine.includes('|')) break
        if (
          matchFenceOpen(rowLine) ||
          isHorizontalRule(rowLine) ||
          matchHeading(rowLine) ||
          BLOCKQUOTE_RE.test(rowLine)
        ) {
          break
        }
        const rawCells = splitTableCells(rowLine)
        const normalizedRow: InlineNode[][] = []
        for (let col = 0; col < headers.length; col++) {
          normalizedRow.push(parseInline(rawCells[col] ?? ''))
        }
        rows.push(normalizedRow)
        i++
      }

      blocks.push({
        type: 'table',
        headers,
        alignments: tableAlignments,
        rows,
      })
      continue
    }

    // 6. Ordered / Unordered List
    const firstListItem = matchListMarker(line)
    if (firstListItem && firstListItem.indent <= 3) {
      const ordered = firstListItem.ordered
      const start = firstListItem.start
      const baseIndent = firstListItem.indent
      const items: BlockNode[][] = []

      while (i < lines.length) {
        const marker = matchListMarker(lines[i])
        if (
          !marker ||
          marker.ordered !== ordered ||
          marker.indent < baseIndent ||
          marker.indent > baseIndent + 1
        ) {
          break
        }

        const itemLines: string[] = [marker.content]
        const itemContentIndent = Math.max(marker.contentIndent, baseIndent + 2)
        i++

        let inItemFence: FenceMatch | null = matchFenceOpen(marker.content)

        while (i < lines.length) {
          const nextLine = lines[i]

          if (inItemFence) {
            const dedented = dedentLine(nextLine, itemContentIndent)
            itemLines.push(dedented)
            if (isFenceClose(dedented, inItemFence)) {
              inItemFence = null
            }
            i++
            continue
          }

          if (nextLine.trim() === '') {
            // Look ahead past blank lines to see if the list item continues or another item starts
            let lookahead = i
            while (lookahead < lines.length && lines[lookahead].trim() === '') {
              lookahead++
            }
            if (lookahead >= lines.length) {
              i = lookahead
              break
            }
            const afterBlank = lines[lookahead]
            const afterIndent = countIndent(afterBlank.match(/^[ \t]*/)?.[0] ?? '')
            const afterMarker = matchListMarker(afterBlank)

            // Same-level next item in this list
            if (
              afterMarker &&
              afterMarker.ordered === ordered &&
              afterMarker.indent >= baseIndent &&
              afterMarker.indent <= baseIndent + 1
            ) {
              i = lookahead
              break
            }

            // Indented continuation of this list item
            if (afterIndent >= itemContentIndent) {
              while (i < lookahead) {
                itemLines.push('')
                i++
              }
              continue
            }

            // Otherwise blank line ends the list
            i = lookahead
            break
          }

          const nextIndent = countIndent(nextLine.match(/^[ \t]*/)?.[0] ?? '')
          const nextMarker = matchListMarker(nextLine)

          // Next sibling item or outer list item
          if (nextMarker && nextMarker.indent <= baseIndent + 1) {
            break
          }

          // Indented content belonging to this item (nested lists, code blocks, continuation)
          if (nextIndent > baseIndent) {
            const dedented = dedentLine(nextLine, itemContentIndent)
            const nestedFence = matchFenceOpen(dedented)
            if (nestedFence) {
              inItemFence = nestedFence
            }
            itemLines.push(dedented)
            i++
            continue
          }

          // Stop on block starters at base indent
          if (startsBlock(lines, i)) {
            break
          }

          // Lazy continuation line
          itemLines.push(nextLine.trim())
          i++
        }

        const itemBlocks =
          depth < MAX_NESTING_DEPTH
            ? parseBlocks(itemLines, depth + 1)
            : [{ type: 'paragraph' as const, children: parseInline(itemLines.join('\n')) }]
        items.push(itemBlocks)
      }

      blocks.push({
        type: 'list',
        ordered,
        start,
        items,
      })
      continue
    }

    // 7. Paragraph (collect consecutive non-block lines; preserve single newlines as line breaks)
    const paraLines: string[] = [line]
    i++
    while (i < lines.length && !startsBlock(lines, i)) {
      paraLines.push(lines[i])
      i++
    }

    const children: InlineNode[] = []
    for (let lineIdx = 0; lineIdx < paraLines.length; lineIdx++) {
      let segment = paraLines[lineIdx]
      if (lineIdx < paraLines.length - 1) {
        // Strip standard markdown hard-break suffix (two+ trailing spaces or trailing single backslash)
        if (segment.endsWith('  ')) {
          segment = segment.replace(/ +$/, '')
        } else if (segment.endsWith('\\') && !segment.endsWith('\\\\')) {
          segment = segment.slice(0, -1)
        }
      }
      appendInlineNodes(children, parseInline(segment))
      if (lineIdx < paraLines.length - 1) {
        children.push({ type: 'break' })
      }
    }

    blocks.push({
      type: 'paragraph',
      children,
    })
  }

  return blocks
}

export function parseInline(input: string): InlineNode[] {
  return parseInlineInternal(input, 0, true)
}

function appendText(nodes: InlineNode[], text: string): void {
  if (!text) return
  const last = nodes[nodes.length - 1]
  if (last && last.type === 'text') {
    last.value += text
  } else {
    nodes.push({ type: 'text', value: text })
  }
}

function appendInlineNodes(target: InlineNode[], incoming: InlineNode[]): void {
  for (const node of incoming) {
    if (node.type === 'text') {
      appendText(target, node.value)
    } else {
      target.push(node)
    }
  }
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false
  return /[A-Za-z0-9]/.test(ch)
}

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch)
}

function findClosingBackticks(
  text: string,
  startIndex: number,
  tickCount: number,
): number {
  let i = startIndex
  while (i < text.length) {
    if (text[i] === '`') {
      let run = 0
      while (i + run < text.length && text[i + run] === '`') run++
      if (run === tickCount) {
        return i
      }
      i += run
      continue
    }
    i++
  }
  return -1
}

function findClosingDelimiter(
  text: string,
  startIndex: number,
  delimiter: string,
  requireWordBoundary: boolean,
): number {
  const len = delimiter.length
  const markerChar = delimiter[0]
  let i = startIndex

  while (i <= text.length - len) {
    // Skip escaped characters
    if (text[i] === '\\' && i + 1 < text.length) {
      i += 2
      continue
    }
    // Skip inline code spans so delimiters inside code don't close formatting
    if (text[i] === '`') {
      let tickRun = 0
      while (i + tickRun < text.length && text[i + tickRun] === '`') tickRun++
      const closeTick = findClosingBackticks(text, i + tickRun, tickRun)
      if (closeTick !== -1) {
        i = closeTick + tickRun
        continue
      }
      i += tickRun
      continue
    }

    if (text.startsWith(delimiter, i)) {
      // When closing `**` at a `***` run (e.g. `**bold *italic***`), if the
      // trailing `*` cannot open a new span, keep it inside for the inner `*`.
      if (
        len === 2 &&
        markerChar === '*' &&
        text[i + 2] === '*' &&
        text[i + 3] !== '*' &&
        (text[i + 3] === undefined || isWhitespace(text[i + 3]))
      ) {
        i++
        continue
      }

      const prevChar = i > 0 ? text[i - 1] : undefined
      const nextChar = i + len < text.length ? text[i + len] : undefined
      const validFlanking = !isWhitespace(prevChar)
      const validBoundary = !requireWordBoundary || !isWordChar(nextChar)

      // Avoid matching part of a longer run of the same character when closing `*` inside `**`
      const exactRun =
        len === 1
          ? prevChar !== markerChar && nextChar !== markerChar
          : true

      if (validFlanking && validBoundary && exactRun && i > startIndex) {
        return i
      }
    }
    i++
  }
  return -1
}

interface ParsedLinkMatch {
  labelRaw: string
  urlRaw: string
  endIndex: number
}

function matchLink(text: string, startIndex: number): ParsedLinkMatch | null {
  if (text[startIndex] !== '[') return null

  // Find matching `]` respecting nested brackets, escapes, and inline code
  let i = startIndex + 1
  let bracketDepth = 1
  while (i < text.length && bracketDepth > 0) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i += 2
      continue
    }
    if (text[i] === '`') {
      let tickRun = 0
      while (i + tickRun < text.length && text[i + tickRun] === '`') tickRun++
      const closeTick = findClosingBackticks(text, i + tickRun, tickRun)
      if (closeTick !== -1) {
        i = closeTick + tickRun
        continue
      }
      i += tickRun
      continue
    }
    if (text[i] === '[') {
      bracketDepth++
    } else if (text[i] === ']') {
      bracketDepth--
      if (bracketDepth === 0) break
    }
    i++
  }

  if (bracketDepth !== 0) return null
  const closeBracket = i
  if (text[closeBracket + 1] !== '(') return null

  // Find matching `)` respecting balanced parens, escapes, and optional <url>
  let j = closeBracket + 2
  let parenDepth = 1
  while (j < text.length && parenDepth > 0) {
    if (text[j] === '\\' && j + 1 < text.length) {
      j += 2
      continue
    }
    if (text[j] === '(') {
      parenDepth++
    } else if (text[j] === ')') {
      parenDepth--
      if (parenDepth === 0) break
    }
    j++
  }

  if (parenDepth !== 0) return null

  const labelRaw = text.slice(startIndex + 1, closeBracket)
  const destRaw = text.slice(closeBracket + 2, j).trim()

  // Extract destination URL (handle optional `<url>` and optional `"title"` / `'title'`)
  let urlRaw = destRaw
  if (destRaw.startsWith('<')) {
    const closeAngle = destRaw.indexOf('>')
    if (closeAngle !== -1) {
      urlRaw = destRaw.slice(1, closeAngle)
    }
  } else {
    const titleSplit = /^(\S+)(?:\s+["'][^"']*["'])?$/.exec(destRaw)
    if (titleSplit) {
      urlRaw = titleSplit[1]
    }
  }

  return {
    labelRaw,
    urlRaw,
    endIndex: j + 1,
  }
}

function parseInlineInternal(
  text: string,
  depth: number,
  allowLinks: boolean,
): InlineNode[] {
  if (!text) return []
  if (depth >= MAX_NESTING_DEPTH) {
    return [{ type: 'text', value: text }]
  }

  const nodes: InlineNode[] = []
  let i = 0

  while (i < text.length) {
    const ch = text[i]

    // 1. Backslash escape
    if (ch === '\\' && i + 1 < text.length && ESCAPABLE_CHARS.has(text[i + 1])) {
      appendText(nodes, text[i + 1])
      i += 2
      continue
    }

    // 2. Inline code span (`...` or ``...``)
    if (ch === '`') {
      let tickRun = 0
      while (i + tickRun < text.length && text[i + tickRun] === '`') tickRun++
      const closeIndex = findClosingBackticks(text, i + tickRun, tickRun)
      if (closeIndex !== -1) {
        let codeValue = text.slice(i + tickRun, closeIndex)
        if (
          codeValue.length >= 2 &&
          codeValue.startsWith(' ') &&
          codeValue.endsWith(' ') &&
          codeValue.trim().length > 0
        ) {
          codeValue = codeValue.slice(1, -1)
        }
        nodes.push({ type: 'code', value: codeValue })
        i = closeIndex + tickRun
        continue
      }
      // Unclosed backticks (e.g., mid-stream): emit literally
      appendText(nodes, text.slice(i, i + tickRun))
      i += tickRun
      continue
    }

    // 3. Links: [label](url)
    if (ch === '[' && allowLinks) {
      const link = matchLink(text, i)
      if (link) {
        const safeUrl = sanitizeUrl(link.urlRaw)
        if (safeUrl) {
          const labelNodes = parseInlineInternal(link.labelRaw, depth + 1, false)
          nodes.push({
            type: 'link',
            label: labelNodes.length > 0 ? labelNodes : [{ type: 'text', value: safeUrl }],
            url: safeUrl,
          })
          i = link.endIndex
          continue
        }
        // Unsafe scheme (javascript:, data:, file:, etc.): render as plain text
        appendText(nodes, text.slice(i, link.endIndex))
        i = link.endIndex
        continue
      }
    }

    // 4. Strikethrough: ~~...~~
    if (ch === '~' && text[i + 1] === '~' && !isWhitespace(text[i + 2])) {
      const closeIndex = findClosingDelimiter(text, i + 2, '~~', false)
      if (closeIndex !== -1) {
        const inner = text.slice(i + 2, closeIndex)
        nodes.push({
          type: 'strikethrough',
          children: parseInlineInternal(inner, depth + 1, allowLinks),
        })
        i = closeIndex + 2
        continue
      }
    }

    // 5. Bold + Italic (***...***), Bold (**...**), Italic (*...*)
    if (ch === '*') {
      if (
        text[i + 1] === '*' &&
        text[i + 2] === '*' &&
        !isWhitespace(text[i + 3])
      ) {
        const closeTriple = findClosingDelimiter(text, i + 3, '***', false)
        if (closeTriple !== -1) {
          const inner = text.slice(i + 3, closeTriple)
          nodes.push({
            type: 'strong',
            children: [
              {
                type: 'emphasis',
                children: parseInlineInternal(inner, depth + 1, allowLinks),
              },
            ],
          })
          i = closeTriple + 3
          continue
        }
      }

      if (text[i + 1] === '*' && !isWhitespace(text[i + 2])) {
        const closeBold = findClosingDelimiter(text, i + 2, '**', false)
        if (closeBold !== -1) {
          const inner = text.slice(i + 2, closeBold)
          nodes.push({
            type: 'strong',
            children: parseInlineInternal(inner, depth + 1, allowLinks),
          })
          i = closeBold + 2
          continue
        }
      }

      if (text[i + 1] !== '*' && !isWhitespace(text[i + 1])) {
        const closeItalic = findClosingDelimiter(text, i + 1, '*', false)
        if (closeItalic !== -1) {
          const inner = text.slice(i + 1, closeItalic)
          nodes.push({
            type: 'emphasis',
            children: parseInlineInternal(inner, depth + 1, allowLinks),
          })
          i = closeItalic + 1
          continue
        }
      }
    }

    // 6. Underscore bold (__...__) and italic (_..._) respecting word boundaries
    if (ch === '_' && !isWordChar(i > 0 ? text[i - 1] : undefined)) {
      if (text[i + 1] === '_' && !isWhitespace(text[i + 2])) {
        const closeBold = findClosingDelimiter(text, i + 2, '__', true)
        if (closeBold !== -1) {
          const inner = text.slice(i + 2, closeBold)
          nodes.push({
            type: 'strong',
            children: parseInlineInternal(inner, depth + 1, allowLinks),
          })
          i = closeBold + 2
          continue
        }
      }

      if (text[i + 1] !== '_' && !isWhitespace(text[i + 1])) {
        const closeItalic = findClosingDelimiter(text, i + 1, '_', true)
        if (closeItalic !== -1) {
          const inner = text.slice(i + 1, closeItalic)
          nodes.push({
            type: 'emphasis',
            children: parseInlineInternal(inner, depth + 1, allowLinks),
          })
          i = closeItalic + 1
          continue
        }
      }
    }

    // 7. Plain text character
    appendText(nodes, ch)
    i++
  }

  return nodes
}
