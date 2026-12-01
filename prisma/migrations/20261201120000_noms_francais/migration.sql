-- Noms des tables et des colonnes en français (docs/DECISIONS.md, D20).
-- Renommage sans perte de données : RENAME TABLE / RENAME COLUMN / RENAME INDEX.
-- Le code (modèles Prisma) garde ses noms anglais grâce à @@map / @map.

-- 1. Retrait provisoire des triggers, contraintes CHECK et clés étrangères
DROP TRIGGER IF EXISTS `AuditLog_no_update`;
DROP TRIGGER IF EXISTS `AuditLog_no_delete`;
ALTER TABLE `Account` DROP CONSTRAINT `Account_kycLevel_range`;
ALTER TABLE `KycSubmission` DROP CONSTRAINT `KycSubmission_requestedLevel_range`;
ALTER TABLE `KycSubmission` DROP CONSTRAINT `KycSubmission_idLast4_len`;
ALTER TABLE `KycLevelLimit` DROP CONSTRAINT `KycLevelLimit_level_range`;
ALTER TABLE `KycLevelLimit` DROP CONSTRAINT `KycLevelLimit_positive`;
ALTER TABLE `ExchangeRate` DROP CONSTRAINT `ExchangeRate_positive`;
ALTER TABLE `Fee` DROP CONSTRAINT `Fee_percent_range`;
ALTER TABLE `Fee` DROP CONSTRAINT `Fee_amounts_positive`;
ALTER TABLE `Fee` DROP CONSTRAINT `Fee_min_le_max`;
ALTER TABLE `Admin` DROP FOREIGN KEY `Admin_roleId_fkey`;
ALTER TABLE `RolePermission` DROP FOREIGN KEY `RolePermission_roleId_fkey`;
ALTER TABLE `RolePermission` DROP FOREIGN KEY `RolePermission_permissionId_fkey`;
ALTER TABLE `RefreshToken` DROP FOREIGN KEY `RefreshToken_adminId_fkey`;
ALTER TABLE `AdminToken` DROP FOREIGN KEY `AdminToken_adminId_fkey`;
ALTER TABLE `KycSubmission` DROP FOREIGN KEY `KycSubmission_accountId_fkey`;
ALTER TABLE `KycSubmission` DROP FOREIGN KEY `KycSubmission_reviewedById_fkey`;
ALTER TABLE `KycDocument` DROP FOREIGN KEY `KycDocument_submissionId_fkey`;
ALTER TABLE `KycLevelLimit` DROP FOREIGN KEY `KycLevelLimit_currency_fkey`;
ALTER TABLE `Fee` DROP FOREIGN KEY `Fee_currency_fkey`;
ALTER TABLE `InternalNote` DROP FOREIGN KEY `InternalNote_accountId_fkey`;
ALTER TABLE `InternalNote` DROP FOREIGN KEY `InternalNote_authorId_fkey`;
ALTER TABLE `AuditLog` DROP FOREIGN KEY `AuditLog_adminId_fkey`;
ALTER TABLE `RolePermission` DROP INDEX `RolePermission_permissionId_fkey`;
ALTER TABLE `KycSubmission` DROP INDEX `KycSubmission_reviewedById_fkey`;
ALTER TABLE `KycLevelLimit` DROP INDEX `KycLevelLimit_currency_fkey`;
ALTER TABLE `Fee` DROP INDEX `Fee_currency_fkey`;
ALTER TABLE `InternalNote` DROP INDEX `InternalNote_authorId_fkey`;

-- 2. Tables
RENAME TABLE
  `Admin` TO `administrateurs`,
  `Role` TO `roles`,
  `Permission` TO `permissions`,
  `RolePermission` TO `roles_permissions`,
  `RefreshToken` TO `jetons_rafraichissement`,
  `AdminToken` TO `jetons_administrateur`,
  `Account` TO `comptes`,
  `KycSubmission` TO `dossiers_kyc`,
  `KycDocument` TO `documents_kyc`,
  `KycLevelLimit` TO `plafonds_kyc`,
  `Currency` TO `devises`,
  `ExchangeRate` TO `taux_change`,
  `Fee` TO `frais`,
  `Module` TO `modules`,
  `InternalNote` TO `notes_internes`,
  `AuditLog` TO `journal_audit`,
  `SiteSetting` TO `parametres_site`;

