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

/**
 * Numéro congolais saisi librement → E.164 : « 081 234 5678 », « 00243812345678 », « 812345678 »
 * → « +243812345678 ». Une saisie non reconnue est renvoyée nettoyée (la validation la refusera).
 */
export function normalizePhone(value: string): string {
  const digits = value.replace(/[\s.\-()]/g, '');
  if (/^\+\d+$/.test(digits)) return digits;
  if (/^00243\d{9}$/.test(digits)) return `+${digits.slice(2)}`;
  if (/^243\d{9}$/.test(digits)) return `+${digits}`;
  if (/^0\d{9}$/.test(digits)) return `+243${digits.slice(1)}`;
  if (/^\d{9}$/.test(digits)) return `+243${digits}`;
  return digits;
}

/** Identifiant NFC saisi librement (« 04:a2-3b 1c… ») → hexadécimal majuscule sans séparateur. */
export function normalizeNfcUid(value: string): string {
  return value.replace(/[\s:.-]/g, '').toUpperCase();
}

/** « 04A23B1C5D6E80 » → « 04:A2:3B:1C:5D:6E:80 ». */
export function formatNfcUid(uid: string): string {
  return uid.match(/.{1,2}/g)?.join(':') ?? uid;
}

/** « +243814452010 » → « +243 81 445 2010 » ; autre format : inchangé. */
export function formatPhone(e164: string): string {
  const m = /^\+243(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+243 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

/** Nom affiché d'un compte : raison sociale d'un marchand, sinon « Prénom Nom ». */
export function accountDisplayName(a: {
  type: string;
  firstName: string | null;
  lastName: string | null;
  businessName: string | null;
}): string {
  const person = [a.firstName, a.lastName].filter(Boolean).join(' ').trim();
  if (a.type === 'MERCHANT' && a.businessName) return a.businessName;
  return person || a.businessName || 'Sans nom';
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

/** Nombre au format fr-CD : 1248 → « 1 248 » ; 2 décimales au plus, sauf indication (crypto : 8). */
export function formatNumber(value: number, maxDecimals = 2): string {
  // Certains navigateurs ne groupent pas les nombres à 4 chiffres en fr-CD (« 1000 ») : groupement
  // forcé (useGrouping 'always', ES2023, absent des types ES2022)
  const options = { maximumFractionDigits: maxDecimals, useGrouping: 'always' };
  return new Intl.NumberFormat(LOCALE, options as unknown as Intl.NumberFormatOptions).format(
    value,
  );
}

/**
 * Montant : 25000 CDF → « 25 000 FC » ; 1230 USD → « 1 230 $ » ; 0.00012 BTC (8 décimales) → « 0,00012 ₿ ».
 * Autre devise : son symbole, sinon son code.
 */
export function formatMoney(
  value: number | string,
  currency: string,
  symbol?: string,
  decimals = 2,
): string {
  const n = typeof value === 'string' ? Number(value) : value;
  const sign = symbol ?? (currency === 'CDF' ? 'FC' : currency === 'USD' ? '$' : currency);
  return `${formatNumber(n, decimals)} ${sign}`;
}

/** Référence lisible d'une transaction : « KP-20261206-000123 » (date de Kinshasa, numéro unique). */
export function transactionReference(number: number, createdAt: Date | string): string {
  const p = parts(createdAt, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `KP-${p['year']}${p['month']}${p['day']}-${String(number).padStart(6, '0')}`;
}

/** Numéro d'une transaction tiré de sa référence (« KP-20261206-000123 », « 123 ») ; null sinon. */
export function parseTransactionReference(value: string): number | null {
  const match = value.trim().match(/^(?:KP-\d{8}-)?(\d{1,10})$/i);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
