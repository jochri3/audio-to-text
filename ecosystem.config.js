module.exports = {
  apps: [{
    name: 'audio-to-text',
    script: 'src/app.js',
    cwd: __dirname,
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '512M',
    env: {
      NODE_ENV: 'production',
      PORT: 9000  // App will auto-detect within range [9000,9999]
    },
    env_development: {
      NODE_ENV: 'development',
      PORT: 9000
    },
    error_file: './logs/err.log',
    out_file: './logs/out.log',
    log_file: './logs/combined.log',
    time: true,
    log_date_format: 'YYYY-MM-DD HH:mm Z',
    merge_logs: true,
    min_uptime: '10s',
    max_restarts: 10,
    restart_delay: 4000,
    // Health monitoring
    kill_timeout: 5000,
    listen_timeout: 3000,
    // Node.js options - reduced memory for port range [9000,9999]
    node_args: '--max-old-space-size=512'
  }]
};