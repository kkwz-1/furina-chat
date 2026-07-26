export interface MainFrameSender {
  readonly mainFrame: unknown
}

export interface MainFrameEvent<Sender extends MainFrameSender> {
  readonly sender: Sender
  readonly senderFrame: unknown
}

/**
 * Central IPC sender seam: privileged handlers only trust the currently
 * registered WebContents and never accept calls originating from a child frame.
 */
export function isTrustedMainFrameSender<Sender extends MainFrameSender>(
  event: MainFrameEvent<Sender>,
  trustedSender: Sender | null,
): boolean {
  return Boolean(
    trustedSender
    && event.sender === trustedSender
    && event.senderFrame === trustedSender.mainFrame,
  )
}
