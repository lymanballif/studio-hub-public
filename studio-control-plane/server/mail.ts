import nodemailer from "nodemailer";
import { Socket } from "node:net";
import { z } from "zod";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}
export interface MailSender {
  send(
    message: MailMessage,
    options: { idempotencyKey: string; signal: AbortSignal },
  ): Promise<void>;
}

/** Secrets stay in this server-only closure. URL options cannot weaken TLS. */
export function configuredMailSender(
  env: NodeJS.ProcessEnv = process.env,
): MailSender | null {
  if (!env.HELM_MAIL_PROVIDER) return null;
  const from = env.HELM_MAIL_FROM?.trim();
  if (!from || from.length > 500 || /[\r\n,]/.test(from))
    throw new Error("Set HELM_MAIL_FROM to one sender address");
  const address = from.match(/^[^<>]+<([^<>]+)>$/)?.[1] ?? from;
  if (!z.email().safeParse(address.trim()).success)
    throw new Error("Set HELM_MAIL_FROM to one valid sender address");
  const replyTo = env.HELM_MAIL_REPLY_TO?.trim();
  if (replyTo && !z.email().safeParse(replyTo).success)
    throw new Error("HELM_MAIL_REPLY_TO must be one valid email address");
  if (env.HELM_MAIL_PROVIDER === "resend") {
    const apiKey = env.RESEND_API_KEY;
    if (!apiKey) throw new Error("RESEND_API_KEY is required for Resend email");
    return {
      async send(message, { idempotencyKey, signal }) {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(replyTo ? { reply_to: replyTo } : {}),
          }),
        });
        // Provider errors can contain message text or credentials. Never persist them.
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("Email provider did not accept the message");
        }
        await response.body?.cancel();
      },
    };
  }
  if (env.HELM_MAIL_PROVIDER !== "smtp")
    throw new Error("HELM_MAIL_PROVIDER must be smtp or resend");
  let url: URL;
  try {
    url = new URL(env.HELM_MAIL_SMTP_URL ?? "");
  } catch {
    throw new Error("Set a valid HELM_MAIL_SMTP_URL");
  }
  const secure = url.protocol === "smtps:",
    port = Number(url.port || (secure ? 465 : 587));
  if (
    !((secure && port === 465) || (url.protocol === "smtp:" && port === 587)) ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname) ||
    !url.username ||
    !url.password
  ) {
    throw new Error(
      "SMTP requires credentials and verified TLS on smtps port 465 or STARTTLS port 587, without URL options",
    );
  }
  let user: string, pass: string;
  try {
    user = decodeURIComponent(url.username);
    pass = decodeURIComponent(url.password);
  } catch {
    throw new Error("Invalid SMTP credential encoding");
  }
  const host = url.hostname;
  return {
    async send(message, { idempotencyKey, signal }) {
      signal.throwIfAborted();
      // Nodemailer's non-pooled close() does not close its active connection.
      // Own the documented pre-created socket so the outbox deadline can destroy
      // the underlying connection, including after a STARTTLS/implicit TLS wrap.
      const socket = new Socket();
      const transport = nodemailer.createTransport({
        host,
        port,
        socket,
        secure,
        requireTLS: true,
        auth: { user, pass },
        tls: {
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          servername: host,
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        dnsTimeout: 10000,
        disableFileAccess: true,
        disableUrlAccess: true,
        logger: false,
        debug: false,
      });
      const abort = () => socket.destroy();
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        const result = await transport.sendMail({
          from,
          replyTo,
          to: message.to,
          subject: message.subject,
          text: message.text,
          messageId: `<${idempotencyKey}@${address.trim().split("@")[1]}>`,
          headers: { "Auto-Submitted": "auto-generated" },
        });
        if (result.rejected?.length)
          throw new Error("Email recipient was not accepted");
      } finally {
        signal.removeEventListener("abort", abort);
        socket.destroy();
        transport.close();
      }
    },
  };
}
