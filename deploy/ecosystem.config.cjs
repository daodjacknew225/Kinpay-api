/**
 * Configuration PM2 de l'API sur le VPS (docs/DECISIONS.md, D14-D15).
 * Chaque environnement est un site ISPConfig et tourne sous l'utilisateur de ce site, avec son propre PM2.
 * Les secrets ne sont pas ici : chaque processus lit <site>/private/api/shared/.env.
 */
const ENVIRONMENTS = {
  recette: { domain: 'recette.kinpay.cd', port: 3101, appEnv: 'recette' },
  prod: { domain: 'admin.kinpay.cd', port: 3100, appEnv: 'production' },
};

module.exports = {
  apps: Object.entries(ENVIRONMENTS).map(([name, { domain, port, appEnv }]) => {
    const base = `/var/www/${domain}/private/api`;
    return {
      name: `kinpay-api-${name}`,
      cwd: `${base}/current`,
      script: 'dist/server.js',
      // Les variables définies ci-dessous (env) ne sont pas écrasées par le fichier .env.
      node_args: `--env-file=${base}/shared/.env`,
      env: { NODE_ENV: 'production', APP_ENV: appEnv, API_PORT: String(port) },
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '400M',
      kill_timeout: 10000,
      time: true,
      out_file: `${base}/shared/logs/api.out.log`,
      error_file: `${base}/shared/logs/api.err.log`,
    };
  }),
};
