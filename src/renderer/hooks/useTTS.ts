import { useState, useRef, useEffect, useCallback } from 'react'

interface UseTTSReturn {
  isPlaying: boolean
  analyserNode: AnalyserNode | null
  stopAudio: () => void
}

/**
 * TTS 音频播放 + 嘴型同步 Hook
 *
 * 监听 CHAT_AUDIO IPC 事件（逐句 WAV 块），使用 Web Audio API 顺序播放。
 * 每句播完后自动播下一句，句间 AnalyserNode 短暂归零（自然停顿）。
 *
 * 复用：主窗口 Avatar 和桌面精灵窗口各调用一次。
 * 主窗口 muted=true（仅嘴型），精灵窗口 muted=false（出声+嘴型）。
 */
export function useTTS(muted = false): UseTTSReturn {
  const [isPlaying, setIsPlaying] = useState(false)
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null)

  const audioContextRef = useRef<AudioContext | null>(null)
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)

  // 音频队列：逐句 WAV 块
  const audioQueueRef = useRef<Uint8Array[]>([])
  const isPlayingRef = useRef(false)
  const doneReceivedRef = useRef(false)

  const updateAnalyser = useCallback((node: AnalyserNode | null) => {
    analyserRef.current = node
    setAnalyserNode(node)
  }, [])

  // 懒初始化 AudioContext
  const getAudioContext = useCallback((): AudioContext | null => {
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      try {
        audioContextRef.current = new AudioContext()
      } catch {
        return null
      }
    }
    return audioContextRef.current
  }, [])

  const stopAudio = useCallback(() => {
    audioQueueRef.current = []
    doneReceivedRef.current = false
    if (sourceRef.current) {
      try {
        sourceRef.current.stop()
        sourceRef.current.disconnect()
      } catch {
        // 已自然结束或尚未启动
      }
      sourceRef.current = null
    }
    isPlayingRef.current = false
    updateAnalyser(null)
    setIsPlaying(false)
  }, [updateAnalyser])

  // 从队列取下一句播放
  const playNextInQueue = useCallback(async () => {
    const queue = audioQueueRef.current
    if (queue.length === 0) {
      isPlayingRef.current = false
      updateAnalyser(null)
      setIsPlaying(false)
      return
    }

    const audioData = queue.shift()!
    if (!audioData || audioData.byteLength === 0) {
      playNextInQueue()
      return
    }

    isPlayingRef.current = true

    const ctx = getAudioContext()
    if (!ctx) {
      playNextInQueue()
      return
    }

    // 处理 autoplay policy
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume()
      } catch {
        console.warn('[TTS] AudioContext resume failed')
        playNextInQueue()
        return
      }
    }

    const bufferCopy = (audioData.buffer as ArrayBuffer).slice(
      audioData.byteOffset,
      audioData.byteOffset + audioData.byteLength,
    )

    let audioBuffer: AudioBuffer
    try {
      audioBuffer = await ctx.decodeAudioData(bufferCopy)
    } catch (err) {
      console.error('[TTS] Audio decode failed:', err)
      playNextInQueue() // 跳过坏块，继续下一个
      return
    }

    const source = ctx.createBufferSource()
    source.buffer = audioBuffer

    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = 0.3

    source.connect(analyser)
    if (!muted) {
      analyser.connect(ctx.destination)
    }

    sourceRef.current = source
    updateAnalyser(analyser)
    setIsPlaying(true)

    source.onended = () => {
      sourceRef.current = null
      // 不在这里清 analyser — playNextInQueue 会处理
      playNextInQueue()
    }

    source.start(0)
  }, [getAudioContext, updateAnalyser, muted])

  // 队列上限，防止音频块堆积撑爆内存（约 50 个 WAV chunk ≈ 数秒音频缓冲）
  const MAX_QUEUE_SIZE = 50

  // 入队新音频块
  const enqueueAudio = useCallback(
    (audioData: Uint8Array) => {
      if (audioQueueRef.current.length >= MAX_QUEUE_SIZE) {
        // 丢弃最早的块，防止内存无限增长
        audioQueueRef.current.shift()
      }
      audioQueueRef.current.push(audioData)
      if (!isPlayingRef.current) {
        playNextInQueue()
      }
    },
    [playNextInQueue],
  )

  // 标记音频流已结束（可能还有队列剩余，继续播完）
  const onAudioDone = useCallback(() => {
    doneReceivedRef.current = true
  }, [])

  // 监听 IPC 音频事件
  useEffect(() => {
    const unsubAudio = window.api.onAudio((audioData: Uint8Array) => {
      enqueueAudio(audioData)
    })
    const unsubDone = window.api.onAudioDone(() => {
      onAudioDone()
    })

    return () => {
      unsubAudio()
      unsubDone()
      stopAudio()
    }
  }, [enqueueAudio, onAudioDone, stopAudio])

  // 卸载时清理
  useEffect(() => {
    return () => {
      stopAudio()
      if (
        audioContextRef.current &&
        audioContextRef.current.state !== 'closed'
      ) {
        audioContextRef.current.close().catch(() => {})
      }
    }
  }, [stopAudio])

  return { isPlaying, analyserNode, stopAudio }
}

/**
 * 从 AnalyserNode 读取当前 RMS 音频幅度 (0-1)
 * 在 requestAnimationFrame 中调用，驱动 Live2D 嘴型参数
 */
export function getAudioLevel(analyser: AnalyserNode): number {
  const bufferLength = analyser.frequencyBinCount
  const dataArray = new Uint8Array(bufferLength)
  analyser.getByteTimeDomainData(dataArray)

  let sum = 0
  for (let i = 0; i < bufferLength; i++) {
    const normalized = (dataArray[i] - 128) / 128
    sum += normalized * normalized
  }
  const rms = Math.sqrt(sum / bufferLength)

  // 语音 RMS 通常在 0.05-0.3，×3.5 映射到 0-1 可见范围
  return Math.min(1, rms * 3.5)
}
