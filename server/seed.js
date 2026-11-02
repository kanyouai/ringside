// Creates the admin user from ADMIN_EMAIL / ADMIN_PASSWORD in .env.
//   npm run seed            create the admin if missing
//   npm run seed -- --reset also reset the admin password to the .env value
import { ensureAdmin } from './users.js';

console.log(ensureAdmin({ reset: process.argv.includes('--reset') }));
