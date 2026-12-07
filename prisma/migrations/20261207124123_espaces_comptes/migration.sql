-- D43 : espaces web des titulaires (connexion par téléphone et code PIN, codes d'activation, sessions)

-- AlterTable
ALTER TABLE `comptes` ADD COLUMN `active_le` DATETIME(3) NULL,
    ADD COLUMN `echecs_pin` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `pin_bloque_jusqua` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `codes_activation` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `empreinte` VARCHAR(255) NOT NULL,
    `expire_le` DATETIME(3) NOT NULL,
    `utilise_le` DATETIME(3) NULL,
    `cree_par_id` CHAR(36) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `codes_activation_compte_id_utilise_le_idx`(`compte_id`, `utilise_le`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sessions_comptes` (
    `id` CHAR(36) NOT NULL,
    `compte_id` CHAR(36) NOT NULL,
    `empreinte` CHAR(64) NOT NULL,
    `famille_id` CHAR(36) NOT NULL,
    `expire_le` DATETIME(3) NOT NULL,
    `revoque_le` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `navigateur` VARCHAR(500) NULL,
    `cree_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sessions_comptes_empreinte_key`(`empreinte`),
    INDEX `sessions_comptes_compte_id_idx`(`compte_id`),
    INDEX `sessions_comptes_famille_id_idx`(`famille_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `codes_activation` ADD CONSTRAINT `codes_activation_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sessions_comptes` ADD CONSTRAINT `sessions_comptes_compte_id_fkey` FOREIGN KEY (`compte_id`) REFERENCES `comptes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Un compte qui a déjà un code PIN est considéré comme activé
UPDATE `comptes` SET `active_le` = `cree_le` WHERE `pin_hash` IS NOT NULL AND `active_le` IS NULL;
