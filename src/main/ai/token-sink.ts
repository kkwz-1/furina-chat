export interface TokenSink {
  push(token: string): void
  finish(): string
  readonly text: string
}

export interface TokenSinkOptions {
  onToken(token: string): void
  onSentence?(sentence: string): void
}

const SENTENCE_END = /[。！？!?；;\n]/

export function createTokenSink(options: TokenSinkOptions): TokenSink {
  let fullText = ''
  let sentenceBuffer = ''

  const flushCompleteSentences = (): void => {
    if (!options.onSentence) return
    let start = 0
    for (let index = 0; index < sentenceBuffer.length; index += 1) {
      if (!SENTENCE_END.test(sentenceBuffer[index])) continue
      const sentence = sentenceBuffer.slice(start, index + 1).trim()
      if (sentence) options.onSentence(sentence)
      start = index + 1
    }
    sentenceBuffer = sentenceBuffer.slice(start)
  }

  return {
    push(token: string): void {
      if (!token) return
      fullText += token
      sentenceBuffer += token
      options.onToken(token)
      flushCompleteSentences()
    },
    finish(): string {
      const remaining = sentenceBuffer.trim()
      if (remaining && options.onSentence) options.onSentence(remaining)
      sentenceBuffer = ''
      return fullText
    },
    get text(): string {
      return fullText
    },
  }
}
