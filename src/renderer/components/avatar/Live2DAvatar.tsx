import React, { useEffect, useRef, useCallback } from 'react'
import type { Expression } from '../../../shared/types'

interface Live2DAvatarProps {
  expression: Expression
  isStreaming: boolean
  trackMouse?: boolean
  audioAnalyser?: AnalyserNode | null
}

// 模型布局参数——参考 open-yachiyo DEFAULT_LAYOUT_CONFIG
const LAYOUT = {
  targetWidthRatio: 0.94,
  targetHeightRatio: 0.985,
  anchorXRatio: 0.5,
  anchorYRatio: 1,
  pivotXRatio: 0.5,
  pivotYRatio: 1,
  minVisibleRatioX: 0.2,
  minVisibleRatioY: 0.1,
}

// 模型表达式文件前缀 → app Expression 的映射
const EXPRESSION_MAP: Partial<Record<Expression, string>> = {
  happy: '星星',
  blush: '小脸红',
  confused: '汗',
  thinking: '大聪明',
  surprised: '生气',
}

// 嘴巴动画参数
const MOUTH_SEQUENCE = [0.05, 0.25, 0.55, 0.3, 0.7, 0.15]
const MOUTH_INTERVAL_MS = 80
const MODEL_PATH = './model/芙宁娜.model3.json'

// 鼠标视线跟随参数
const MOUSE_TRACK_INTERVAL_MS = 50
const LERP_FACTOR = 0.12 // 平滑插值系数（越小越慢越自然）

// 扩展 PIXI.live2d 类型（由 pixi-live2d-display 注入到 window.PIXI）
interface Live2DModelInstance {
  x: number
  y: number
  scale: { set: (value: number) => void }
  pivot?: { set: (x: number, y: number) => void }
  expression?: (name: string) => void
  motion?: (group: string, index?: number) => void
  resetExpression?: () => void
  getLocalBounds?: () => { x: number; y: number; width: number; height: number }
  internalModel?: {
    coreModel?: {
      setParameterValueById: (id: string, value: number) => void
      getParameterValueById?: (id: string) => number
    }
    renderer?: {
      setClippingMaskBufferSize: (size: number) => void
    }
    motionManager?: {
      expressionManager?: {
        resetExpression?: () => void
      }
    }
  }
  update?: (delta: number) => void
  destroy?: () => void
}

/** window.PIXI 的全局类型（pixi.min.js + cubism4.js 注入） */
interface PIXIGlobal {
  Application: new (options?: Record<string, unknown>) => PIXIApplication
  live2d?: {
    Live2DModel: {
      from: (url: string) => Promise<Live2DModelInstance>
    }
  }
  Live2DModel?: {
    from: (url: string) => Promise<Live2DModelInstance>
  }
}

interface PIXIApplication {
  canvas?: HTMLCanvasElement
  view?: HTMLCanvasElement
  stage: { addChild: (child: Live2DModelInstance) => void }
  renderer?: { resize: (w: number, h: number) => void }
  init?: (options: Record<string, unknown>) => Promise<void>
  destroy: (removeView?: boolean, options?: Record<string, unknown>) => void
}

