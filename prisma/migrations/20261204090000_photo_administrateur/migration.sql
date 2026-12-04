-- D35 : photo de profil des administrateurs (colonne facultative, aucune donnée modifiée).

-- AlterTable
ALTER TABLE `administrateurs` ADD COLUMN `photo_cle` VARCHAR(255) NULL;
