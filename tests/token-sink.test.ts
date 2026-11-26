import test from 'node:test'
import assert from 'node:assert/strict'
import { createTokenSink } from '../src/main/ai/token-sink'

void test('the shared token sink emits complete sentences and flushes the tail', () => {
  const tokens: string[] = []
  const sentences: string[] = []
  const sink = createTokenSink({
    onToken: (token) => tokens.push(token),
    onSentence: (sentence) => sentences.push(sentence),
  })

  sink.push('第一句')
  sink.push('。第二句')
  sink.push('还没结束')
  assert.equal(sink.finish(), '第一句。第二句还没结束')
  assert.deepEqual(tokens, ['第一句', '。第二句', '还没结束'])
  assert.deepEqual(sentences, ['第一句。', '第二句还没结束'])
})
