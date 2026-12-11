-- D46 : dépôts par carte bancaire et en crypto (USD) par le partenaire de paiement SasPay.
-- Nouveaux canaux et lignes de frais ; opérateur et numéro facultatifs (mobile money seulement).

-- AlterTable
ALTER TABLE `frais` MODIFY `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'CARD_DEPOSIT', 'CRYPTO_DEPOSIT', 'AGENT_DEPOSIT', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME', 'NFC_PAYMENT') NOT NULL;

-- AlterTable
ALTER TABLE `operations_mobile_money` ADD COLUMN `lien_retour` VARCHAR(500) NULL,
    ADD COLUMN `moyen` ENUM('MOBILE_MONEY', 'CARD', 'CRYPTO') NOT NULL DEFAULT 'MOBILE_MONEY',
    MODIFY `operateur` ENUM('MPESA', 'ORANGE_MONEY', 'AIRTEL_MONEY', 'AFRICELL_MONEY') NULL,
    MODIFY `telephone` VARCHAR(20) NULL;

-- AlterTable
ALTER TABLE `transactions` MODIFY `canal` ENUM('AGENT', 'MOBILE_MONEY', 'CARD', 'CRYPTO') NULL;

-- Données : lignes de frais « Dépôt par carte bancaire » et « Dépôt en crypto » pour chaque devise
-- (plages à définir : aucun frais tant qu'elles ne sont pas renseignées)
INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), 'CARD_DEPOSIT', d.`code`, 'CLIENT', CURRENT_TIMESTAMP(3)
FROM `devises` d
WHERE NOT EXISTS (SELECT 1 FROM `frais` f WHERE f.`operation` = 'CARD_DEPOSIT' AND f.`devise` = d.`code`);

INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), 'CRYPTO_DEPOSIT', d.`code`, 'CLIENT', CURRENT_TIMESTAMP(3)
FROM `devises` d
WHERE NOT EXISTS (SELECT 1 FROM `frais` f WHERE f.`operation` = 'CRYPTO_DEPOSIT' AND f.`devise` = d.`code`);
