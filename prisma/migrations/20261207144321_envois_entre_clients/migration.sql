-- C1 (D44) : envois d'argent entre clients depuis l'espace web (type TRANSFER, bénéficiaire)
-- et destinataires enregistrés par le titulaire.

-- AlterTable
ALTER TABLE `transactions` ADD COLUMN `destinataire_id` CHAR(36) NULL,
    MODIFY `type` ENUM('AGENT_FUNDING', 'AGENT_DEFUNDING', 'DEPOSIT', 'WITHDRAWAL', 'ADJUSTMENT', 'REVERSAL', 'TRANSFER') NOT NULL;

-- CreateTable
CREATE TABLE `destinataires_enregistres` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `destinataire_id` CHAR(36) NOT NULL,
    `surnom` VARCHAR(60) NULL,
    `dernier_envoi_le` DATETIME(3) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `destinataires_enregistres_destinataire_id_idx`(`destinataire_id`),
    UNIQUE INDEX `destinataires_enregistres_compte_id_destinataire_id_key`(`compte_id`, `destinataire_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `transactions_destinataire_id_cree_le_idx` ON `transactions`(`destinataire_id`, `cree_le`);

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_destinataire_id_fkey` FOREIGN KEY (`destinataire_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `destinataires_enregistres` ADD CONSTRAINT `destinataires_enregistres_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `destinataires_enregistres` ADD CONSTRAINT `destinataires_enregistres_destinataire_id_fkey` FOREIGN KEY (`destinataire_id`) REFERENCES `comptes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
