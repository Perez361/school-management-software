// Text messages: parents' sign-in codes and emergency notices (D16: Arkesel).
// https://developers.arkesel.com/#/sms-v2/send_sms
//
// Without an Arkesel key, messages are only written to the log, and only
// outside production, so codes can be read while developing.

export interface SmsResult {
  sent: number
  failed: number
}

export interface Sms {
  /** 'arkesel', or 'log' when no key is set (development). */
  readonly kind: 'arkesel' | 'log'
  /** Sends one message to numbers in the 233XXXXXXXXX form. */
  send(recipients: string[], message: string): Promise<SmsResult>
}

const BATCH = 100

export function arkeselSms(settings: { apiKey: string; senderId: string; sandbox?: boolean; baseUrl?: string }): Sms {
  const url = `${settings.baseUrl ?? 'https://sms.arkesel.com'}/api/v2/sms/send`
  return {
    kind: 'arkesel',
    async send(recipients, message) {
      let sent = 0
      let failed = 0
      for (let i = 0; i < recipients.length; i += BATCH) {
        const batch = recipients.slice(i, i + BATCH)
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'api-key': settings.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ sender: settings.senderId, recipients: batch, message, ...(settings.sandbox ? { sandbox: true } : {}) }),
            signal: AbortSignal.timeout(15_000),
          })
          if (res.ok) sent += batch.length
          else failed += batch.length
        } catch {
          failed += batch.length
        }
      }
      return { sent, failed }
    },
  }
}

export function logSms(log: { info: (o: object, m: string) => void }): Sms {
  return {
    kind: 'log',
    async send(recipients, message) {
      log.info({ recipients, message }, 'SMS (not sent: no Arkesel key set)')
      return { sent: recipients.length, failed: 0 }
    },
  }
}
