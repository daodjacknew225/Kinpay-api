-- D45 : opérations mobile money par le partenaire de paiement SasPay (encaissements et retraits).
-- Nouveau compte interne « Fonds chez le partenaire » (PAYMENT_PARTNER) et table de suivi des
-- opérations (statut, identifiant du partenaire, écriture au grand livre). Aucune donnée modifiée.

-- AlterTable
ALTER TABLE `portefeuilles` MODIFY `type_interne` ENUM('TREASURY', 'FEES', 'COMMISSIONS', 'ADJUSTMENTS', 'PAYMENT_PARTNER') NULL;

-- CreateTable
CREATE TABLE `operations_mobile_money` (
    `id` CHAR(36) NOT NULL,
    `sens` ENUM('DEPOSIT', 'WITHDRAWAL') NOT NULL,
    `statut` ENUM('PENDING', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `compte_id` CHAR(36) NOT NULL,
    `devise` VARCHAR(10) NOT NULL,
    `montant` DECIMAL(28, 8) NOT NULL,
    `frais` DECIMAL(28, 8) NOT NULL DEFAULT 0,
    `operateur` ENUM('MPESA', 'ORANGE_MONEY', 'AIRTEL_MONEY', 'AFRICELL_MONEY') NOT NULL,
    `telephone` VARCHAR(20) NOT NULL,
    `partenaire` VARCHAR(20) NOT NULL DEFAULT 'SASPAY',
    `partenaire_id` VARCHAR(64) NULL,
    `partenaire_reference` VARCHAR(100) NULL,
    `partenaire_frais` DECIMAL(28, 8) NULL,
    `lien_paiement` TEXT NULL,
    `transaction_id` CHAR(36) NULL,
    `motif_echec` VARCHAR(255) NULL,
    `note` VARCHAR(500) NULL,
    `cle_idempotence` VARCHAR(64) NOT NULL,
    `cree_par_id` CHAR(36) NULL,
    `verifie_le` DATETIME(3) NULL,
    `termine_le` DATETIME(3) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `modifie_le` DATETIME(3) NOT NULL,

    UNIQUE INDEX `operations_mobile_money_partenaire_id_key`(`partenaire_id`),
    UNIQUE INDEX `operations_mobile_money_transaction_id_key`(`transaction_id`),
    UNIQUE INDEX `operations_mobile_money_cle_idempotence_key`(`cle_idempotence`),
    INDEX `operations_mobile_money_statut_cree_le_idx`(`statut`, `cree_le`),
    INDEX `operations_mobile_money_compte_id_cree_le_idx`(`compte_id`, `cree_le`),
    INDEX `operations_mobile_money_cree_le_idx`(`cree_le` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `operations_mobile_money` ADD CONSTRAINT `operations_mobile_money_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `operations_mobile_money` ADD CONSTRAINT `operations_mobile_money_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
