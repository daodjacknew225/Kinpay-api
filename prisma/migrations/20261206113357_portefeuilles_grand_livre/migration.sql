-- D41 : portefeuilles (un par compte et par monnaie active), grand livre en partie double
-- (transactions + écritures, jamais modifiées ni supprimées), écran « Transactions » dans la
-- matrice des permissions, type « Transactions » au journal d'audit.

-- AlterTable
ALTER TABLE `journal_audit` MODIFY `type` ENUM('AUTH', 'KYC', 'ACCOUNT', 'SETTINGS', 'ROLES', 'NFC', 'TRANSACTION') NOT NULL;

-- AlterTable
ALTER TABLE `permissions` MODIFY `ecran` ENUM('DASHBOARD', 'ACCOUNTS', 'KYC', 'CURRENCIES', 'FEES', 'MODULES', 'ADMINS', 'ROLES', 'AUDIT', 'SUPPORT', 'SITE_CONTENT', 'NFC', 'TRANSACTIONS') NOT NULL;

-- CreateTable
CREATE TABLE `portefeuilles` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NULL,
    `type_interne` ENUM('TREASURY', 'FEES', 'COMMISSIONS', 'ADJUSTMENTS') NULL,
    `devise` VARCHAR(10) NOT NULL,
    `solde` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `modifie_le` DATETIME(3) NOT NULL,

    UNIQUE INDEX `portefeuilles_compte_id_devise_key`(`compte_id`, `devise`),
    UNIQUE INDEX `portefeuilles_type_interne_devise_key`(`type_interne`, `devise`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transactions` (
    `id` CHAR(36) NOT NULL,
    `numero` INTEGER NOT NULL AUTO_INCREMENT,
    `type` ENUM('AGENT_FUNDING', 'ADJUSTMENT', 'REVERSAL') NOT NULL,
    `devise` VARCHAR(10) NOT NULL,
    `montant` DECIMAL(28, 8) NOT NULL,
    `frais` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `commission` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `compte_id` CHAR(36) NULL,
    `reference_externe` VARCHAR(100) NULL,
    `motif` TEXT NULL,
    `annule_transaction_id` CHAR(36) NULL,
    `cle_idempotence` VARCHAR(64) NOT NULL,
    `cree_par_id` CHAR(36) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `transactions_numero_key`(`numero`),
    UNIQUE INDEX `transactions_annule_transaction_id_key`(`annule_transaction_id`),
    UNIQUE INDEX `transactions_cle_idempotence_key`(`cle_idempotence`),
    INDEX `transactions_cree_le_idx`(`cree_le` DESC),
    INDEX `transactions_compte_id_cree_le_idx`(`compte_id`, `cree_le`),
    INDEX `transactions_type_cree_le_idx`(`type`, `cree_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ecritures` (
    `id` CHAR(36) NOT NULL,
    `transaction_id` CHAR(36) NOT NULL,
    `portefeuille_id` CHAR(36) NOT NULL,
    `montant` DECIMAL(28, 8) NOT NULL,
    `solde_apres` DECIMAL(28, 8) NOT NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ecritures_portefeuille_id_cree_le_idx`(`portefeuille_id`, `cree_le`),
    INDEX `ecritures_transaction_id_idx`(`transaction_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `portefeuilles` ADD CONSTRAINT `portefeuilles_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `portefeuilles` ADD CONSTRAINT `portefeuilles_devise_fkey` FOREIGN KEY (`devise`) REFERENCES `devises`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_annule_transaction_id_fkey` FOREIGN KEY (`annule_transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ecritures` ADD CONSTRAINT `ecritures_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ecritures` ADD CONSTRAINT `ecritures_portefeuille_id_fkey` FOREIGN KEY (`portefeuille_id`) REFERENCES `portefeuilles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- CheckConstraint : un portefeuille appartient soit à un compte, soit à KinPay (compte interne) ;
-- le solde d'un compte client, agent ou marchand n'est jamais négatif ; montants positifs
ALTER TABLE `portefeuilles` ADD CONSTRAINT `portefeuilles_proprietaire` CHECK ((`compte_id` IS NULL) <> (`type_interne` IS NULL));
ALTER TABLE `portefeuilles` ADD CONSTRAINT `portefeuilles_solde_compte_positif` CHECK (`compte_id` IS NULL OR `solde` >= 0);
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_montants_positifs` CHECK (`montant` > 0 AND `frais` >= 0 AND `commission` >= 0);
ALTER TABLE `ecritures` ADD CONSTRAINT `ecritures_montant_non_nul` CHECK (`montant` <> 0);

-- Triggers : le grand livre ne se modifie pas et ne se supprime pas (une erreur se contre-passe)
CREATE TRIGGER `transactions_sans_modification` BEFORE UPDATE ON `transactions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Une transaction ne peut être ni modifiée ni supprimée (UPDATE refusé)';

CREATE TRIGGER `transactions_sans_suppression` BEFORE DELETE ON `transactions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Une transaction ne peut être ni modifiée ni supprimée (DELETE refusé)';

CREATE TRIGGER `ecritures_sans_modification` BEFORE UPDATE ON `ecritures` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Une écriture ne peut être ni modifiée ni supprimée (UPDATE refusé)';

CREATE TRIGGER `ecritures_sans_suppression` BEFORE DELETE ON `ecritures` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Une écriture ne peut être ni modifiée ni supprimée (DELETE refusé)';

CREATE TRIGGER `portefeuilles_sans_suppression` BEFORE DELETE ON `portefeuilles` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Un portefeuille ne peut pas être supprimé (DELETE refusé)';

-- Données : portefeuilles des comptes existants, dans chaque monnaie active (solde 0)
INSERT INTO `portefeuilles` (`id`, `compte_id`, `devise`, `modifie_le`)
SELECT UUID(), c.`id`, d.`code`, CURRENT_TIMESTAMP(3)
FROM `comptes` c
CROSS JOIN `devises` d
WHERE d.`type` = 'FIAT' AND d.`active` = 1
  AND NOT EXISTS (SELECT 1 FROM `portefeuilles` w WHERE w.`compte_id` = c.`id` AND w.`devise` = d.`code`);

-- Données : comptes internes de KinPay dans chaque monnaie active
INSERT INTO `portefeuilles` (`id`, `type_interne`, `devise`, `modifie_le`)
SELECT UUID(), k.kind, d.`code`, CURRENT_TIMESTAMP(3)
FROM `devises` d
CROSS JOIN (SELECT 'TREASURY' AS kind UNION ALL SELECT 'FEES' UNION ALL SELECT 'COMMISSIONS' UNION ALL SELECT 'ADJUSTMENTS') k
WHERE d.`type` = 'FIAT' AND d.`active` = 1
  AND NOT EXISTS (SELECT 1 FROM `portefeuilles` w WHERE w.`type_interne` = k.kind AND w.`devise` = d.`code`);

-- Données : permissions de l'écran « Transactions »
INSERT INTO `permissions` (`id`, `ecran`, `action`)
SELECT UUID(), 'TRANSACTIONS', a.action
FROM (SELECT 'VIEW' AS action UNION ALL SELECT 'EDIT' UNION ALL SELECT 'APPROVE' UNION ALL SELECT 'DELETE') a
WHERE NOT EXISTS (SELECT 1 FROM `permissions` p WHERE p.`ecran` = 'TRANSACTIONS' AND p.`action` = a.action);

-- Données : droits par défaut des rôles du seed (D41) ; un rôle renommé ou personnalisé n'est pas touché
INSERT IGNORE INTO `roles_permissions` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `roles` r
JOIN `permissions` p ON p.`ecran` = 'TRANSACTIONS'
WHERE r.`cle` = 'SUPER_ADMIN'
   OR (r.`systeme` = 1 AND r.`nom` = 'Finance' AND p.`action` IN ('VIEW', 'APPROVE'))
   OR (r.`systeme` = 1 AND r.`nom` = 'Opérations' AND p.`action` IN ('VIEW', 'EDIT'))
   OR (r.`systeme` = 1 AND r.`nom` IN ('Conformité', 'Support') AND p.`action` = 'VIEW');
