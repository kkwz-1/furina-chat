import { useChatStore } from '../../store/chatStore'

export default function ToolAuthorizationDialog() {
  const snapshot = useChatStore(state => state.conversation.snapshot)
  const prompt = snapshot.toolAuthorization
  if (!prompt || prompt.runId !== snapshot.run?.runId) return null
  const respond = async (allowed: boolean) => {
    const result = await window.api.authorizeTool(prompt.requestId, allowed)
    useChatStore.getState().applyConversationResult(result)
  }
  return <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
    <section role="dialog" aria-modal="true" aria-labelledby="terminal-title" className="no-drag w-full max-w-2xl rounded-2xl border border-surface-300 dark:border-surface-700 bg-white dark:bg-surface-900 p-5 text-surface-800 dark:text-surface-200 shadow-xl">
      <h2 id="terminal-title" className="font-medium">允许执行这条 PowerShell 命令？</h2>
      <p className="mt-3 break-all text-xs">工作目录：{prompt.cwd}</p>
      <pre className="my-4 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-100 dark:bg-surface-950 p-3 text-xs">{prompt.command}</pre>
      <p className="text-xs text-surface-500">命令可能访问工作区以外的文件、网络或系统。此确认仅对本次调用有效。</p>
      <div className="mt-5 flex justify-end gap-3">
        <button className="rounded-lg border px-4 py-2 text-sm" onClick={() => { void respond(false) }}>拒绝</button>
        <button className="rounded-lg bg-amber-500 px-4 py-2 text-sm text-white" onClick={() => { void respond(true) }}>允许本次</button>
      </div>
    </section>
  </div>
}
