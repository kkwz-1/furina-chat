import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseInline,
  parseMarkdown,
  sanitizeUrl,
  type BlockNode,
  type InlineNode,
} from '../src/renderer/components/chat/markdown'

void test('handles empty, whitespace, and CRLF input cleanly', () => {
  assert.deepEqual(parseMarkdown(''), [])
  assert.deepEqual(parseMarkdown('   \n\t\r\n  '), [])

  const blocks = parseMarkdown('第一行\r\n第二行\r\n\r\n第二段')
  assert.deepEqual(blocks, [
    {
      type: 'paragraph',
      children: [
        { type: 'text', value: '第一行' },
        { type: 'break' },
        { type: 'text', value: '第二行' },
      ],
    },
    {
      type: 'paragraph',
      children: [{ type: 'text', value: '第二段' }],
    },
  ])
})

void test('parses headings h1 through h6 and ignores invalid heading syntax', () => {
  const md = [
    '# Heading 1',
    '## Heading 2 ##',
    '### Heading **bold** `code`',
    '#### H4',
    '##### H5',
    '###### H6',
    '####### Not H7',
    '#NoSpace',
  ].join('\n')

  const blocks = parseMarkdown(md)
  assert.equal(blocks.length, 7)

  assert.deepEqual(blocks[0], {
    type: 'heading',
    level: 1,
    children: [{ type: 'text', value: 'Heading 1' }],
  })
  assert.deepEqual(blocks[1], {
    type: 'heading',
    level: 2,
    children: [{ type: 'text', value: 'Heading 2' }],
  })
  assert.deepEqual(blocks[2], {
    type: 'heading',
    level: 3,
    children: [
      { type: 'text', value: 'Heading ' },
      { type: 'strong', children: [{ type: 'text', value: 'bold' }] },
      { type: 'text', value: ' ' },
      { type: 'code', value: 'code' },
    ],
  })
  assert.equal(blocks[3].type === 'heading' && blocks[3].level, 4)
  assert.equal(blocks[4].type === 'heading' && blocks[4].level, 5)
  assert.equal(blocks[5].type === 'heading' && blocks[5].level, 6)
  assert.deepEqual(blocks[6], {
    type: 'paragraph',
    children: [
      { type: 'text', value: '####### Not H7' },
      { type: 'break' },
      { type: 'text', value: '#NoSpace' },
    ],
  })
})

void test('parses fenced code blocks with languages, nested fences, and tilde fences', () => {
  const md = [
    '```ts title="demo.ts"',
    'const x = 1',
    '',
    '  console.log(x)',
    '```',
    '',
    '~~~~powershell',
    'Get-ChildItem',
    '~~~~',
    '',
    '````markdown',
    '```js',
    'alert(1)',
    '```',
    '````',
    '',
    '```inline code```',
  ].join('\n')

  const blocks = parseMarkdown(md)
  assert.deepEqual(blocks, [
    {
      type: 'code',
      language: 'ts',
      value: 'const x = 1\n\n  console.log(x)',
      closed: true,
    },
    {
      type: 'code',
      language: 'powershell',
      value: 'Get-ChildItem',
      closed: true,
    },
    {
      type: 'code',
      language: 'markdown',
      value: '```js\nalert(1)\n```',
      closed: true,
    },
    {
      type: 'paragraph',
      children: [{ type: 'code', value: 'inline code' }],
    },
  ])
})

void test('gracefully parses unclosed fenced code blocks while streaming', () => {
  const partial1 = parseMarkdown('```')
  assert.deepEqual(partial1, [
    { type: 'code', language: '', value: '', closed: false },
  ])

  const partial2 = parseMarkdown('```ts\n')
  assert.deepEqual(partial2, [
    { type: 'code', language: 'ts', value: '', closed: false },
  ])

  const partial3 = parseMarkdown('示例：\n```powershell\nGet-Process | Select-Object -First 3')
  assert.deepEqual(partial3, [
    { type: 'paragraph', children: [{ type: 'text', value: '示例：' }] },
    {
      type: 'code',
      language: 'powershell',
      value: 'Get-Process | Select-Object -First 3',
      closed: false,
    },
  ])
})

void test('parses horizontal rules without confusing them with lists', () => {
  const md = ['---', '', '***', '', '___', '', '- - -', '', '* * *'].join('\n')
  const blocks = parseMarkdown(md)
  assert.deepEqual(blocks, [
    { type: 'hr' },
    { type: 'hr' },
    { type: 'hr' },
    { type: 'hr' },
    { type: 'hr' },
  ])
})