const Live2DAvatar: React.FC<Live2DAvatarProps> = ({ expression, isStreaming, trackMouse = false, audioAnalyser }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const pixiAppRef = useRef<PIXIApplication | null>(null)
  const modelRef = useRef<Live2DModelInstance | null>(null)
  const mouthTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const idleMotionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const mouseTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioRafRef = useRef<number>(0)
  const mousePosRef = useRef({ x: 0.5, y: 0.5 })
  const currentLookRef = useRef({ x: 0, y: 0, eyeX: 0, eyeY: 0 })

  // 获取 Live2DModel 构造函数
  const getLive2DModel = useCallback((): {
    from: (url: string) => Promise<Live2DModelInstance>
  } | null => {
    // pixi-live2d-display 通过 window.PIXI.live2d.Live2DModel 暴露
    const PIXI = (window as any).PIXI as PIXIGlobal | undefined
    return PIXI?.live2d?.Live2DModel ?? null
  }, [])

  // 切换表情
  const applyExpression = useCallback((expr: Expression) => {
    const model = modelRef.current
    if (!model) return

    try {
      if (expr === 'idle' || expr === 'talking') {
        if (typeof model.resetExpression === 'function') {
          model.resetExpression()
        } else {
          const expMgr = model.internalModel?.motionManager?.expressionManager
          if (expMgr && typeof expMgr.resetExpression === 'function') {
            expMgr.resetExpression()
          }
        }
      } else {
        const expName = EXPRESSION_MAP[expr]
        if (expName && typeof model.expression === 'function') {
          model.expression(expName)
        }
      }
    } catch (err) {
      console.warn('[Live2D] Expression error:', err)
    }
  }, [])

  // 开始嘴巴动画
  const startMouthAnimation = useCallback(() => {
    if (mouthTimerRef.current) return
    const model = modelRef.current
    if (!model) return

    const coreModel = model.internalModel?.coreModel
    if (!coreModel) return

    let phase = 0
    mouthTimerRef.current = setInterval(() => {
      phase = (phase + 1) % MOUTH_SEQUENCE.length
      try {
        coreModel.setParameterValueById('ParamMouthOpenY', MOUTH_SEQUENCE[phase])
        coreModel.setParameterValueById('ParamMouthForm', MOUTH_SEQUENCE[phase] * 0.6)
      } catch { /* ignore */ }
    }, MOUTH_INTERVAL_MS)
  }, [])

  // 停止嘴巴动画
  const stopMouthAnimation = useCallback(() => {
    if (mouthTimerRef.current) {
      clearInterval(mouthTimerRef.current)
      mouthTimerRef.current = null
    }
    const model = modelRef.current
    if (!model) return
    const coreModel = model.internalModel?.coreModel
    if (!coreModel) return
    try {
      coreModel.setParameterValueById('ParamMouthOpenY', 0)
      coreModel.setParameterValueById('ParamMouthForm', 0)
    } catch { /* ignore */ }
  }, [])

  // 表情变化时应用
  useEffect(() => {
    applyExpression(expression)
  }, [expression, applyExpression])

  // streaming 状态变化 → 嘴巴仅在音频播放时张开
  useEffect(() => {
    if (!audioAnalyser) {
      stopMouthAnimation()
    }
    return () => stopMouthAnimation()
  }, [audioAnalyser, stopMouthAnimation])

  // === 音频驱动的嘴型动画（替换固定序列） ===
  useEffect(() => {
    const analyser = audioAnalyser
    if (!analyser) {
      // 无音频时确保嘴闭合
      if (!isStreaming) {
        const coreModel = modelRef.current?.internalModel?.coreModel
        if (coreModel) {
          try {
            coreModel.setParameterValueById('ParamMouthOpenY', 0)
            coreModel.setParameterValueById('ParamMouthForm', 0)
          } catch { /* ignore */ }
        }
      }
      return
    }

    // 停掉固定序列动画
    if (mouthTimerRef.current) {
      clearInterval(mouthTimerRef.current)
      mouthTimerRef.current = null
    }

    const bufferLength = analyser.frequencyBinCount
    const dataArray = new Uint8Array(bufferLength)

    const tick = () => {
      const coreModel = modelRef.current?.internalModel?.coreModel
      if (!coreModel) {
        audioRafRef.current = requestAnimationFrame(tick)
        return
      }

      analyser.getByteTimeDomainData(dataArray)

      // 计算 RMS 振幅
      let sum = 0
      for (let i = 0; i < bufferLength; i++) {
        const normalized = (dataArray[i] - 128) / 128
        sum += normalized * normalized
      }
      const rms = Math.sqrt(sum / bufferLength)
      const mouthOpen = Math.min(1, rms * 3.5)

      try {
        coreModel.setParameterValueById('ParamMouthOpenY', mouthOpen)
        coreModel.setParameterValueById('ParamMouthForm', mouthOpen * 0.6)
      } catch { /* ignore */ }

      audioRafRef.current = requestAnimationFrame(tick)
    }

    audioRafRef.current = requestAnimationFrame(tick)

    return () => {
      if (audioRafRef.current) {
        cancelAnimationFrame(audioRafRef.current)
        audioRafRef.current = 0
      }
    }
  }, [audioAnalyser, isStreaming])

  // === 鼠标视线跟随 ===
  useEffect(() => {
    if (!trackMouse) return

    const handleMouseMove = (e: MouseEvent) => {
      const w = window.innerWidth
      const h = window.innerHeight
      mousePosRef.current = {
        x: w > 0 ? e.clientX / w : 0.5,
        y: h > 0 ? e.clientY / h : 0.5,
      }
    }

    document.addEventListener('mousemove', handleMouseMove)

    // 定时将鼠标位置平滑映射到 Live2D 参数
    mouseTimerRef.current = setInterval(() => {
      const coreModel = modelRef.current?.internalModel?.coreModel
      if (!coreModel) return

      // 目标值：鼠标在窗口中的归一化位置 [0,1] → 映射到参数范围
      const mx = mousePosRef.current.x
      const my = mousePosRef.current.y

      // 头部旋转 X: -15° ~ 15°（鼠标左右）
      const targetAngleX = (mx - 0.5) * 30
      // 头部旋转 Y: -8° ~ 5°（鼠标上下，向上看多一点因为角色通常稍低头）
      const targetAngleY = (0.5 - my) * 13 - 3
      // 眼球 X: -1 ~ 1
      const targetEyeX = (mx - 0.5) * 2
      // 眼球 Y: -0.8 ~ 0.8
      const targetEyeY = (0.5 - my) * 1.6

      // 平滑插值
      const c = currentLookRef.current
      c.x += (targetAngleX - c.x) * LERP_FACTOR
      c.y += (targetAngleY - c.y) * LERP_FACTOR
      c.eyeX += (targetEyeX - c.eyeX) * LERP_FACTOR
      c.eyeY += (targetEyeY - c.eyeY) * LERP_FACTOR

      try {
        coreModel.setParameterValueById('ParamAngleX', c.x)
        coreModel.setParameterValueById('ParamAngleY', c.y)
        coreModel.setParameterValueById('ParamEyeBallX', c.eyeX)
        coreModel.setParameterValueById('ParamEyeBallY', c.eyeY)
        // 轻微身体跟随
        coreModel.setParameterValueById('ParamBodyAngleX', c.x * 0.3)
      } catch { /* ignore */ }
    }, MOUSE_TRACK_INTERVAL_MS)

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      if (mouseTimerRef.current) {
        clearInterval(mouseTimerRef.current)
        mouseTimerRef.current = null
      }
    }
  }, [trackMouse])

  // 初始化 PIXI 并加载模型
  useEffect(() => {
    const PIXI = (window as any).PIXI
    if (!PIXI) {
      console.error('[Live2D] PIXI is not available — check pixi.min.js script tag')
      return
    }

    const container = containerRef.current
    if (!container) return
    const host = container
    const getStageSize = () => ({
      width: Math.max(1, window.innerWidth || 800),
      height: Math.max(1, window.innerHeight || 1080),
    })

    let destroyed = false
    let removeResizeListener: (() => void) | null = null
    let layoutRaf = 0  // rAF 去抖，参考 open-yachiyo scheduleAdaptiveLayout
    const layoutTimers: ReturnType<typeof setTimeout>[] = []  // 跟踪定时器以便清理

    async function init() {
      const Live2DModel = getLive2DModel()
      if (!Live2DModel || typeof Live2DModel.from !== 'function') {
        console.error('[Live2D] Live2DModel not available — check cubism4.min.js script tag')
        return
      }

      const initialSize = getStageSize()
      const supportsAsyncInit = typeof PIXI.Application?.prototype?.init === 'function'

      const rendererOpts = {
        transparent: true,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(2, window.devicePixelRatio || 1),
        powerPreference: 'high-performance',
        width: initialSize.width,
        height: initialSize.height,
      }

      const app = supportsAsyncInit
        ? new PIXI.Application()
        : new PIXI.Application(rendererOpts)

      if (typeof app.init === 'function') {
        await app.init({ ...rendererOpts, backgroundAlpha: 0 })
      }

      if (destroyed) { app.destroy(true, { children: true }); return }

      pixiAppRef.current = app
      const canvas = app.canvas || app.view
      if (canvas) {
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        host.appendChild(canvas)
      }
      app.renderer?.resize?.(initialSize.width, initialSize.height)

      try {
        const modelUrl = new URL(MODEL_PATH, window.location.href).toString()
        console.log('[Live2D] Loading model:', modelUrl)
        const model: Live2DModelInstance = await Live2DModel.from(modelUrl)
        if (destroyed) { model.destroy?.(); return }

        modelRef.current = model

        try {
          const r = model.internalModel?.renderer
          if (r && typeof r.setClippingMaskBufferSize === 'function') {
            r.setClippingMaskBufferSize(2048)
          }
        } catch { /* ignore */ }

        app.stage.addChild(model)
        console.log('[Live2D] Model loaded')

        // === 模型布局——参考 open-yachiyo computeModelLayout ===
        const applyLayout = (size?: { width: number; height: number }) => {
          if (destroyed) return
          const m = modelRef.current || model
          if (!m) return
          const bounds = m.getLocalBounds?.()
          if (!bounds || bounds.width <= 0 || bounds.height <= 0) return

          const { width: stageW, height: stageH } = size || getStageSize()
          if (stageW <= 0 || stageH <= 0) return

          const fitScale = Math.min(
            (stageW * LAYOUT.targetWidthRatio) / bounds.width,
            (stageH * LAYOUT.targetHeightRatio) / bounds.height,
          )

          const pivotX = bounds.x + bounds.width * LAYOUT.pivotXRatio
          const pivotY = bounds.y + bounds.height * LAYOUT.pivotYRatio
          if (typeof m.pivot?.set === 'function') {
            m.pivot.set(pivotX, pivotY)
          }

          const stageCX = stageW * LAYOUT.anchorXRatio
          const stageCY = stageH * LAYOUT.anchorYRatio

          const scaledW = bounds.width * fitScale
          const scaledH = bounds.height * fitScale
          const leftOffset = (bounds.x - pivotX) * fitScale
          const topOffset = (bounds.y - pivotY) * fitScale

          const minVW = scaledW * LAYOUT.minVisibleRatioX
          const minVH = scaledH * LAYOUT.minVisibleRatioY
          const maxX = stageW - minVW - leftOffset
          const minX = minVW - (leftOffset + scaledW)
          const maxY = stageH - minVH - topOffset
          const minY = minVH - (topOffset + scaledH)

          const posX = Math.max(minX, Math.min(maxX, stageCX))
          const posY = Math.max(minY, Math.min(maxY, stageCY))

          m.scale.set(fitScale)
          m.x = posX
          m.y = posY
        }

        // rAF 去抖——参考 open-yachiyo scheduleAdaptiveLayout
        // 核心防频闪策略：缩放拖拽中 (__mascotResizing) 跳过 renderer.resize()，避免 WebGL 缓冲区重分配闪烁。
        // canvas CSS 尺寸手动跟随窗口，浏览器 GPU 将渲染缓冲区平滑缩放至窗口大小。
        // 释放时一次性 resize + layout，单帧重分配不可察觉。
        const scheduleLayout = () => {
          if (layoutRaf) return
          layoutRaf = requestAnimationFrame(() => {
            layoutRaf = 0
            const isResizing = !!window.__mascotResizing
            const canvas = app.canvas || app.view
            if (!isResizing) {
              const { width, height } = getStageSize()
              if (width > 0 && height > 0 && app.renderer) {
                app.renderer.resize(width, height)
              }
              applyLayout()
            } else if (canvas) {
              // 缩放中：不 resize 渲染器，但 canvas CSS 必须跟随窗口尺寸
              const w = window.innerWidth
              const h = window.innerHeight
              if (w > 0 && h > 0 && canvas.style.width !== w + 'px') {
                canvas.style.width = w + 'px'
                canvas.style.height = h + 'px'
              }
            }
          })
        }

        layoutTimers.push(
          setTimeout(applyLayout, 200),
          setTimeout(applyLayout, 600),
          setTimeout(applyLayout, 1500),
        )

        try {
          if (typeof model.motion === 'function') {
            model.motion('待机动画', 0)
            idleMotionTimerRef.current = setInterval(() => {
              if (destroyed || document.hidden) return
              try { model.motion?.('待机动画', 0) } catch { /* ignore */ }
            }, 15000)
          }
        } catch { /* ignore */ }

        window.addEventListener('resize', scheduleLayout, { passive: true })
        removeResizeListener = () => window.removeEventListener('resize', scheduleLayout)
        scheduleLayout()
      } catch (err) {
        console.error('[Live2D] Model load failed:', err)
      }
    }

    init()

    return () => {
      destroyed = true
      removeResizeListener?.()
      if (layoutRaf) { cancelAnimationFrame(layoutRaf); layoutRaf = 0 }
      layoutTimers.forEach((id) => clearTimeout(id)); layoutTimers.length = 0
      if (idleMotionTimerRef.current) { clearInterval(idleMotionTimerRef.current); idleMotionTimerRef.current = null }
      stopMouthAnimation()
      if (mouseTimerRef.current) { clearInterval(mouseTimerRef.current); mouseTimerRef.current = null }
      if (audioRafRef.current) { cancelAnimationFrame(audioRafRef.current); audioRafRef.current = 0 }
      if (pixiAppRef.current) {
        try { pixiAppRef.current.destroy(true, { children: true }) } catch { /* ignore */ }
        pixiAppRef.current = null
      }
      modelRef.current = null
    }
  }, [])

  return (
    <div
      ref={containerRef}
      className="w-full h-full"
      style={{ overflow: 'hidden' }}
    />
  )
}

export default React.memo(Live2DAvatar)
