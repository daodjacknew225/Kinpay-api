-- D50 : crypto money par le partenaire Fondeka (facture crypto et envoi vers une adresse externe).
-- Ligne de frais « Envoi de crypto » ; jeton, quantité, adresse et expiration de la facture.

-- AlterTable
ALTER TABLE `frais` MODIFY `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'CARD_DEPOSIT', 'CRYPTO_DEPOSIT', 'CRYPTO_WITHDRAWAL', 'AGENT_DEPOSIT', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME', 'NFC_PAYMENT') NOT NULL;

-- AlterTable
ALTER TABLE `operations_mobile_money` ADD COLUMN `crypto_devise` VARCHAR(10) NULL,
    ADD COLUMN `crypto_montant` DECIMAL(36, 18) NULL,
    ADD COLUMN `crypto_adresse` VARCHAR(128) NULL,
    ADD COLUMN `expire_le` DATETIME(3) NULL;

-- Données : ligne de frais « Envoi de crypto » pour chaque devise (aucun frais tant que les plages
-- ne sont pas renseignées : 0 par défaut, choix du porteur)
INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), 'CRYPTO_WITHDRAWAL', d.`code`, 'CLIENT', CURRENT_TIMESTAMP(3)
FROM `devises` d
WHERE NOT EXISTS (SELECT 1 FROM `frais` f WHERE f.`operation` = 'CRYPTO_WITHDRAWAL' AND f.`devise` = d.`code`);
