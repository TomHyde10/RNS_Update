const fs = require('fs');
const path = require('path');

// Some platforms (e.g. Northflank on certain plans) only support mounting
// secret *files* into the container, not secret environment variables. For
// each of these optional config values, if a real env var isn't already
// set, fall back to reading one from a file named after it under
// SECRET_FILE_DIR (default /etc/secrets) - the file's whole trimmed content
// becomes the value. Mount your secret file at e.g. /etc/secrets/RESEND_API_KEY
// (exact name, no extension) in the platform's UI and this picks it up with
// no environment variable needed at all. A real env var, if set, always wins.
// Required first by server.js and by scripts that need the same config.
const SECRET_FILE_DIR = process.env.SECRET_FILE_DIR || '/etc/secrets';
for (const key of ['RESEND_API_KEY', 'NOTIFY_EMAIL_FROM', 'NOTIFY_EMAIL_TO', 'DATABASE_URL', 'DATABASE_SSL_CA', 'APP_USERNAME', 'APP_PASSWORD', 'VIEW_TOKEN_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'MCP_TOKEN', 'MCP_ALLOW_WRITES', 'EODHD_API_KEY']) {
  if (process.env[key]) continue;
  try {
    // A file written as "NAME=value" (dotenv style) gives just the value.
    const content = fs.readFileSync(path.join(SECRET_FILE_DIR, key), 'utf8').trim();
    process.env[key] = content.startsWith(`${key}=`) ? content.slice(key.length + 1).trim() : content;
  } catch {
    // No secret file for this key - leave it unset, same as not configuring it.
  }
}
