-- D34 : puces NFC des clients, transactions NFC (table prête pour la phase 2),
-- écran « Puces NFC » dans la matrice des permissions, opération de frais « Paiement NFC ».

-- AlterTable
ALTER TABLE `frais` MODIFY `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME', 'NFC_PAYMENT') NOT NULL;

-- AlterTable
ALTER TABLE `journal_audit` MODIFY `type` ENUM('AUTH', 'KYC', 'ACCOUNT', 'SETTINGS', 'ROLES', 'NFC') NOT NULL;

-- AlterTable
ALTER TABLE `permissions` MODIFY `ecran` ENUM('DASHBOARD', 'ACCOUNTS', 'KYC', 'CURRENCIES', 'FEES', 'MODULES', 'ADMINS', 'ROLES', 'AUDIT', 'SUPPORT', 'SITE_CONTENT', 'NFC') NOT NULL;

-- CreateTable
CREATE TABLE `puces_nfc` (
    `id` CHAR(36) NOT NULL,
    `identifiant` VARCHAR(20) NOT NULL,
    `libelle` VARCHAR(40) NULL,
    `compte_id` CHAR(36) NOT NULL,
    `statut` ENUM('ACTIVE', 'SUSPENDED', 'BLOCKED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE',
    `motif_statut` TEXT NULL,
    `statut_modifie_le` DATETIME(3) NULL,
    `remplacee_par_id` CHAR(36) NULL,
    `cree_par_id` CHAR(36) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `modifie_le` DATETIME(3) NOT NULL,

    UNIQUE INDEX `puces_nfc_identifiant_key`(`identifiant`),
    INDEX `puces_nfc_compte_id_idx`(`compte_id`),
    INDEX `puces_nfc_statut_cree_le_idx`(`statut`, `cree_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transactions_nfc` (
    `id` CHAR(36) NOT NULL,
    `puce_id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `marchand_id` CHAR(36) NULL,
    `montant` DECIMAL(28, 8) NOT NULL,
    `devise` VARCHAR(10) NOT NULL,
    `frais` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `frais_payes_par` ENUM('SENDER', 'MERCHANT', 'CLIENT') NOT NULL,
    `statut` ENUM('SUCCEEDED', 'FAILED', 'CANCELLED') NOT NULL,
    `motif_echec` VARCHAR(255) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `transactions_nfc_cree_le_idx`(`cree_le` DESC),
    INDEX `transactions_nfc_puce_id_cree_le_idx`(`puce_id`, `cree_le`),
    INDEX `transactions_nfc_compte_id_cree_le_idx`(`compte_id`, `cree_le`),
    INDEX `transactions_nfc_statut_cree_le_idx`(`statut`, `cree_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `puces_nfc` ADD CONSTRAINT `puces_nfc_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions_nfc` ADD CONSTRAINT `transactions_nfc_puce_id_fkey` FOREIGN KEY (`puce_id`) REFERENCES `puces_nfc`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions_nfc` ADD CONSTRAINT `transactions_nfc_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions_nfc` ADD CONSTRAINT `transactions_nfc_marchand_id_fkey` FOREIGN KEY (`marchand_id`) REFERENCES `comptes`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- CheckConstraint : identifiant hexadécimal de 4, 7 ou 10 octets ; montants positifs
ALTER TABLE `puces_nfc` ADD CONSTRAINT `puces_nfc_identifiant_format` CHECK (`identifiant` REGEXP '^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$');
ALTER TABLE `transactions_nfc` ADD CONSTRAINT `transactions_nfc_montants_positifs` CHECK (`montant` >= 0 AND `frais` >= 0);

-- Données : permissions de l'écran « Puces NFC »
INSERT INTO `permissions` (`id`, `ecran`, `action`)
SELECT UUID(), 'NFC', a.action
FROM (SELECT 'VIEW' AS action UNION ALL SELECT 'EDIT' UNION ALL SELECT 'APPROVE' UNION ALL SELECT 'DELETE') a
WHERE NOT EXISTS (SELECT 1 FROM `permissions` p WHERE p.`ecran` = 'NFC' AND p.`action` = a.action);

-- Données : droits par défaut des rôles du seed (D3, D34) ; un rôle renommé ou personnalisé n'est pas touché
INSERT IGNORE INTO `roles_permissions` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `roles` r
JOIN `permissions` p ON p.`ecran` = 'NFC'
WHERE r.`cle` = 'SUPER_ADMIN'
   OR (r.`systeme` = 1 AND r.`nom` IN ('Opérations', 'Conformité') AND p.`action` IN ('VIEW', 'EDIT'))
   OR (r.`systeme` = 1 AND r.`nom` IN ('Finance', 'Support') AND p.`action` = 'VIEW');

-- Données : opération « Paiement NFC » dans la grille de chaque devise (frais à définir, payés par le marchand)
INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), 'NFC_PAYMENT', d.`code`, 'MERCHANT', CURRENT_TIMESTAMP(3)
FROM `devises` d
WHERE NOT EXISTS (SELECT 1 FROM `frais` f WHERE f.`operation` = 'NFC_PAYMENT' AND f.`devise` = d.`code`);
