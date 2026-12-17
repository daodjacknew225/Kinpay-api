-- D51 : cartes virtuelles Visa en dollars par l'émetteur ZiiroPay. Titulaires (vérification
-- d'identité de l'émetteur), cartes (jamais de numéro complet ni de CVV) et opérations de carte
-- (création, recharge, retrait vers le portefeuille) ; grilles de frais « Activation » et
-- « Recharge de carte virtuelle », compte interne « Fonds cartes », canal « Carte virtuelle ».

-- AlterTable
ALTER TABLE `frais` MODIFY `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'CARD_DEPOSIT', 'CRYPTO_DEPOSIT', 'CRYPTO_WITHDRAWAL', 'AGENT_DEPOSIT', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME', 'NFC_PAYMENT', 'VIRTUAL_CARD_ISSUE', 'VIRTUAL_CARD_FUNDING') NOT NULL;

-- AlterTable
ALTER TABLE `portefeuilles` MODIFY `type_interne` ENUM('TREASURY', 'FEES', 'COMMISSIONS', 'ADJUSTMENTS', 'PAYMENT_PARTNER', 'CARD_ISSUER') NULL;

-- AlterTable
ALTER TABLE `transactions` MODIFY `canal` ENUM('AGENT', 'MOBILE_MONEY', 'CARD', 'CRYPTO', 'VIRTUAL_CARD') NULL;

-- CreateTable
CREATE TABLE `titulaires_cartes` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `statut` ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    `client_emetteur_id` VARCHAR(64) NULL,
    `motif_refus` VARCHAR(255) NULL,
    `lieu_naissance` VARCHAR(100) NOT NULL,
    `profession` VARCHAR(100) NOT NULL,
    `situation_pro` VARCHAR(30) NOT NULL,
    `usage_prevu` VARCHAR(30) NOT NULL,
    `revenu_annuel` VARCHAR(20) NOT NULL,
    `volume_mensuel` VARCHAR(20) NOT NULL,
    `adresse` VARCHAR(255) NOT NULL,
    `ville` VARCHAR(100) NOT NULL,
    `province` VARCHAR(100) NOT NULL,
    `code_postal` VARCHAR(20) NOT NULL,
    `soumis_le` DATETIME(3) NULL,
    `verifie_le` DATETIME(3) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `modifie_le` DATETIME(3) NOT NULL,

    UNIQUE INDEX `titulaires_cartes_compte_id_key`(`compte_id`),
    INDEX `titulaires_cartes_statut_idx`(`statut`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cartes_virtuelles` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `emetteur_id` VARCHAR(64) NULL,
    `statut` ENUM('PENDING', 'ACTIVE', 'FROZEN', 'TERMINATED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `nom_titulaire` VARCHAR(100) NOT NULL,
    `reseau` VARCHAR(20) NULL,
    `fin_numero` VARCHAR(4) NULL,
    `expiration` VARCHAR(7) NULL,
    `solde` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `solde_verifie_le` DATETIME(3) NULL,
    `motif_statut` VARCHAR(255) NULL,
    `activee_le` DATETIME(3) NULL,
    `resiliee_le` DATETIME(3) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `modifie_le` DATETIME(3) NOT NULL,

    UNIQUE INDEX `cartes_virtuelles_emetteur_id_key`(`emetteur_id`),
    INDEX `cartes_virtuelles_compte_id_statut_idx`(`compte_id`, `statut`),
    INDEX `cartes_virtuelles_statut_cree_le_idx`(`statut`, `cree_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `operations_cartes` (
    `id` CHAR(36) NOT NULL,
    `carte_id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `nature` ENUM('ISSUE', 'FUND', 'UNLOAD') NOT NULL,
    `statut` ENUM('PENDING', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `montant_carte` DECIMAL(28, 8) NOT NULL,
    `devise` VARCHAR(10) NOT NULL,
    `montant` DECIMAL(28, 8) NOT NULL,
    `frais` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `taux` DECIMAL(28, 12) NOT NULL DEFAULT 1,
    `transaction_id` CHAR(36) NULL,
    `transmise_le` DATETIME(3) NULL,
    `emetteur_reference` VARCHAR(100) NULL,
    `motif_echec` VARCHAR(255) NULL,
    `cle_idempotence` VARCHAR(64) NOT NULL,
    `cree_par_id` CHAR(36) NULL,
    `verifiee_le` DATETIME(3) NULL,
    `terminee_le` DATETIME(3) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `operations_cartes_transaction_id_key`(`transaction_id`),
    UNIQUE INDEX `operations_cartes_cle_idempotence_key`(`cle_idempotence`),
    INDEX `operations_cartes_carte_id_cree_le_idx`(`carte_id`, `cree_le`),
    INDEX `operations_cartes_statut_cree_le_idx`(`statut`, `cree_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `titulaires_cartes` ADD CONSTRAINT `titulaires_cartes_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cartes_virtuelles` ADD CONSTRAINT `cartes_virtuelles_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `operations_cartes` ADD CONSTRAINT `operations_cartes_carte_id_fkey` FOREIGN KEY (`carte_id`) REFERENCES `cartes_virtuelles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `operations_cartes` ADD CONSTRAINT `operations_cartes_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `operations_cartes` ADD CONSTRAINT `operations_cartes_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Données : lignes de frais des cartes pour chaque devise (aucun frais tant que les plages ne sont
-- pas renseignées dans la console, choix du porteur)
INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), o.`operation`, d.`code`, 'CLIENT', CURRENT_TIMESTAMP(3)
FROM `devises` d
CROSS JOIN (SELECT 'VIRTUAL_CARD_ISSUE' AS `operation` UNION ALL SELECT 'VIRTUAL_CARD_FUNDING') o
WHERE d.`type` = 'FIAT' AND NOT EXISTS (
  SELECT 1 FROM `frais` f WHERE f.`operation` = o.`operation` AND f.`devise` = d.`code`
);
