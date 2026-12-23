-- D51 : carte non créée retirée de la liste « Mes cartes » par le titulaire
-- (toujours visible dans la console).

-- AlterTable
ALTER TABLE `cartes_virtuelles` ADD COLUMN `masquee_le` DATETIME(3) NULL;