-- 3. Colonnes
ALTER TABLE `administrateurs`
  RENAME COLUMN `firstName` TO `prenom`,
  RENAME COLUMN `lastName` TO `nom`,
  RENAME COLUMN `passwordHash` TO `mot_de_passe_hash`,
  RENAME COLUMN `roleId` TO `role_id`,
  RENAME COLUMN `status` TO `statut`,
  RENAME COLUMN `mustChangePassword` TO `doit_changer_mot_de_passe`,
  RENAME COLUMN `failedLoginCount` TO `echecs_connexion`,
  RENAME COLUMN `lockedUntil` TO `bloque_jusqu_au`,
  RENAME COLUMN `lastLoginAt` TO `derniere_connexion_le`,
  RENAME COLUMN `lastActiveAt` TO `derniere_activite_le`,
  RENAME COLUMN `createdAt` TO `cree_le`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
ALTER TABLE `roles`
  RENAME COLUMN `key` TO `cle`,
  RENAME COLUMN `name` TO `nom`,
  RENAME COLUMN `isSystem` TO `systeme`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `permissions`
  RENAME COLUMN `screen` TO `ecran`;
ALTER TABLE `roles_permissions`
  RENAME COLUMN `roleId` TO `role_id`,
  RENAME COLUMN `permissionId` TO `permission_id`;
ALTER TABLE `jetons_rafraichissement`
  RENAME COLUMN `adminId` TO `administrateur_id`,
  RENAME COLUMN `hash` TO `empreinte`,
  RENAME COLUMN `familyId` TO `famille_id`,
  RENAME COLUMN `expiresAt` TO `expire_le`,
  RENAME COLUMN `revokedAt` TO `revoque_le`,
  RENAME COLUMN `userAgent` TO `navigateur`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `jetons_administrateur`
  RENAME COLUMN `adminId` TO `administrateur_id`,
  RENAME COLUMN `hash` TO `empreinte`,
  RENAME COLUMN `expiresAt` TO `expire_le`,
  RENAME COLUMN `usedAt` TO `utilise_le`,
  RENAME COLUMN `createdById` TO `cree_par_id`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `comptes`
  RENAME COLUMN `lastName` TO `nom`,
  RENAME COLUMN `firstName` TO `prenom`,
  RENAME COLUMN `businessName` TO `raison_sociale`,
  RENAME COLUMN `phone` TO `telephone`,
  RENAME COLUMN `birthDate` TO `date_naissance`,
  RENAME COLUMN `address` TO `adresse`,
  RENAME COLUMN `city` TO `ville`,
  RENAME COLUMN `status` TO `statut`,
  RENAME COLUMN `blockReason` TO `motif_blocage`,
  RENAME COLUMN `blockedAt` TO `bloque_le`,
  RENAME COLUMN `kycLevel` TO `niveau_kyc`,
  RENAME COLUMN `pinHash` TO `pin_hash`,
  RENAME COLUMN `pinResetRequired` TO `reinitialisation_pin_requise`,
  RENAME COLUMN `createdById` TO `cree_par_id`,
  RENAME COLUMN `createdAt` TO `cree_le`,
  RENAME COLUMN `updatedAt` TO `modifie_le`,
  RENAME COLUMN `lastLoginAt` TO `derniere_connexion_le`;
