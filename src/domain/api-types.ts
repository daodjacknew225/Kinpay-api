/**
 * Formes des réponses de l'API (DTO), partagées avec le front.
 */
import type { AdminStatus, AuditType } from './enums';
import type { PermissionKey } from './permissions';

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface MeResponse {
  id: string;
  firstName: string;
  lastName: string;
  /** « Chadrack KALUME » */
  fullName: string;
  /** « CK » */
  initials: string;
  email: string;
  role: { id: string; name: string; key: string | null };
  permissions: PermissionKey[];
  mustChangePassword: boolean;
  /** Pastilles du menu latéral ; null si l'administrateur n'a pas la permission de voir l'écran. */
  counters: { kycPending: number | null };
}

export interface LoginResponse {
  accessToken: string;
  /** Durée de validité du jeton d'accès, en secondes. */
  expiresIn: number;
  me: MeResponse;
}

export type RefreshResponse = LoginResponse;

export interface RoleDto {
  id: string;
  key: string | null;
  name: string;
  description: string | null;
  isSystem: boolean;
  adminCount: number;
  permissions: PermissionKey[];
}

export interface AdminDto {
  id: string;
  firstName: string;
  lastName: string;
  shortName: string;
  email: string;
  status: AdminStatus;
  role: { id: string; name: string };
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  /** Fin du blocage après 5 essais incorrects ; null si le compte n'est pas bloqué. */
  lockedUntil: string | null;
  /** Expiration du mot de passe temporaire de l'invitation (statut INVITED) ; null sinon. */
  invitationExpiresAt: string | null;
  /** Vrai tant que l'invité ne s'est jamais connecté : l'invitation peut être annulée. */
  canDelete: boolean;
}

export interface AuditLogDto {
  id: string;
  createdAt: string;
  /** « C. Kalume », ou null si l'action n'a pas d'auteur identifié (« Inconnu »). */
  adminName: string | null;
  adminId: string | null;
  type: AuditType;
  action: string;
  actionLabel: string;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  /** Adresse IP masquée au dernier octet. */
  ip: string;
}

export interface AuditListResponse extends Paginated<AuditLogDto> {
  /** Administrateurs proposés dans le filtre. */
  admins: { id: string; name: string }[];
}
