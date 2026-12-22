import crypto from 'node:crypto';
import type { LogEntry } from '../src/xauusd/types.ts';
import { formatDualTimestamp } from '../src/xauusd/timeframes.ts';

const MAX_LOGS = 200;

class StructuredLogger {
  private entries: LogEntry[] = [];

  record(level: LogEntry['level'], scope: string, message: string): LogEntry {
    const dual = formatDualTimestamp(Date.now());
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestampUtc: dual.utc,
      timestampAlgiers: dual.algiers,
      level,
      scope,
      message,
    };
    this.entries.unshift(entry);
    if (this.entries.length > MAX_LOGS) {
      this.entries.length = MAX_LOGS;
    }
    return entry;
  }

  info(scope: string, message: string): LogEntry {
    return this.record('INFO', scope, message);
  }

  warn(scope: string, message: string): LogEntry {
    return this.record('WARN', scope, message);
  }

  error(scope: string, message: string): LogEntry {
    return this.record('ERROR', scope, message);
  }

  getRecent(limit = 40): LogEntry[] {
    return this.entries.slice(0, Math.max(1, Math.min(limit, MAX_LOGS)));
  }
}

export const logger = new StructuredLogger();