ALTER TABLE `dossiers_kyc`
  RENAME COLUMN `accountId` TO `compte_id`,
  RENAME COLUMN `profile` TO `profil`,
  RENAME COLUMN `requestedLevel` TO `niveau_demande`,
  RENAME COLUMN `status` TO `statut`,
  RENAME COLUMN `idType` TO `type_piece`,
  RENAME COLUMN `idNumberEncrypted` TO `numero_piece_chiffre`,
  RENAME COLUMN `idLast4` TO `numero_piece_fin`,
  RENAME COLUMN `checklist` TO `points_controle`,
  RENAME COLUMN `reason` TO `motif`,
  RENAME COLUMN `reviewedById` TO `examine_par_id`,
  RENAME COLUMN `reviewedAt` TO `examine_le`,
  RENAME COLUMN `createdAt` TO `cree_le`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
ALTER TABLE `documents_kyc`
  RENAME COLUMN `submissionId` TO `dossier_id`,
  RENAME COLUMN `kind` TO `nature`,
  RENAME COLUMN `storageKey` TO `cle_stockage`,
  RENAME COLUMN `mimeType` TO `type_mime`,
  RENAME COLUMN `size` TO `taille`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `plafonds_kyc`
  RENAME COLUMN `level` TO `niveau`,
  RENAME COLUMN `currency` TO `devise`,
  RENAME COLUMN `perTransaction` TO `par_transaction`,
  RENAME COLUMN `perDay` TO `par_jour`,
  RENAME COLUMN `maxBalance` TO `solde_maximum`,
  RENAME COLUMN `updatedById` TO `modifie_par_id`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
ALTER TABLE `devises`
  RENAME COLUMN `name` TO `nom`,
  RENAME COLUMN `symbol` TO `symbole`,
  RENAME COLUMN `isDefault` TO `par_defaut`,
  RENAME COLUMN `isActive` TO `active`;
ALTER TABLE `taux_change`
  RENAME COLUMN `base` TO `devise_base`,
  RENAME COLUMN `quote` TO `devise_cotee`,
  RENAME COLUMN `buy` TO `achat`,
  RENAME COLUMN `sell` TO `vente`,
  RENAME COLUMN `createdById` TO `cree_par_id`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `frais`
  RENAME COLUMN `currency` TO `devise`,
  RENAME COLUMN `fixed` TO `fixe`,
  RENAME COLUMN `percent` TO `pourcentage`,
  RENAME COLUMN `min` TO `minimum`,
  RENAME COLUMN `max` TO `maximum`,
  RENAME COLUMN `payer` TO `paye_par`,
  RENAME COLUMN `updatedById` TO `modifie_par_id`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
ALTER TABLE `modules`
  RENAME COLUMN `key` TO `cle`,
  RENAME COLUMN `name` TO `nom`,
  RENAME COLUMN `enabled` TO `actif`,
  RENAME COLUMN `updatedById` TO `modifie_par_id`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
ALTER TABLE `notes_internes`
  RENAME COLUMN `accountId` TO `compte_id`,
  RENAME COLUMN `authorId` TO `auteur_id`,
  RENAME COLUMN `body` TO `contenu`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `journal_audit`
  RENAME COLUMN `adminId` TO `administrateur_id`,
  RENAME COLUMN `targetType` TO `cible_type`,
  RENAME COLUMN `targetId` TO `cible_id`,
  RENAME COLUMN `targetLabel` TO `cible_libelle`,
  RENAME COLUMN `before` TO `avant`,
  RENAME COLUMN `after` TO `apres`,
  RENAME COLUMN `userAgent` TO `navigateur`,
  RENAME COLUMN `createdAt` TO `cree_le`;
ALTER TABLE `parametres_site`
  RENAME COLUMN `key` TO `cle`,
  RENAME COLUMN `value` TO `valeur`,
  RENAME COLUMN `updatedById` TO `modifie_par_id`,
  RENAME COLUMN `updatedAt` TO `modifie_le`;
-- Colonnes JSON : sous MariaDB, le contrôle json_valid() suit la définition de la colonne
ALTER TABLE `dossiers_kyc` MODIFY `points_controle` JSON NOT NULL;
ALTER TABLE `journal_audit` MODIFY `avant` JSON NULL, MODIFY `apres` JSON NULL;

