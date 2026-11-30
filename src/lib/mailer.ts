import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { env } from '../config/env';
import { logger } from './logger';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Boîte d'envoi en mémoire, alimentée uniquement en environnement de test. */
export const testOutbox: MailMessage[] = [];

let transporter: Transporter | undefined;

function transport(): Transporter {
  if (transporter) return transporter;
  const e = env();
  transporter =
    e.NODE_ENV === 'test'
      ? nodemailer.createTransport({ jsonTransport: true })
      : nodemailer.createTransport({
          host: e.SMTP_HOST,
          port: e.SMTP_PORT,
          secure: e.SMTP_PORT === 465,
          auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASSWORD ?? '' } : undefined,
        });
  return transporter;
}

export async function sendMail(message: MailMessage): Promise<void> {
  if (env().NODE_ENV === 'test') testOutbox.push(message);
  try {
    await transport().sendMail({ from: env().SMTP_FROM, ...message });
  } catch (err) {
    // L'échec d'envoi ne doit pas annuler l'action (déjà enregistrée) ; il est journalisé sans l'adresse.
    logger.error(
      { err: (err as Error).message, subject: message.subject },
      "Échec d'envoi d'e-mail",
    );
  }
}
