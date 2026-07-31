export interface AudioMediaPermissionRequest {
  trustedSender: boolean
  permission: string
  isMainFrame: boolean
  mediaTypes: readonly string[]
}

export function isTrustedAudioMediaRequest(
  request: AudioMediaPermissionRequest,
): boolean {
  return (
    request.trustedSender
    && request.permission === 'media'
    && request.isMainFrame
    && request.mediaTypes.length === 1
    && request.mediaTypes[0] === 'audio'
  )
}