void test('parses blockquotes including nested blockquotes and inner blocks', () => {
  const md = [
    '> ## 引用标题',
    '>',
    '> 第一段引用，含 **加粗**',
    '> > 嵌套引用',
    '>',
    '> - 引用内列表',
  ].join('\n')

  const blocks = parseMarkdown(md)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'blockquote')

  const inner = blocks[0].blocks
  assert.equal(inner.length, 4)
  assert.equal(inner[0].type, 'heading')
  assert.equal(inner[1].type, 'paragraph')
  assert.equal(inner[2].type, 'blockquote')
  assert.equal(inner[3].type, 'list')
})

void test('parses unordered lists (-, *, +), ordered lists, nested lists, and code in items', () => {
  const md = [
    '- alpha',
    '* beta',
    '+ gamma',
    '  - nested 1',
    '  - nested 2',
    '',
    '3. third step',
    '4. fourth step',
    '   ```sh',
    '   echo ok',
    '   ```',
  ].join('\n')

  const blocks = parseMarkdown(md)
  assert.equal(blocks.length, 2)

  const ul = blocks[0]
  assert.equal(ul.type, 'list')
  assert.equal(ul.ordered, false)
  assert.equal(ul.items.length, 3)
  assert.deepEqual(ul.items[0], [
    { type: 'paragraph', children: [{ type: 'text', value: 'alpha' }] },
  ])
  assert.deepEqual(ul.items[1], [
    { type: 'paragraph', children: [{ type: 'text', value: 'beta' }] },
  ])
  assert.equal(ul.items[2].length, 2)
  assert.equal(ul.items[2][1].type, 'list')
  assert.equal(ul.items[2][1].items.length, 2)

  const ol = blocks[1]
  assert.equal(ol.type, 'list')
  assert.equal(ol.ordered, true)
  assert.equal(ol.start, 3)
  assert.equal(ol.items.length, 2)
  assert.equal(ol.items[1].length, 2)
  assert.deepEqual(ol.items[1][1], {
    type: 'code',
    language: 'sh',
    value: 'echo ok',
    closed: true,
  })
})

void test('parses GFM tables with alignments, inline formatting, escaped pipes, and code pipes', () => {
  const md = [
    '| Name | Status | Score | Notes |',
    '| :--- | :---: | ---: | --- |',
    '| **Parser** | `ok|pass` | 100 | a \\| b |',
    '| [Docs](https://example.com/docs) | ~~old~~ | 95 |',
  ].join('\n')

  const blocks = parseMarkdown(md)
  assert.equal(blocks.length, 1)
  const table = blocks[0]
  assert.equal(table.type, 'table')
  assert.deepEqual(table.alignments, ['left', 'center', 'right', null])
  assert.equal(table.headers.length, 4)
  assert.equal(table.rows.length, 2)

  assert.deepEqual(table.rows[0][0], [
    { type: 'strong', children: [{ type: 'text', value: 'Parser' }] },
  ])
  assert.deepEqual(table.rows[0][1], [{ type: 'code', value: 'ok|pass' }])
  assert.deepEqual(table.rows[0][3], [{ type: 'text', value: 'a | b' }])

  // Short row is padded to header column count
  assert.equal(table.rows[1].length, 4)
  assert.deepEqual(table.rows[1][0], [
    {
      type: 'link',
      label: [{ type: 'text', value: 'Docs' }],
      url: 'https://example.com/docs',
    },
  ])
  assert.deepEqual(table.rows[1][1], [
    { type: 'strikethrough', children: [{ type: 'text', value: 'old' }] },
  ])
  assert.deepEqual(table.rows[1][3], [])
})

void test('parses GFM tables without outer pipes and rejects non-table lines', () => {
  const tableBlocks = parseMarkdown('Col A | Col B\n--- | ---\n1 | 2')
  assert.equal(tableBlocks.length, 1)
  assert.equal(tableBlocks[0].type, 'table')
  assert.equal(tableBlocks[0].rows.length, 1)

  const mismatched = parseMarkdown('| A | B |\n| --- | --- | --- |\n| 1 | 2 |')
  assert.equal(mismatched[0].type, 'paragraph')

  const paraThenHr = parseMarkdown('hello\n---')
  assert.deepEqual(
    paraThenHr.map((b: BlockNode) => b.type),
    ['paragraph', 'hr'],
  )
})