-- 4. Index
ALTER TABLE `administrateurs` RENAME INDEX `Admin_email_key` TO `administrateurs_email_key`;
ALTER TABLE `administrateurs` RENAME INDEX `Admin_roleId_idx` TO `administrateurs_role_id_idx`;
ALTER TABLE `roles` RENAME INDEX `Role_key_key` TO `roles_cle_key`;
ALTER TABLE `roles` RENAME INDEX `Role_name_key` TO `roles_nom_key`;
ALTER TABLE `permissions` RENAME INDEX `Permission_screen_action_key` TO `permissions_ecran_action_key`;
ALTER TABLE `jetons_rafraichissement` RENAME INDEX `RefreshToken_hash_key` TO `jetons_rafraichissement_empreinte_key`;
ALTER TABLE `jetons_rafraichissement` RENAME INDEX `RefreshToken_adminId_idx` TO `jetons_rafraichissement_administrateur_id_idx`;
ALTER TABLE `jetons_rafraichissement` RENAME INDEX `RefreshToken_familyId_idx` TO `jetons_rafraichissement_famille_id_idx`;
ALTER TABLE `jetons_administrateur` RENAME INDEX `AdminToken_hash_key` TO `jetons_administrateur_empreinte_key`;
ALTER TABLE `jetons_administrateur` RENAME INDEX `AdminToken_adminId_type_idx` TO `jetons_administrateur_administrateur_id_type_idx`;
ALTER TABLE `comptes` RENAME INDEX `Account_phone_key` TO `comptes_telephone_key`;
ALTER TABLE `comptes` RENAME INDEX `Account_type_status_idx` TO `comptes_type_statut_idx`;
ALTER TABLE `comptes` RENAME INDEX `Account_type_kycLevel_idx` TO `comptes_type_niveau_kyc_idx`;
ALTER TABLE `comptes` RENAME INDEX `Account_type_createdAt_idx` TO `comptes_type_cree_le_idx`;
ALTER TABLE `dossiers_kyc` RENAME INDEX `KycSubmission_status_createdAt_idx` TO `dossiers_kyc_statut_cree_le_idx`;
ALTER TABLE `dossiers_kyc` RENAME INDEX `KycSubmission_accountId_idx` TO `dossiers_kyc_compte_id_idx`;
ALTER TABLE `documents_kyc` RENAME INDEX `KycDocument_storageKey_key` TO `documents_kyc_cle_stockage_key`;
ALTER TABLE `documents_kyc` RENAME INDEX `KycDocument_submissionId_idx` TO `documents_kyc_dossier_id_idx`;
ALTER TABLE `taux_change` RENAME INDEX `ExchangeRate_base_quote_createdAt_idx` TO `taux_change_devise_base_devise_cotee_cree_le_idx`;
ALTER TABLE `frais` RENAME INDEX `Fee_operation_currency_updatedAt_idx` TO `frais_operation_devise_modifie_le_idx`;
ALTER TABLE `notes_internes` RENAME INDEX `InternalNote_accountId_createdAt_idx` TO `notes_internes_compte_id_cree_le_idx`;
ALTER TABLE `journal_audit` RENAME INDEX `AuditLog_createdAt_idx` TO `journal_audit_cree_le_idx`;
ALTER TABLE `journal_audit` RENAME INDEX `AuditLog_adminId_createdAt_idx` TO `journal_audit_administrateur_id_cree_le_idx`;
ALTER TABLE `journal_audit` RENAME INDEX `AuditLog_type_createdAt_idx` TO `journal_audit_type_cree_le_idx`;
ALTER TABLE `journal_audit` RENAME INDEX `AuditLog_targetType_targetId_createdAt_idx` TO `journal_audit_cible_type_cible_id_cree_le_idx`;

