-- D29 : frais par plages. Chaque version de frais (table `frais`) porte ses plages
-- « à partir de » (montant de l'opération) avec un frais en % ou fixe.
-- Les anciennes colonnes fixe / pourcentage / minimum / maximum disparaissent
-- (aucune valeur n'avait été saisie : grille entièrement « à définir »).

-- 1. Contraintes CHECK qui portent sur les colonnes retirées
ALTER TABLE `frais` DROP CONSTRAINT `frais_pourcentage_plage`;
ALTER TABLE `frais` DROP CONSTRAINT `frais_montants_positifs`;
ALTER TABLE `frais` DROP CONSTRAINT `frais_minimum_inferieur_maximum`;

-- 2. Colonnes retirées
ALTER TABLE `frais` DROP COLUMN `fixe`,
    DROP COLUMN `maximum`,
    DROP COLUMN `minimum`,
    DROP COLUMN `pourcentage`;

-- 3. Plages
CREATE TABLE `plages_frais` (
    `id` CHAR(36) NOT NULL,
    `frais_id` CHAR(36) NOT NULL,
    `a_partir_de` DECIMAL(18, 2) NOT NULL,
    `type` ENUM('PERCENT', 'FIXED') NOT NULL,
    `valeur` DECIMAL(18, 2) NOT NULL,
    UNIQUE INDEX `plages_frais_frais_id_a_partir_de_key`(`frais_id`, `a_partir_de`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `plages_frais` ADD CONSTRAINT `plages_frais_frais_id_fkey` FOREIGN KEY (`frais_id`) REFERENCES `frais`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Garde-fous (comme pour les autres montants)
ALTER TABLE `plages_frais` ADD CONSTRAINT `plages_frais_positifs` CHECK (`a_partir_de` >= 0 AND `valeur` >= 0);
ALTER TABLE `plages_frais` ADD CONSTRAINT `plages_frais_pourcentage_plage` CHECK (`type` <> 'PERCENT' OR `valeur` <= 100);
