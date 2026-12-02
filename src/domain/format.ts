/**
 * Formatage partagé : noms, dates (heure de Kinshasa), montants fr-CD, masquage.
 */

export const KINSHASA_TIME_ZONE = 'Africa/Kinshasa';
const LOCALE = 'fr-CD';

/** Initiales pour l'avatar : « Chadrack » + « Kalume » → « CK ». */
export function initials(firstName: string, lastName: string): string {
  const first = firstName.trim().charAt(0);
  const last = lastName.trim().charAt(0);
  return `${first}${last}`.toLocaleUpperCase('fr');
}

/** Nom complet affiché dans le menu latéral : « Chadrack KALUME ». */
export function fullName(firstName: string, lastName: string): string {
  return `${firstName.trim()} ${lastName.trim().toLocaleUpperCase('fr')}`;
}

/** Nom court du journal d'audit : « C. Kalume ». */
export function shortName(firstName: string, lastName: string): string {
  const last = lastName.trim().toLocaleLowerCase('fr');
  const capitalized = last.replace(
    /(^|[\s-])(\p{L})/gu,
    (_m, sep: string, ch: string) => sep + ch.toLocaleUpperCase('fr'),
  );
  return `${firstName.trim().charAt(0).toLocaleUpperCase('fr')}. ${capitalized}`;
}

/**
 * Masque le dernier octet d'une adresse IPv4 (« 197.157.12.34 » → « 197.157.12.x »)
 * ou le dernier groupe d'une adresse IPv6.
 */
export function maskIp(ip: string | null | undefined): string {
  if (!ip) return '—';
  const v4 = ip.replace(/^::ffff:/i, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    return v4.replace(/\.\d{1,3}$/, '.x');
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    parts[parts.length - 1] = 'x';
    return parts.join(':');
  }
  return 'x';
}

/** Affiche uniquement les 4 derniers caractères d'un numéro de pièce : « •••• 4821 ». */
export function maskIdNumber(last4: string): string {
  return `•••• ${last4}`;
}

function parts(date: Date | string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const d = typeof date === 'string' ? new Date(date) : date;
  const formatted = new Intl.DateTimeFormat('fr-FR', {
    timeZone: KINSHASA_TIME_ZONE,
    ...options,
  }).formatToParts(d);
  return Object.fromEntries(formatted.map((p) => [p.type, p.value]));
}

/** « 28/11/2026 » en heure de Kinshasa. */
export function formatDate(date: Date | string): string {
  const p = parts(date, { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${p['day']}/${p['month']}/${p['year']}`;
}

/** « 10:42 » en heure de Kinshasa. */
export function formatTime(date: Date | string): string {
  const p = parts(date, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${p['hour']}:${p['minute']}`;
}

/** « 28/11/2026 10:42 » en heure de Kinshasa. */
export function formatDateTime(date: Date | string): string {
  return `${formatDate(date)} ${formatTime(date)}`;
}

/** « Samedi 28 novembre 2026 » en heure de Kinshasa. */
export function formatLongDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const text = new Intl.DateTimeFormat('fr-FR', {
    timeZone: KINSHASA_TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
  return text.charAt(0).toLocaleUpperCase('fr') + text.slice(1);
}

/**
 * Durée relative courte : « il y a 5 min », « il y a 20 h », « Hier », « il y a 3 j ».
 */
export function formatRelative(date: Date | string, now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const minutes = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 60_000));
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Hier';
  return `il y a ${days} j`;
}

/** Ancienneté compacte pour la file KYC : « 2 h », « 20 h », « 3 j ». */
export function formatAge(date: Date | string, now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const hours = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 3_600_000));
  if (hours < 1) return `${Math.max(1, Math.floor((now.getTime() - d.getTime()) / 60_000))} min`;
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} j`;
}

/** Nombre au format fr-CD : 1248 → « 1 248 ». */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 }).format(value);
}

/** Montant : 25000 CDF → « 25 000 FC » ; 1230 USD → « 1 230 $ » ; autre devise : son symbole, sinon son code. */
export function formatMoney(value: number | string, currency: string, symbol?: string): string {
  const n = typeof value === 'string' ? Number(value) : value;
  const sign = symbol ?? (currency === 'CDF' ? 'FC' : currency === 'USD' ? '$' : currency);
  return `${formatNumber(n)} ${sign}`;
}
