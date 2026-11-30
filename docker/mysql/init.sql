-- Exécuté une seule fois, à la création du volume MySQL de DÉVELOPPEMENT.
-- Base dédiée aux tests automatisés (npm test).
CREATE DATABASE IF NOT EXISTS kinpay_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- En local uniquement : droits larges pour « prisma migrate dev » (base fantôme temporaire).
-- Sur le VPS, chaque environnement a un utilisateur limité à sa propre base (voir deploy/provision-vps.sh).
GRANT ALL PRIVILEGES ON *.* TO 'kinpay'@'%';
FLUSH PRIVILEGES;
