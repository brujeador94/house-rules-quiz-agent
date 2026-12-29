import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Creates the .env file with a random staff key. Never touches a file that is already there. */
const target = new URL('../.env', import.meta.url);
if (existsSync(target)) {
  console.log('.env is already there, nothing changed.');
} else {
  const staffKey = randomBytes(24).toString('base64url');
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  writeFileSync(target, example.replace(/^STAFF_API_KEY=[ \t\r]*$/m, `STAFF_API_KEY=${staffKey}`), { mode: 0o600 });
  console.log(`Created .env

Your staff key, for the front desk and the agent dashboard:
  ${staffKey}

Next:
  1. Put GROQ_API_KEY and COHERE_API_KEY in .env, and OPENROUTER_API_KEY as a backup. Without them the app still works, from templates.
  2. npm start`);
}
