-- D31 : monnaies et cryptomonnaies, décimales par devise, logo.
-- Codes de devise jusqu'à 10 caractères (USDT…), montants et taux en DECIMAL(28,8).
-- Les colonnes s'élargissent seulement : aucune donnée existante n'est modifiée.

-- DropForeignKey
ALTER TABLE `frais` DROP FOREIGN KEY `frais_devise_fkey`;

-- DropForeignKey
ALTER TABLE `plafonds_kyc` DROP FOREIGN KEY `plafonds_kyc_devise_fkey`;

-- DropIndex
DROP INDEX `frais_devise_fkey` ON `frais`;

-- DropIndex
DROP INDEX `plafonds_kyc_devise_fkey` ON `plafonds_kyc`;

-- AlterTable
ALTER TABLE `devises` DROP PRIMARY KEY,
    ADD COLUMN `decimales` INTEGER NOT NULL DEFAULT 2,
    ADD COLUMN `logo_cle` VARCHAR(255) NULL,
    ADD COLUMN `type` ENUM('FIAT', 'CRYPTO') NOT NULL DEFAULT 'FIAT',
    MODIFY `code` VARCHAR(10) NOT NULL,
    ADD PRIMARY KEY (`code`);

-- AlterTable
ALTER TABLE `frais` MODIFY `devise` VARCHAR(10) NOT NULL;

-- AlterTable
ALTER TABLE `plafonds_kyc` DROP PRIMARY KEY,
    MODIFY `devise` VARCHAR(10) NOT NULL,
    MODIFY `par_transaction` DECIMAL(28, 8) NULL,
    MODIFY `par_jour` DECIMAL(28, 8) NULL,
    MODIFY `solde_maximum` DECIMAL(28, 8) NULL,
    ADD PRIMARY KEY (`niveau`, `devise`);

-- AlterTable
ALTER TABLE `plages_frais` MODIFY `a_partir_de` DECIMAL(28, 8) NOT NULL,
    MODIFY `valeur` DECIMAL(28, 8) NOT NULL;

-- AlterTable
ALTER TABLE `taux_change` MODIFY `devise_base` VARCHAR(10) NOT NULL,
    MODIFY `devise_cotee` VARCHAR(10) NOT NULL,
    MODIFY `achat` DECIMAL(28, 8) NOT NULL,
    MODIFY `vente` DECIMAL(28, 8) NOT NULL;

-- AddForeignKey
ALTER TABLE `plafonds_kyc` ADD CONSTRAINT `plafonds_kyc_devise_fkey` FOREIGN KEY (`devise`) REFERENCES `devises`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `frais` ADD CONSTRAINT `frais_devise_fkey` FOREIGN KEY (`devise`) REFERENCES `devises`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- CheckConstraint
ALTER TABLE `devises` ADD CONSTRAINT `devises_decimales_plage` CHECK (`decimales` BETWEEN 0 AND 8);
