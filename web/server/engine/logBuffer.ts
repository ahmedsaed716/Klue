import { EventEmitter } from 'node:events';
import type { LogEntry, LogLevel } from '../../shared/types.js';

const MAX_LOG_LINES = 500;

export class PortalLogBuffer {
  private readonly entries: LogEntry[] = [];
  private nextId = 1;
  public readonly events = new EventEmitter();

  public log(level: LogLevel, target: string, message: string): LogEntry {
    const entry: LogEntry = {
      id: this.nextId++,
      at: new Date().toISOString(),
      level,
      target,
      message,
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LOG_LINES) {
      this.entries.splice(0, this.entries.length - MAX_LOG_LINES);
    }
    this.events.emit('log', entry);
    return entry;
  }

  public debug(target: string, message: string): void {
    this.log('debug', target, message);
  }

  public info(target: string, message: string): void {
    this.log('info', target, message);
  }

  public warn(target: string, message: string): void {
    this.log('warn', target, message);
  }

  public error(target: string, message: string): void {
    this.log('error', target, message);
  }

  public list(limit = 300): LogEntry[] {
    return this.entries.slice(-Math.min(limit, MAX_LOG_LINES));
  }

  public clear(): void {
    this.entries.length = 0;
  }
}
