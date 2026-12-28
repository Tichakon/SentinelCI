import { createTransport } from 'nodemailer';
import { decryptSecret, type notificationChannels } from '@scanner/db';
import type { NotificationConfig } from './config.js';
import { DeliveryError, postJson, validateNotificationUrl } from './http.js';
import { emailContent, teamsPayload, webhookPayload, type ScanMessage } from './message.js';

type Channel = typeof notificationChannels.$inferSelect;
export type Sender = (channel: Channel, message: ScanMessage) => Promise<void>;

export const isAllowedRecipient = (email: string, config: NotificationConfig) =>
  config.emailDomains.size === 0 || config.emailDomains.has(email.split('@').at(-1)!.toLowerCase());

/** Sends one message, or throws DeliveryError with a code that is safe to store and show. */
export function createSender(config: NotificationConfig, vaultKey: string): Sender {
  const { smtp } = config;
  const transport = smtp
    ? createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        // Never send the password over a connection that could not be encrypted
        requireTLS: Boolean(smtp.user) && !smtp.secure,
        auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? '' } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      })
    : null;

  return async (channel, message) => {
    if (channel.type === 'email') {
      if (!transport) {
        throw new DeliveryError('email_disabled', true);
      }
      const to = (channel.recipients ?? []).filter((r) => isAllowedRecipient(r, config));
      if (to.length === 0) {
        throw new DeliveryError('no_recipients', true);
      }
      let rejected: number;
      try {
        const info = await transport.sendMail({ from: smtp!.from, to, ...emailContent(message) });
        rejected = info.rejected.length;
      } catch (err) {
        const code = (err as { responseCode?: number }).responseCode;
        throw new DeliveryError(code ? `smtp_${code}` : 'smtp_failed', code !== undefined && code >= 500);
      }
      if (rejected > 0) {
        // The others did get it, so it is not sent again
        throw new DeliveryError('some_recipients_rejected', true);
      }
      return;
    }

    let url: URL;
    try {
      // Checked again for every message: the allowed hosts may have changed since it was saved
      url = validateNotificationUrl(decryptSecret(channel.encryptedUrl ?? '', vaultKey), config.internalHosts);
    } catch {
      throw new DeliveryError('address_unusable', true);
    }
    const payload = channel.type === 'teams' ? teamsPayload(message) : webhookPayload(message);
    await postJson(url, payload, config.internalHosts);
  };
}
