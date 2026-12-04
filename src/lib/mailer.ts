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

/** Tests uniquement : simule un serveur d'envoi injoignable. */
export const testMailControl = { fail: false };

/** Erreurs réseau passagères (ex. résolution DNS ratée) : un second essai suffit souvent. */
const TRANSIENT = /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EDNS|ESOCKET|ECONNECTION/;
const RETRY_DELAY_MS = 2_000;

function isTransient(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return TRANSIENT.test(`${e.code ?? ''} ${e.message ?? ''}`);
}

/**
 * Envoie un e-mail ; renvoie false s'il n'a pas pu partir (D37), après un second essai en cas
 * d'erreur réseau passagère. L'échec n'annule jamais l'action déjà enregistrée : il est journalisé
 * (sans l'adresse) et signalé à l'appelant, qui prévient l'administrateur.
 */
export async function sendMail(message: MailMessage): Promise<boolean> {
  const testing = env().NODE_ENV === 'test';
  for (let attempt = 1; ; attempt++) {
    try {
      if (testing && testMailControl.fail) throw new Error('Envoi simulé en échec');
      if (testing) testOutbox.push(message);
      await transport().sendMail({ from: env().SMTP_FROM, ...message });
      return true;
    } catch (err) {
      if (attempt === 1 && !testing && isTransient(err)) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      logger.error(
        { err: (err as Error).message, subject: message.subject, attempts: attempt },
        "Échec d'envoi d'e-mail",
      );
      return false;
    }
  }
}
