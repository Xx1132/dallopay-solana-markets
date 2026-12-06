/**
 * State: markets, bets and the signature index, in one JSON file written
 * atomically (temp file + rename). With no data directory it stays in memory.
 * A SQLite writer reservation limits each data directory to a single running
 * rail. The OS releases the reservation if that process crashes.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import type { Bet, Market } from './types.js';

export interface State {
  version: 1;
  rail?: { cluster: string; poolWallet: string };
  markets: Record<string, Market>;
  bets: Record<string, Bet>;
  /** Payment signature -> the bet it paid for. A signature pays for one bet only. */
  signatures: Record<string, string>;
}

export class Store {
  private state: State;
  private readonly file: string | null;
  private readonly locks = new Map<string, Promise<unknown>>();
  private writeFailed = false;
  private readonly writer: DatabaseSync | null;

  constructor(dataDir: string | null) {
    this.file = dataDir ? join(dataDir, 'state.json') : null;
    this.writer = null;
    if (dataDir) {
      mkdirSync(dataDir, { recursive: true });
      const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
      this.writer = new sqlite.DatabaseSync(join(dataDir, 'writer.sqlite'));
    }
    try {
      this.writer?.exec('BEGIN IMMEDIATE');
      this.state = this.file && existsSync(this.file)
        ? (JSON.parse(readFileSync(this.file, 'utf8')) as State)
        : { version: 1, markets: {}, bets: {}, signatures: {} };
      if (this.state.version !== 1 || !this.state.markets || !this.state.bets || !this.state.signatures) {
        throw new Error('Unrecognized state file.');
      }
    } catch (cause) {
      this.writer?.close();
      throw new Error('Cannot open rail state. Check the state file and that only one rail uses this DATA_DIR.', { cause });
    }
  }

  close(): void {
    this.writeFailed = true;
    this.writer?.close();
  }

  get data(): State {
    if (this.writeFailed) throw new Error('State could not be saved. Fix the data directory and restart the rail.');
    return this.state;
  }

  bind(cluster: string, poolWallet: string): void {
    const markets = Object.values(this.data.markets);
    if ((this.state.rail && (this.state.rail.cluster !== cluster || this.state.rail.poolWallet !== poolWallet)) ||
        markets.some((m) => m.poolWallet !== poolWallet || (m.settlement && m.settlement.plan.cluster !== cluster))) {
      this.close();
      throw new Error('DATA_DIR belongs to a different pool or cluster. Select the matching rail data directory.');
    }
    if (!this.state.rail) {
      this.state.rail = { cluster, poolWallet };
      this.save();
    }
  }

  save(): void {
    if (!this.file) return;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), { flush: true, mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (error) {
      this.writeFailed = true;
      throw error;
    }
  }

  /** Run `task` after every earlier task with the same key has finished. */
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }
}
