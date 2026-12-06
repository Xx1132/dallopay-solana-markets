import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Keypair } from '@solana/web3.js';

const { values } = parseArgs({ options: { out: { type: 'string', default: 'secrets/pool.keypair.json' } } });
const path = resolve(values.out!);
if (!path.endsWith('.keypair.json')) throw new Error('Choose a .keypair.json path so Git ignores the key.');
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const keypair = Keypair.generate();
writeFileSync(path, JSON.stringify(Array.from(keypair.secretKey)), { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ wallet: keypair.publicKey.toBase58(), keypairFile: path, cluster: 'devnet' }, null, 2));
