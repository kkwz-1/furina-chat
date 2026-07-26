/**
 * 文本处理工具
 */

/** 清理 LLM JSON 响应：剥离 markdown 代码块标记，并抽取首个 JSON 段。
 *  兼容 ```JSON / ```json 大小写、以及 "好的，这是结果：{...}" 这类带前导散文的情况。 */
export function cleanJsonResponse(text: string): string {
  let s = text.replace(/```(?:json)?\s*/gi, '').trim()
  // 已是 JSON 起始 → 原样返回
  if (s.startsWith('[') || s.startsWith('{')) return s
  // 带前导散文：抽取首个 JSON 段（首个 [/{ 到最后一个 ]/}）
  const start = s.search(/[[{]/)
  if (start === -1) return s
  const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'))
  if (end > start) s = s.slice(start, end + 1)
  return s
}
