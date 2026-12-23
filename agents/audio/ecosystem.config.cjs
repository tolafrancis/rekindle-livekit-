// PM2 process file — `.cjs` because package.json is "type": "module".
const path = require('path');

module.exports = {
  apps: [
    {
      name: 'rekindle-audio-worker',
      script: 'dist/index.js',
      cwd: __dirname,
      exec_mode: 'fork',
      node_args: `--env-file=${path.join(__dirname, '.env')}`,
      // One instance: jobs are claimed with FOR UPDATE SKIP LOCKED, so more
      // would be safe, but one ffmpeg at a time keeps the VPS free for the
      // caption agent and the translation bot.
      instances: 1,
      autorestart: true,
      max_memory_restart: '512M',
    },
  ],
};
