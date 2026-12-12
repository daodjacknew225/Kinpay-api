-- D47 : mobile money hors RDC par le partenaire SasPay. Montant dans la devise du pays, converti
-- au taux KinPay vers le portefeuille choisi (CDF ou USD) ; grille de frais par pays.

-- AlterTable
ALTER TABLE `operations_mobile_money` ADD COLUMN `devise_locale` VARCHAR(10) NULL,
    ADD COLUMN `frais_local` DECIMAL(28, 8) NULL,
    ADD COLUMN `montant_local` DECIMAL(28, 8) NULL,
    ADD COLUMN `pays` CHAR(2) NOT NULL DEFAULT 'CD',
    ADD COLUMN `reseau` VARCHAR(30) NULL,
    ADD COLUMN `taux` DECIMAL(28, 12) NULL;

-- CreateTable
CREATE TABLE `pays_partenaire` (
    `code` CHAR(2) NOT NULL,
    `actif` BOOLEAN NOT NULL DEFAULT true,
    `modifie_par_id` CHAR(36) NULL,
    `modifie_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `frais_pays` (
    `id` CHAR(36) NOT NULL,
    `pays` CHAR(2) NOT NULL,
    `sens` ENUM('DEPOSIT', 'WITHDRAWAL') NOT NULL,
    `modifie_par_id` CHAR(36) NULL,
    `modifie_le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `frais_pays_pays_sens_modifie_le_idx`(`pays`, `sens`, `modifie_le` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `plages_frais_pays` (
    `id` CHAR(36) NOT NULL,
    `frais_pays_id` CHAR(36) NOT NULL,
    `a_partir_de` DECIMAL(28, 8) NOT NULL,
    `type` ENUM('PERCENT', 'FIXED') NOT NULL,
    `valeur` DECIMAL(28, 8) NOT NULL,

    UNIQUE INDEX `plages_frais_pays_frais_pays_id_a_partir_de_key`(`frais_pays_id`, `a_partir_de`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `plages_frais_pays` ADD CONSTRAINT `plages_frais_pays_frais_pays_id_fkey` FOREIGN KEY (`frais_pays_id`) REFERENCES `frais_pays`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Pays du catalogue hors RDC : actifs, disponibles pour les clients dès que leur devise a un taux
INSERT INTO `pays_partenaire` (`code`, `actif`, `modifie_le`) VALUES
  ('BJ', true, CURRENT_TIMESTAMP(3)), ('BF', true, CURRENT_TIMESTAMP(3)),
  ('CM', true, CURRENT_TIMESTAMP(3)), ('CI', true, CURRENT_TIMESTAMP(3)),
  ('GH', true, CURRENT_TIMESTAMP(3)), ('GN', true, CURRENT_TIMESTAMP(3)),
  ('KE', true, CURRENT_TIMESTAMP(3)), ('MW', true, CURRENT_TIMESTAMP(3)),
  ('ML', true, CURRENT_TIMESTAMP(3)), ('NE', true, CURRENT_TIMESTAMP(3)),
  ('NG', true, CURRENT_TIMESTAMP(3)), ('UG', true, CURRENT_TIMESTAMP(3)),
  ('RW', true, CURRENT_TIMESTAMP(3)), ('SN', true, CURRENT_TIMESTAMP(3)),
  ('TZ', true, CURRENT_TIMESTAMP(3)), ('TG', true, CURRENT_TIMESTAMP(3)),
  ('ZM', true, CURRENT_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE `code` = `code`;