void test('parses inline bold, italic, strikethrough, inline code, nesting, and escapes', () => {
  const nodes = parseInline(
    '**bold** *italic* ***both*** ~~gone~~ `**code**` ``a ` b`` \\*lit\\*',
  )
  assert.deepEqual(nodes, [
    { type: 'strong', children: [{ type: 'text', value: 'bold' }] },
    { type: 'text', value: ' ' },
    { type: 'emphasis', children: [{ type: 'text', value: 'italic' }] },
    { type: 'text', value: ' ' },
    {
      type: 'strong',
      children: [
        { type: 'emphasis', children: [{ type: 'text', value: 'both' }] },
      ],
    },
    { type: 'text', value: ' ' },
    { type: 'strikethrough', children: [{ type: 'text', value: 'gone' }] },
    { type: 'text', value: ' ' },
    { type: 'code', value: '**code**' },
    { type: 'text', value: ' ' },
    { type: 'code', value: 'a ` b' },
    { type: 'text', value: ' *lit*' },
  ])

  // Nested bold + italic combinations
  assert.deepEqual(parseInline('**bold with *italic***'), [
    {
      type: 'strong',
      children: [
        { type: 'text', value: 'bold with ' },
        { type: 'emphasis', children: [{ type: 'text', value: 'italic' }] },
      ],
    },
  ])

  // Intraword underscores, spaced math, and unclosed streaming syntax stay plain text
  assert.deepEqual(parseInline('my_snake_case and 2 * 3 * 4 and **unclosed'), [
    { type: 'text', value: 'my_snake_case and 2 * 3 * 4 and **unclosed' },
  ])
})

void test('parses safe http/https links including balanced parens and formatted labels', () => {
  const nodes = parseInline(
    'See [**MDN**](https://developer.mozilla.org/en-US/docs/Web/JavaScript) and [Wiki](https://en.wikipedia.org/wiki/Markdown_(markup)) and [Local](http://localhost:3000/test?x=1#top)',
  )

  const links = nodes.filter(
    (node): node is Extract<InlineNode, { type: 'link' }> => node.type === 'link',
  )
  assert.equal(links.length, 3)
  assert.deepEqual(links[0], {
    type: 'link',
    label: [{ type: 'strong', children: [{ type: 'text', value: 'MDN' }] }],
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript',
  })
  assert.deepEqual(links[1], {
    type: 'link',
    label: [{ type: 'text', value: 'Wiki' }],
    url: 'https://en.wikipedia.org/wiki/Markdown_(markup)',
  })
  assert.deepEqual(links[2], {
    type: 'link',
    label: [{ type: 'text', value: 'Local' }],
    url: 'http://localhost:3000/test?x=1#top',
  })
})

void test('rejects unsafe URL schemes and renders them as plain text', () => {
  const unsafeUrls = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///C:/Windows/System32/cmd.exe',
    'vbscript:msgbox(1)',
    'blob:https://example.com/uuid',
    'ftp://example.com/archive.zip',
    '//evil.example/payload',
    '/relative/path',
    '',
  ]

  for (const url of unsafeUrls) {
    assert.equal(sanitizeUrl(url), null, `expected unsafe URL to be rejected: ${url}`)
  }

  assert.equal(sanitizeUrl('https://example.com/a'), 'https://example.com/a')
  assert.equal(sanitizeUrl('http://example.com/a'), 'http://example.com/a')

  const md = [
    '[xss](javascript:alert(1))',
    '[data](data:text/html,<svg/onload=alert(1)>)',
    '[local](file:///etc/passwd)',
    '[ok](https://example.com/safe)',
  ].join(' ')

  const nodes = parseInline(md)
  const links = nodes.filter(
    (node): node is Extract<InlineNode, { type: 'link' }> => node.type === 'link',
  )
  assert.equal(links.length, 1)
  assert.equal(links[0].url, 'https://example.com/safe')

  const plainText = nodes
    .filter((node): node is Extract<InlineNode, { type: 'text' }> => node.type === 'text')
    .map((node) => node.value)
    .join('')
  assert.ok(plainText.includes('[xss](javascript:alert(1))'))
  assert.ok(plainText.includes('[data](data:text/html,<svg/onload=alert(1)>)'))
  assert.ok(plainText.includes('[local](file:///etc/passwd)'))
})

void test('handles deeply nested markdown without overflowing the call stack', () => {
  const deepQuote = `${'> '.repeat(40)}deep`
  const blocks = parseMarkdown(deepQuote)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'blockquote')
})