-- 5. Clés étrangères (mêmes règles ON DELETE / ON UPDATE que la cible)
ALTER TABLE `administrateurs` ADD CONSTRAINT `administrateurs_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `roles_permissions` ADD CONSTRAINT `roles_permissions_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `roles_permissions` ADD CONSTRAINT `roles_permissions_permission_id_fkey` FOREIGN KEY (`permission_id`) REFERENCES `permissions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `jetons_rafraichissement` ADD CONSTRAINT `jetons_rafraichissement_administrateur_id_fkey` FOREIGN KEY (`administrateur_id`) REFERENCES `administrateurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `jetons_administrateur` ADD CONSTRAINT `jetons_administrateur_administrateur_id_fkey` FOREIGN KEY (`administrateur_id`) REFERENCES `administrateurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `dossiers_kyc` ADD CONSTRAINT `dossiers_kyc_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `dossiers_kyc` ADD CONSTRAINT `dossiers_kyc_examine_par_id_fkey` FOREIGN KEY (`examine_par_id`) REFERENCES `administrateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `documents_kyc` ADD CONSTRAINT `documents_kyc_dossier_id_fkey` FOREIGN KEY (`dossier_id`) REFERENCES `dossiers_kyc`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `plafonds_kyc` ADD CONSTRAINT `plafonds_kyc_devise_fkey` FOREIGN KEY (`devise`) REFERENCES `devises`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `frais` ADD CONSTRAINT `frais_devise_fkey` FOREIGN KEY (`devise`) REFERENCES `devises`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `notes_internes` ADD CONSTRAINT `notes_internes_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `notes_internes` ADD CONSTRAINT `notes_internes_auteur_id_fkey` FOREIGN KEY (`auteur_id`) REFERENCES `administrateurs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journal_audit` ADD CONSTRAINT `journal_audit_administrateur_id_fkey` FOREIGN KEY (`administrateur_id`) REFERENCES `administrateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- 6. Contraintes CHECK
ALTER TABLE `comptes` ADD CONSTRAINT `comptes_niveau_kyc_plage` CHECK (`niveau_kyc` BETWEEN 0 AND 2);
ALTER TABLE `dossiers_kyc` ADD CONSTRAINT `dossiers_kyc_niveau_demande_plage` CHECK (`niveau_demande` BETWEEN 1 AND 2);
ALTER TABLE `dossiers_kyc` ADD CONSTRAINT `dossiers_kyc_numero_piece_fin_longueur` CHECK (CHAR_LENGTH(`numero_piece_fin`) = 4);
ALTER TABLE `plafonds_kyc` ADD CONSTRAINT `plafonds_kyc_niveau_plage` CHECK (`niveau` BETWEEN 0 AND 2);
ALTER TABLE `plafonds_kyc` ADD CONSTRAINT `plafonds_kyc_positifs` CHECK ((`par_transaction` IS NULL OR `par_transaction` >= 0) AND (`par_jour` IS NULL OR `par_jour` >= 0) AND (`solde_maximum` IS NULL OR `solde_maximum` >= 0));
ALTER TABLE `taux_change` ADD CONSTRAINT `taux_change_positifs` CHECK (`achat` > 0 AND `vente` > 0);
ALTER TABLE `frais` ADD CONSTRAINT `frais_pourcentage_plage` CHECK (`pourcentage` IS NULL OR (`pourcentage` >= 0 AND `pourcentage` <= 100));
ALTER TABLE `frais` ADD CONSTRAINT `frais_montants_positifs` CHECK ((`fixe` IS NULL OR `fixe` >= 0) AND (`minimum` IS NULL OR `minimum` >= 0) AND (`maximum` IS NULL OR `maximum` >= 0));
ALTER TABLE `frais` ADD CONSTRAINT `frais_minimum_inferieur_maximum` CHECK (`minimum` IS NULL OR `maximum` IS NULL OR `minimum` <= `maximum`);

-- 7. Journal d'audit append-only : triggers recréés sur la table renommée
CREATE TRIGGER `journal_audit_sans_modification` BEFORE UPDATE ON `journal_audit` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal d''audit ne peut être ni modifié ni supprimé (UPDATE refusé)';

CREATE TRIGGER `journal_audit_sans_suppression` BEFORE DELETE ON `journal_audit` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal d''audit ne peut être ni modifié ni supprimé (DELETE refusé)';
