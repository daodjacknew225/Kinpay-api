-- D42 : dépôts et retraits (chez un agent ou par mobile money), retrait d'agent ; opération de
-- frais « Dépôt chez un agent » (payée par le client, à définir : sans plage, aucun frais).

-- AlterTable
ALTER TABLE `frais` MODIFY `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'AGENT_DEPOSIT', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME', 'NFC_PAYMENT') NOT NULL;

-- AlterTable
ALTER TABLE `transactions` ADD COLUMN `agent_id` CHAR(36) NULL,
    ADD COLUMN `canal` ENUM('AGENT', 'MOBILE_MONEY') NULL,
    ADD COLUMN `operateur` ENUM('MPESA', 'ORANGE_MONEY', 'AIRTEL_MONEY', 'AFRICELL_MONEY') NULL,
    MODIFY `type` ENUM('AGENT_FUNDING', 'AGENT_DEFUNDING', 'DEPOSIT', 'WITHDRAWAL', 'ADJUSTMENT', 'REVERSAL') NOT NULL;

-- CreateIndex
CREATE INDEX `transactions_agent_id_cree_le_idx` ON `transactions`(`agent_id`, `cree_le`);

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_agent_id_fkey` FOREIGN KEY (`agent_id`) REFERENCES `comptes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Données : ligne de frais « Dépôt chez un agent » pour chaque devise (plages à définir)
INSERT INTO `frais` (`id`, `operation`, `devise`, `paye_par`, `modifie_le`)
SELECT UUID(), 'AGENT_DEPOSIT', d.`code`, 'CLIENT', CURRENT_TIMESTAMP(3)
FROM `devises` d
WHERE NOT EXISTS (SELECT 1 FROM `frais` f WHERE f.`operation` = 'AGENT_DEPOSIT' AND f.`devise` = d.`code`);
