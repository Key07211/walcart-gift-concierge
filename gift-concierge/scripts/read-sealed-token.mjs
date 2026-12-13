// Step 27, used by push-default-sender.ps1: prints the sealed refresh token (as stored in mail_accounts, so useless
// without MAIL_TOKEN_KEY) of the connected mailbox with the given address, from the local database. Nothing else is
// printed on standard output; the caller captures it and never shows it. Exit 2 when there is no such mailbox.
// Usage: node scripts/read-sealed-token.mjs <database file> <address>
import { DatabaseSync } from "node:sqlite";

const [file, email] = process.argv.slice(2);
if (!file || !email) { console.error("Usage: node scripts/read-sealed-token.mjs <database file> <address>"); process.exit(1); }
let row = null;
try {
  const db = new DatabaseSync(file, { readOnly: true });
  row = db.prepare("SELECT refresh_token_enc FROM mail_accounts WHERE lower(email) = ? ORDER BY connected_at DESC LIMIT 1").get(String(email).trim().toLowerCase());
  db.close();
} catch (error) {
  console.error(`The local database could not be read (${error.code ?? "error"}).`);
  process.exit(1);
}
if (!row?.refresh_token_enc) process.exit(2);
process.stdout.write(row.refresh_token_enc);
