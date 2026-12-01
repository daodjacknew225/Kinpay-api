import type { MailMessage } from './mailer';

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

function layout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="fr">
<body style="margin:0;background:#F5F7FB;font-family:Inter,system-ui,sans-serif;color:#0F172A">
  <div style="max-width:560px;margin:0 auto;padding:32px 16px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:24px">
      <span style="display:inline-block;width:32px;height:32px;line-height:32px;text-align:center;border-radius:8px;background:#1D5BD6;color:#FFFFFF;font-weight:700">K</span>
      <span style="font-weight:700;font-size:18px">KinPay Cash</span>
    </div>
    <div style="background:#FFFFFF;border:1px solid #E3E8F0;border-radius:12px;padding:24px">
      <h1 style="margin:0 0 12px;font-size:20px">${escapeHtml(title)}</h1>
      ${bodyHtml}
    </div>
    <p style="margin:16px 0 0;font-size:12px;color:#5B6474">© KinPay Cash · Kinshasa, RDC. Cet e-mail a été envoyé automatiquement, merci de ne pas y répondre.</p>
  </div>
</body>
</html>`;
}

function button(url: string, label: string): string {
  return `<p style="margin:20px 0"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#1D5BD6;color:#FFFFFF;text-decoration:none;font-weight:600">${escapeHtml(label)}</a></p>`;
}

export function invitationEmail(params: {
  to: string;
  firstName: string;
  roleName: string;
  invitedBy: string;
  /** Page de connexion de la console. */
  loginUrl: string;
  /** Mot de passe temporaire, valable 48 h, à changer à la première connexion. */
  temporaryPassword: string;
}): MailMessage {
  const { to, firstName, roleName, invitedBy, loginUrl, temporaryPassword } = params;
  const subject = "Invitation à la console d'administration KinPay Cash";
  const text = [
    `Bonjour ${firstName},`,
    '',
    `${invitedBy} vous invite à rejoindre la console d'administration KinPay Cash avec le rôle « ${roleName} ».`,
    '',
    `Adresse de connexion : ${loginUrl}`,
    `E-mail : ${to}`,
    `Mot de passe temporaire : ${temporaryPassword}`,
    '',
    'Ce mot de passe est valable 48 heures. Vous devrez en choisir un nouveau à votre première connexion.',
    "Si vous n'attendiez pas cette invitation, ignorez cet e-mail.",
    '',
    "L'équipe KinPay Cash",
  ].join('\n');
  const row = (label: string, valueHtml: string) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#5B6474;font-size:13px;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:6px 0;font-size:14px;font-weight:600">${valueHtml}</td></tr>`;
  const code = `<code style="font-family:Consolas,monospace;font-size:15px;background:#F5F7FB;border:1px solid #E3E8F0;border-radius:6px;padding:4px 8px;letter-spacing:1px">${escapeHtml(temporaryPassword)}</code>`;
  const html = layout(
    'Vous êtes invité sur KinPay Cash',
    `<p style="margin:0 0 12px;line-height:1.6">Bonjour ${escapeHtml(firstName)},</p>
     <p style="margin:0 0 12px;line-height:1.6">${escapeHtml(invitedBy)} vous invite à rejoindre la console d'administration KinPay Cash avec le rôle <strong>${escapeHtml(roleName)}</strong>.</p>
     <table role="presentation" style="margin:16px 0;border-collapse:collapse">
       ${row('E-mail', escapeHtml(to))}
       ${row('Mot de passe temporaire', code)}
     </table>
     ${button(loginUrl, 'Me connecter')}
     <p style="margin:0;font-size:13px;color:#5B6474;line-height:1.6">Ce mot de passe est valable 48 heures. Vous devrez en choisir un nouveau à votre première connexion. Si vous n'attendiez pas cette invitation, ignorez cet e-mail.</p>`,
  );
  return { to, subject, text, html };
}

export function passwordResetEmail(params: {
  to: string;
  firstName: string;
  url: string;
  /** Nom de l'administrateur qui a envoyé le lien depuis la console (sinon : « mot de passe oublié »). */
  requestedBy?: string;
}): MailMessage {
  const { firstName, url, requestedBy } = params;
  const subject = 'Réinitialisation de votre mot de passe KinPay Cash';
  const intro = requestedBy
    ? `${requestedBy} a demandé la réinitialisation du mot de passe de votre compte administrateur KinPay Cash. Vos sessions ouvertes ont été fermées.`
    : 'Une demande de réinitialisation du mot de passe de votre compte administrateur KinPay Cash a été reçue.';
  const outro = requestedBy
    ? 'Votre mot de passe actuel reste valable tant que vous n’en avez pas choisi un nouveau.'
    : "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : votre mot de passe actuel reste valable.";
  const text = [
    `Bonjour ${firstName},`,
    '',
    intro,
    'Pour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure, utilisable une seule fois) :',
    url,
    '',
    outro,
    '',
    "L'équipe KinPay Cash",
  ].join('\n');
  const html = layout(
    'Réinitialiser votre mot de passe',
    `<p style="margin:0 0 12px;line-height:1.6">Bonjour ${escapeHtml(firstName)},</p>
     <p style="margin:0 0 12px;line-height:1.6">${escapeHtml(intro)}</p>
     ${button(url, 'Choisir un nouveau mot de passe')}
     <p style="margin:0;font-size:13px;color:#5B6474;line-height:1.6">Ce lien est valable 1 heure et ne peut être utilisé qu'une seule fois. ${escapeHtml(outro)}</p>`,
  );
  return { to: params.to, subject, text, html };
}
