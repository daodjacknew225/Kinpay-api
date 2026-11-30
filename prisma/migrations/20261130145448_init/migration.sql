-- CreateTable
CREATE TABLE `Admin` (
    `id` CHAR(36) NOT NULL,
    `firstName` VARCHAR(191) NOT NULL,
    `lastName` VARCHAR(191) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `passwordHash` VARCHAR(255) NULL,
    `roleId` CHAR(36) NOT NULL,
    `status` ENUM('ACTIVE', 'INVITED', 'DISABLED') NOT NULL DEFAULT 'INVITED',
    `mustChangePassword` BOOLEAN NOT NULL DEFAULT false,
    `failedLoginCount` INTEGER NOT NULL DEFAULT 0,
    `lockedUntil` DATETIME(3) NULL,
    `lastLoginAt` DATETIME(3) NULL,
    `lastActiveAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Admin_email_key`(`email`),
    INDEX `Admin_roleId_idx`(`roleId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Role` (
    `id` CHAR(36) NOT NULL,
    `key` VARCHAR(191) NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` VARCHAR(200) NULL,
    `isSystem` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Role_key_key`(`key`),
    UNIQUE INDEX `Role_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Permission` (
    `id` CHAR(36) NOT NULL,
    `screen` ENUM('DASHBOARD', 'ACCOUNTS', 'KYC', 'CURRENCIES', 'FEES', 'MODULES', 'ADMINS', 'ROLES', 'AUDIT', 'SUPPORT', 'SITE_CONTENT') NOT NULL,
    `action` ENUM('VIEW', 'EDIT', 'APPROVE', 'DELETE') NOT NULL,

    UNIQUE INDEX `Permission_screen_action_key`(`screen`, `action`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RolePermission` (
    `roleId` CHAR(36) NOT NULL,
    `permissionId` CHAR(36) NOT NULL,

    PRIMARY KEY (`roleId`, `permissionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RefreshToken` (
    `id` CHAR(36) NOT NULL,
    `adminId` CHAR(36) NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `familyId` CHAR(36) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `userAgent` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `RefreshToken_hash_key`(`hash`),
    INDEX `RefreshToken_adminId_idx`(`adminId`),
    INDEX `RefreshToken_familyId_idx`(`familyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdminToken` (
    `id` CHAR(36) NOT NULL,
    `adminId` CHAR(36) NOT NULL,
    `type` ENUM('INVITE', 'PASSWORD_RESET') NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AdminToken_hash_key`(`hash`),
    INDEX `AdminToken_adminId_type_idx`(`adminId`, `type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Account` (
    `id` CHAR(36) NOT NULL,
    `type` ENUM('CLIENT', 'AGENT', 'MERCHANT') NOT NULL,
    `lastName` VARCHAR(191) NULL,
    `firstName` VARCHAR(191) NULL,
    `businessName` VARCHAR(191) NULL,
    `phone` VARCHAR(20) NOT NULL,
    `email` VARCHAR(254) NULL,
    `birthDate` DATE NULL,
    `address` VARCHAR(255) NULL,
    `commune` VARCHAR(191) NULL,
    `city` VARCHAR(191) NULL,
    `status` ENUM('ACTIVE', 'BLOCKED') NOT NULL DEFAULT 'ACTIVE',
    `blockReason` TEXT NULL,
    `blockedAt` DATETIME(3) NULL,
    `kycLevel` INTEGER NOT NULL DEFAULT 0,
    `pinHash` VARCHAR(255) NULL,
    `pinResetRequired` BOOLEAN NOT NULL DEFAULT false,
    `createdById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `lastLoginAt` DATETIME(3) NULL,

    UNIQUE INDEX `Account_phone_key`(`phone`),
    INDEX `Account_type_status_idx`(`type`, `status`),
    INDEX `Account_type_kycLevel_idx`(`type`, `kycLevel`),
    INDEX `Account_type_createdAt_idx`(`type`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `KycSubmission` (
    `id` CHAR(36) NOT NULL,
    `accountId` CHAR(36) NOT NULL,
    `profile` ENUM('CLIENT', 'AGENT', 'MERCHANT') NOT NULL,
    `requestedLevel` INTEGER NOT NULL,
    `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'INFO_REQUESTED') NOT NULL DEFAULT 'PENDING',
    `idType` ENUM('VOTER_CARD', 'PASSPORT', 'DRIVER_LICENSE') NOT NULL,
    `idNumberEncrypted` VARCHAR(255) NOT NULL,
    `idLast4` VARCHAR(4) NOT NULL,
    `checklist` JSON NOT NULL,
    `reason` ENUM('ILLEGIBLE_PHOTO', 'EXPIRED_ID', 'SELFIE_MISMATCH', 'INCONSISTENT_INFO') NULL,
    `reviewedById` CHAR(36) NULL,
    `reviewedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `KycSubmission_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `KycSubmission_accountId_idx`(`accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `KycDocument` (
    `id` CHAR(36) NOT NULL,
    `submissionId` CHAR(36) NOT NULL,
    `kind` ENUM('ID_FRONT', 'ID_BACK', 'SELFIE', 'RCCM') NOT NULL,
    `storageKey` VARCHAR(255) NOT NULL,
    `mimeType` VARCHAR(191) NOT NULL,
    `size` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `KycDocument_storageKey_key`(`storageKey`),
    INDEX `KycDocument_submissionId_idx`(`submissionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `KycLevelLimit` (
    `level` INTEGER NOT NULL,
    `currency` CHAR(3) NOT NULL,
    `perTransaction` DECIMAL(18, 2) NULL,
    `perDay` DECIMAL(18, 2) NULL,
    `maxBalance` DECIMAL(18, 2) NULL,
    `updatedById` CHAR(36) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`level`, `currency`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Currency` (
    `code` CHAR(3) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `symbol` VARCHAR(191) NOT NULL,
    `isDefault` BOOLEAN NOT NULL DEFAULT false,
    `isActive` BOOLEAN NOT NULL DEFAULT true,

    PRIMARY KEY (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExchangeRate` (
    `id` CHAR(36) NOT NULL,
    `base` CHAR(3) NOT NULL,
    `quote` CHAR(3) NOT NULL,
    `buy` DECIMAL(18, 6) NOT NULL,
    `sell` DECIMAL(18, 6) NOT NULL,
    `source` ENUM('MANUAL', 'API') NOT NULL DEFAULT 'MANUAL',
    `createdById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExchangeRate_base_quote_createdAt_idx`(`base`, `quote`, `createdAt` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Fee` (
    `id` CHAR(36) NOT NULL,
    `operation` ENUM('P2P_TRANSFER', 'MERCHANT_PAYMENT', 'MOBILE_MONEY_DEPOSIT', 'MOBILE_MONEY_WITHDRAWAL', 'AGENT_WITHDRAWAL', 'CURRENCY_EXCHANGE', 'BILL_PAYMENT', 'AIRTIME') NOT NULL,
    `currency` CHAR(3) NOT NULL,
    `fixed` DECIMAL(18, 2) NULL,
    `percent` DECIMAL(5, 2) NULL,
    `min` DECIMAL(18, 2) NULL,
    `max` DECIMAL(18, 2) NULL,
    `payer` ENUM('SENDER', 'MERCHANT', 'CLIENT') NOT NULL,
    `updatedById` CHAR(36) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Fee_operation_currency_updatedAt_idx`(`operation`, `currency`, `updatedAt` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Module` (
    `key` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `phase` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `updatedById` CHAR(36) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InternalNote` (
    `id` CHAR(36) NOT NULL,
    `accountId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `body` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `InternalNote_accountId_createdAt_idx`(`accountId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AuditLog` (
    `id` CHAR(36) NOT NULL,
    `adminId` CHAR(36) NULL,
    `type` ENUM('AUTH', 'KYC', 'ACCOUNT', 'SETTINGS', 'ROLES') NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `targetType` VARCHAR(191) NULL,
    `targetId` VARCHAR(191) NULL,
    `targetLabel` VARCHAR(255) NULL,
    `detail` TEXT NULL,
    `before` JSON NULL,
    `after` JSON NULL,
    `ip` VARCHAR(45) NULL,
    `userAgent` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AuditLog_createdAt_idx`(`createdAt` DESC),
    INDEX `AuditLog_adminId_createdAt_idx`(`adminId`, `createdAt`),
    INDEX `AuditLog_type_createdAt_idx`(`type`, `createdAt`),
    INDEX `AuditLog_targetType_targetId_createdAt_idx`(`targetType`, `targetId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SiteSetting` (
    `key` VARCHAR(191) NOT NULL,
    `value` TEXT NULL,
    `updatedById` CHAR(36) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Admin` ADD CONSTRAINT `Admin_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `Role`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RolePermission` ADD CONSTRAINT `RolePermission_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `Role`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RolePermission` ADD CONSTRAINT `RolePermission_permissionId_fkey` FOREIGN KEY (`permissionId`) REFERENCES `Permission`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RefreshToken` ADD CONSTRAINT `RefreshToken_adminId_fkey` FOREIGN KEY (`adminId`) REFERENCES `Admin`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdminToken` ADD CONSTRAINT `AdminToken_adminId_fkey` FOREIGN KEY (`adminId`) REFERENCES `Admin`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `KycSubmission` ADD CONSTRAINT `KycSubmission_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `KycSubmission` ADD CONSTRAINT `KycSubmission_reviewedById_fkey` FOREIGN KEY (`reviewedById`) REFERENCES `Admin`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `KycDocument` ADD CONSTRAINT `KycDocument_submissionId_fkey` FOREIGN KEY (`submissionId`) REFERENCES `KycSubmission`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `KycLevelLimit` ADD CONSTRAINT `KycLevelLimit_currency_fkey` FOREIGN KEY (`currency`) REFERENCES `Currency`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Fee` ADD CONSTRAINT `Fee_currency_fkey` FOREIGN KEY (`currency`) REFERENCES `Currency`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InternalNote` ADD CONSTRAINT `InternalNote_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InternalNote` ADD CONSTRAINT `InternalNote_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `Admin`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AuditLog` ADD CONSTRAINT `AuditLog_adminId_fkey` FOREIGN KEY (`adminId`) REFERENCES `Admin`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────
-- Compléments écrits à la main (non générés par Prisma)
-- ─────────────────────────────────────────────────────────────

-- Journal d'audit append-only : toute modification ou suppression est refusée.
-- (Le serveur doit avoir log_bin_trust_function_creators = 1, voir docs/DECISIONS.md D13.)
CREATE TRIGGER `AuditLog_no_update` BEFORE UPDATE ON `AuditLog` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal d''audit ne peut être ni modifié ni supprimé (UPDATE refusé)';

CREATE TRIGGER `AuditLog_no_delete` BEFORE DELETE ON `AuditLog` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal d''audit ne peut être ni modifié ni supprimé (DELETE refusé)';

-- Niveaux KYC
ALTER TABLE `Account` ADD CONSTRAINT `Account_kycLevel_range` CHECK (`kycLevel` BETWEEN 0 AND 2);
ALTER TABLE `KycSubmission` ADD CONSTRAINT `KycSubmission_requestedLevel_range` CHECK (`requestedLevel` BETWEEN 1 AND 2);
ALTER TABLE `KycSubmission` ADD CONSTRAINT `KycSubmission_idLast4_len` CHECK (CHAR_LENGTH(`idLast4`) = 4);
ALTER TABLE `KycLevelLimit` ADD CONSTRAINT `KycLevelLimit_level_range` CHECK (`level` BETWEEN 0 AND 2);

-- Plafonds positifs
ALTER TABLE `KycLevelLimit` ADD CONSTRAINT `KycLevelLimit_positive` CHECK (
  (`perTransaction` IS NULL OR `perTransaction` >= 0) AND
  (`perDay` IS NULL OR `perDay` >= 0) AND
  (`maxBalance` IS NULL OR `maxBalance` >= 0)
);

-- Taux strictement positifs
ALTER TABLE `ExchangeRate` ADD CONSTRAINT `ExchangeRate_positive` CHECK (`buy` > 0 AND `sell` > 0);

-- Frais : pourcentage entre 0 et 100, montants positifs, minimum ≤ maximum
ALTER TABLE `Fee` ADD CONSTRAINT `Fee_percent_range` CHECK (`percent` IS NULL OR (`percent` >= 0 AND `percent` <= 100));
ALTER TABLE `Fee` ADD CONSTRAINT `Fee_amounts_positive` CHECK (
  (`fixed` IS NULL OR `fixed` >= 0) AND (`min` IS NULL OR `min` >= 0) AND (`max` IS NULL OR `max` >= 0)
);
ALTER TABLE `Fee` ADD CONSTRAINT `Fee_min_le_max` CHECK (`min` IS NULL OR `max` IS NULL OR `min` <= `max`);
