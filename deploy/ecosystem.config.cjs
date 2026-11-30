/**
 * Configuration PM2 des deux environnements de l'API sur le VPS (docs/DECISIONS.md, D14-D15).
 * Les secrets ne sont pas ici : chaque processus lit /srv/kinpay/api/<env>/shared/.env.
 */
const ENVIRONMENTS = {
  recette: { port: 3001, appEnv: 'recette' },
  prod: { port: 3000, appEnv: 'production' },
};

module.exports = {
  apps: Object.entries(ENVIRONMENTS).map(([name, { port, appEnv }]) => {
    const base = `/srv/kinpay/api/${name}`;
    return {
      name: `kinpay-api-${name}`,
      cwd: `${base}/current`,
      script: 'dist/server.js',
      // Les variables déjà définies ci-dessous (env) ne sont pas écrasées par le fichier .env.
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
