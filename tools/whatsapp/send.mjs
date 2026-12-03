/**
 * Sends the messages in the guest sheet's "WhatsApp" tab from your own number.
 *
 *   npm run preview                 list what would be sent (default)
 *   npm run test -- 98XXXXXXXX      send the first pending message to one number
 *   npm run send                    send all pending messages
 *   npm run confirm-preview         list "ID received" confirmations
 *   npm run confirm                 send those confirmations
 *
 * Uses WhatsApp Web automation, which is against WhatsApp's terms; the random
 * delays lower, but don't remove, the chance of the number being restricted.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const SENT_LOG = fileURLToPath(new URL('./sent.log', import.meta.url));
const MIN_DELAY_S = 20;
const MAX_DELAY_S = 45;
const MAX_CONSECUTIVE_FAILURES = 3;

const { SCRIPT_URL, ADMIN_TOKEN, CHROME_PATH } = process.env;
const sleep = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));

async function callSheet(body) {
  const res = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ token: ADMIN_TOKEN, ...body }) });
  const json = await res.json();
  if (!json.ok) throw new Error(`Sheet request failed: ${json.error}`);
  return json;
}

// Local record, so a failed write back to the sheet can't cause a second send.
const sentLocally = () =>
  new Set(existsSync(SENT_LOG) ? readFileSync(SENT_LOG, 'utf8').split('\n').filter(Boolean) : []);

async function markSent(phone, status) {
  try {
    await callSheet({ action: 'markSent', phone, status });
  } catch (err) {
    console.warn(`  could not update the sheet for ${phone}: ${err.message}`);
  }
}

async function connect() {
  const { default: whatsapp } = await import('whatsapp-web.js');
  const { default: qrcode } = await import('qrcode-terminal');
  const client = new whatsapp.Client({
    authStrategy: new whatsapp.LocalAuth({ dataPath: fileURLToPath(new URL('./.wwebjs_auth', import.meta.url)) }),
    puppeteer: CHROME_PATH ? { executablePath: CHROME_PATH } : {},
  });
  client.on('qr', (qr) => {
    console.log('\nOn your phone: WhatsApp > Settings > Linked devices > Link a device, then scan:\n');
    qrcode.generate(qr, { small: true });
  });
  const ready = new Promise((resolve, reject) => {
    client.once('ready', resolve);
    client.once('auth_failure', (m) => reject(new Error(`WhatsApp login failed: ${m}`)));
  });
  await client.initialize();
  await ready;
  return client;
}

async function send(client, phone, message) {
  const id = await client.getNumberId(phone);
  if (!id) return false;
  await client.sendMessage(id._serialized, message);
  return true;
}

// Asks first, then sends one message at a time with random gaps.
async function sendAll(items, { onSent, onMissing }) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Send ${items.length} WhatsApp messages from your number? Type SEND: `);
  rl.close();
  if (answer.trim() !== 'SEND') return console.log('Cancelled.');

  const client = await connect();
  let failures = 0;
  for (const [i, item] of items.entries()) {
    const label = `[${i + 1}/${items.length}] ${item.name || ''} ${item.phone}`;
    try {
      if (await send(client, item.phone, item.message)) {
        await onSent(item);
        console.log(`${label}: sent`);
      } else {
        await onMissing(item);
        console.log(`${label}: not on WhatsApp`);
      }
      failures = 0;
    } catch (err) {
      console.error(`${label}: failed (${err.message})`);
      if (++failures >= MAX_CONSECUTIVE_FAILURES) {
        console.error('Stopping after repeated failures. Run again later to resume.');
        break;
      }
    }
    if (i < items.length - 1) await sleep(MIN_DELAY_S + Math.random() * (MAX_DELAY_S - MIN_DELAY_S));
  }
  await sleep(5); // let the last message leave before closing the browser
  await client.destroy();
}

async function confirm(shouldSend) {
  const { rows } = await callSheet({ action: 'confirmations' });
  const done = sentLocally();
  const pending = rows.filter((r) => !r.ids.every((id) => done.has(`confirm:${id}`)));
  console.log(`${pending.length} confirmations pending.`);
  if (!pending.length) return;

  if (!shouldSend) {
    for (const r of pending) console.log(`\n${r.phone}\n${r.message}`);
    console.log('\nPreview only. Nothing was sent.');
    return;
  }

  await sendAll(pending, {
    onSent: async (r) => {
      appendFileSync(SENT_LOG, r.ids.map((id) => `confirm:${id}\n`).join(''));
      try {
        await callSheet({ action: 'markConfirmed', ids: r.ids });
      } catch (err) {
        console.warn(`  could not update the sheet for ${r.phone}: ${err.message}`);
      }
    },
    onMissing: async () => {},
  });
}

async function main() {
  if (!SCRIPT_URL || !ADMIN_TOKEN) {
    throw new Error('Set SCRIPT_URL and ADMIN_TOKEN in tools/whatsapp/.env (see .env.example).');
  }
  const [mode, testNumber] = process.argv.slice(2);
  if (mode === '--confirm' || mode === '--confirm-preview') return confirm(mode === '--confirm');

  const { rows } = await callSheet({ action: 'outbox' });
  const done = sentLocally();
  const pending = rows.filter((r) => r.phone && r.message && !r.status && !done.has(r.phone));

  console.log(`${pending.length} pending of ${rows.length} rows.`);
  if (!pending.length) return;

  if (mode === '--test') {
    let phone = String(testNumber || '').replace(/\D/g, '');
    if (phone.length === 10) phone = `91${phone}`;
    if (phone.length < 11) throw new Error('Give the test number: npm run test -- 98XXXXXXXX');
    const client = await connect();
    console.log((await send(client, phone, pending[0].message)) ? `Test sent to ${phone}.` : 'That number is not on WhatsApp.');
    await sleep(5);
    await client.destroy();
    return;
  }

  if (mode !== '--send') {
    for (const r of pending) console.log(`\n${r.phone}  ${r.name}  (covers: ${r.covers})\n${r.message}`);
    console.log('\nPreview only. Nothing was sent.');
    return;
  }

  await sendAll(pending, {
    onSent: async (r) => {
      appendFileSync(SENT_LOG, `${r.phone}\n`);
      await markSent(r.phone, 'Sent');
    },
    onMissing: (r) => markSent(r.phone, 'Not on WhatsApp'),
  });
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
