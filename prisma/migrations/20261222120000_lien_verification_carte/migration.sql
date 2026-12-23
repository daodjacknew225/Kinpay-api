-- D51 : lien de fin de vérification d'identité renvoyé par l'émetteur au dépôt du dossier
-- (`completion_link`). Le titulaire l'ouvre pour terminer sa vérification chez l'émetteur.

-- AlterTable
ALTER TABLE `titulaires_cartes` ADD COLUMN `lien_verification` VARCHAR(1000) NULL;
