/* Runs the actual built host, preloads and renderer with an isolated profile and
 * a local model fixture. Never reads the user's settings or calls a real model. */
import { app, BrowserWindow, dialog } from 'electron'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packaged = process.argv.includes('--packaged')
const resources = join(root, 'dist/win-unpacked/resources')
const appRoot = packaged ? join(resources, 'app.asar') : root
if (packaged) {
  // Exercise the actual archive and bundled helpers with the same Electron version.
  // The test profile and local model remain isolated from the installed app.
  app.setAppPath(appRoot)
  Object.defineProperty(app, 'isPackaged', { value: true })
  Object.defineProperty(process, 'resourcesPath', { value: resources })
}
const profile = mkdtempSync(join(root, '.cache/electron-smoke-'))
const workspace = join(profile, '工作区 with spaces')
mkdirSync(workspace)
writeFileSync(join(workspace, 'AGENTS.md'), 'Smoke workspace rule: use concise verification.', 'utf8')
const smokeSkillDir = join(profile, 'ai-companion/skills/smoke-skill')
mkdirSync(smokeSkillDir, { recursive: true })
writeFileSync(
  join(smokeSkillDir, 'SKILL.md'),
  '---\nname: Smoke Skill\ndescription: Smoke test local skill\n---\nFollow smoke checklist.',
  'utf8',
)
app.setPath('userData', profile)
app.setName(`furina-smoke-${Date.now()}`)
process.argv.push('--smoke-test')
app.commandLine.appendSwitch('disable-gpu')
let modelCalls = 0
const server = createServer((request, response) => {
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    assert.equal(request.headers.authorization, 'Bearer smoke-only-key')
    const input = JSON.parse(body)
    assert.equal(input.model, 'smoke-model')
    modelCalls++
    if (modelCalls === 1) {
      assert.equal(
        JSON.stringify(input.messages).includes('Smoke workspace rule: use concise verification.'),
        true,
        'Expected AGENTS.md workspace context in model system prompt',
      )
    }
    const calls = [
      { name: 'write', arguments: JSON.stringify({ path: '结果.txt', content: 'Pi smoke 中文' }) },
      { name: 'edit', arguments: JSON.stringify({ path: '结果.txt', edits: [{ oldText: '中文', newText: '中文 v2' }] }) },
      { name: 'grep', arguments: JSON.stringify({ pattern: 'Pi smoke', path: '结果.txt' }) },
      { name: 'find', arguments: JSON.stringify({ pattern: '*.txt' }) },
      { name: 'powershell', arguments: JSON.stringify({ command: "Write-Output 'terminal smoke'" }) },
    ]
    const call = calls[modelCalls - 1]
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `smoke_${modelCalls}`, type: 'function', function: call }] }
      : { role: 'assistant', content: '任务完成，文件已写入。' }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const chunk = { id: `response_${modelCalls}`, object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason: null }] }
    response.write(`data: ${JSON.stringify(chunk)}\n\n`)
    response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
})
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const timeout = setTimeout(() => { process.stderr.write('Electron smoke timed out\n'); app.exit(1) }, 60_000)
let main
async function js(source) { return main.webContents.executeJavaScript(source) }
async function screenshot(name) {
  await js('document.getAnimations().filter(animation => animation.effect.getTiming().iterations !== Infinity).forEach(animation => animation.finish())')
  await pause(250)
  await main.webContents.capturePage(undefined, { stayAwake: true })
  await pause(100)
  writeFileSync(join(profile, name), (await main.webContents.capturePage(undefined, { stayAwake: true })).toPNG())
}
async function waitFor(check) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await pause(100) }
  throw new Error('Smoke condition timed out')
}

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] })
  await import(pathToFileURL(join(appRoot, 'out/main/index.mjs')).href)
  if (packaged) assert.equal(process.env.PI_CODING_AGENT_DIR, join(resources, 'pi-tools'))
  await app.whenReady()
  await waitFor(() => {
    main = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
    return main && !main.webContents.isLoading()
  })
  const errors = []
  main.webContents.setBackgroundThrottling(false)
  main.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message) })
  await waitFor(async () => js('Boolean(window.api && document.querySelector("textarea"))'))
  assert.equal(BrowserWindow.getAllWindows().length, 1, 'Mascot and Quick Bar windows must be created lazily on demand')
  const config = { provider: 'custom', baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: 'smoke-model', apiKey: 'smoke-only-key', focusMode: false }
  const settings = await js(`window.api.setSettings(${JSON.stringify(config)})`)
  assert.equal(settings.hasApiKey, true)
  assert.equal(settings.apiKey, undefined)
  assert.equal(settings.focusMode, false)
  assert.equal(settings.workspaceContextEnabled, true)
  assert.deepEqual(settings.enabledSkillIds, [])
  assert.deepEqual(settings.mcpServers, [])
  const localSkills = await js('window.api.listLocalSkills()')
  assert.equal(Array.isArray(localSkills) && localSkills.length === 1, true)
  assert.equal(localSkills[0].id, 'smoke-skill')
  assert.equal(localSkills[0].name, 'Smoke Skill')
  await js('Array.from(document.querySelectorAll("button")).find(button => button.textContent === "陪伴模式").click()')
  await waitFor(async () => (await js('window.api.getSettings()')).focusMode === true)
  await js('Array.from(document.querySelectorAll("button")).find(button => button.textContent === "专注模式").click()')
  await waitFor(async () => (await js('window.api.getSettings()')).focusMode === false)
  await js('window.api.chooseWorkspace().then(workspacePath => window.api.newSession({ workspacePath }))')
  await js('window.api.send("写文件、搜索并运行命令")')
  await waitFor(async () => {
    const snapshot = await js('window.api.getConversationSnapshot()')
    if (!snapshot.run) throw new Error(JSON.stringify(snapshot.failure))
    return Boolean(snapshot.toolAuthorization)
  })
  const writeSnapshot = await js('window.api.getConversationSnapshot()')
  assert.equal(writeSnapshot.toolAuthorization.toolName, 'write')
  assert.equal(writeSnapshot.toolAuthorization.tier, 'session_trustable')
  assert.equal(writeSnapshot.toolAuthorization.trustScope, 'workspace_edit')
  await waitFor(async () => js('Boolean(document.querySelector("[aria-labelledby=tool-authorization-title]"))'))
  await screenshot('approval.png')
  await js('window.api.getConversationSnapshot().then(s => window.api.authorizeTool(s.toolAuthorization.requestId, true, true))')

  // edit/grep/find run without re-prompting; powershell still prompts per-call.
  await waitFor(async () => {
    const snapshot = await js('window.api.getConversationSnapshot()')
    if (!snapshot.run) throw new Error(JSON.stringify(snapshot.failure))
    return snapshot.toolAuthorization?.toolName === 'powershell'
  })
  const psSnapshot = await js('window.api.getConversationSnapshot()')
  assert.equal(psSnapshot.toolAuthorization.tier, 'per_call')
  assert.equal(psSnapshot.trustedScopes?.includes('workspace_edit'), true)
  await waitFor(async () => js('Boolean(document.querySelector("[aria-labelledby=tool-authorization-title]"))'))
  await js('window.api.getConversationSnapshot().then(s => window.api.authorizeTool(s.toolAuthorization.requestId, true))')

  await waitFor(async () => !(await js('window.api.getConversationSnapshot()')).run)
  const snapshot = await js('window.api.getConversationSnapshot()')
  assert.equal(snapshot.failure, null)
  assert.equal(snapshot.trustedScopes?.includes('workspace_edit'), true)
  assert.equal(readFileSync(join(workspace, '结果.txt'), 'utf8'), 'Pi smoke 中文 v2')
  const tools = snapshot.messages.flatMap(message => message.toolCalls ?? [])
  assert.equal(tools.length, 5)
  for (const tool of tools) assert.equal(tool.status, 'done', `${tool.name}: ${tool.result}`)
  assert.equal(tools[4].exitCode, 0)
  const sessionChanges = await js('window.api.listSessionChanges()')
  assert.equal(Array.isArray(sessionChanges) && sessionChanges.length >= 2, true)
  assert.equal(sessionChanges.some(change => change.relativePath === '结果.txt' && change.diff.includes('中文 v2')), true)
  await waitFor(async () => js('document.body.innerText.includes("任务完成")'))
  await js('document.querySelectorAll("details").forEach(element => { element.open = true })')
  await screenshot('result.png')
  await js('Array.from(document.querySelectorAll("button")).find(button => button.textContent === "设置").click()')
  await waitFor(async () => js('Boolean(document.querySelector("input[list=pi-models]"))'))
  await waitFor(async () => js('document.body.innerText.includes("扩展与工作区上下文") && document.body.innerText.includes("Smoke Skill")'))
  await screenshot('settings.png')

  // Exercise lazy Quick Bar creation, clean render, and hide.
  await js('window.api.toggleQuickBar()')
  let quickbar
  await waitFor(() => {
    quickbar = BrowserWindow.getAllWindows().find(window => window !== main && !window.isDestroyed())
    return Boolean(quickbar)
  })
  quickbar.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(`quickbar: ${message}`) })
  await waitFor(() => !quickbar.webContents.isLoading())
  await waitFor(() => quickbar.webContents.executeJavaScript('Boolean(window.quickbarApi && document.querySelector("textarea"))'))
  await js('window.api.hideQuickBar()')
  await waitFor(() => !quickbar.isVisible())

  assert.equal(errors.length, 0, errors.join('\n'))
  assert.equal(readFileSync(join(profile, 'ai-companion/settings.json'), 'utf8').includes('smoke-only-key'), false)
  process.stdout.write(`Electron smoke passed (${packaged ? 'packaged archive' : 'development build'}): ${modelCalls} model requests, ${tools.length} tools, tiered approvals + edit snapshots, encrypted keys, unified session + focusMode toggle, lazy mascot + quickbar.\nScreenshots: ${profile}\n`)
}
run().then(() => { clearTimeout(timeout); server.close(); app.quit() }, error => {
  process.stderr.write(`${error.stack}\n`); clearTimeout(timeout); server.close(); app.exit(1)
})
