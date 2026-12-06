/**
 * State: markets, bets and the signature index, in one JSON file written
 * atomically (temp file + rename). With no data directory it stays in memory.
 * One process is the writer; a production deployment would use a database with
 * a unique index on payment signatures.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bet, Market } from './types.js';

export interface State {
  version: 1;
  markets: Record<string, Market>;
  bets: Record<string, Bet>;
  /** Payment signature -> the bet it paid for. A signature pays for one bet only. */
  signatures: Record<string, string>;
}

export class Store {
  private state: State;
  private readonly file: string | null;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(dataDir: string | null) {
    this.file = dataDir ? join(dataDir, 'state.json') : null;
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    this.state = this.file && existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as State)
      : { version: 1, markets: {}, bets: {}, signatures: {} };
  }

  get data(): State {
    return this.state;
  }

  save(): void {
    if (!this.file) return;
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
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
