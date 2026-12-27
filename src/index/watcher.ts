import * as fs from 'node:fs';
import * as path from 'node:path';
import type { JambavanIndex } from './indexer';
import type { JambavanConfig } from '../config/jambavan.config';

export interface WatcherStatus {
  running: boolean;
  error?: string;
  filesProcessed: number;
  lastEvent: string | null;
  lastFile: string | null;
}

export class FileWatcher {
  private watcher?: fs.FSWatcher;
  private pending = new Map<string, NodeJS.Timeout>();
  private status: WatcherStatus = { running: false, filesProcessed: 0, lastEvent: null, lastFile: null };

  constructor(private index: JambavanIndex, private config: JambavanConfig) {}

  start(): void {
    if (this.watcher) return;
    delete this.status.error;
    const root = this.config.projectRoot;
    try {
      const watcher = this.watcher = fs.watch(root, { recursive: true }, (_, name) => {
        if (!name || this.watcher !== watcher) return;
        const file = path.resolve(root, name);
        try {
          if (!this.index.shouldIndex(file)) return;
          // Atomic saves generate rename and change events for the same path.
          clearTimeout(this.pending.get(file));
          this.pending.set(file, setTimeout(() => this.update(file), 300));
        } catch (error) { this.failed(error); }
      });
      watcher.on('error', error => {
        if (this.watcher === watcher) this.failed(error);
      });
      this.status.running = true;
    } catch (error) { this.failed(error); }
  }

  private failed(error: unknown): void {
    this.status.error = String(error);
    this.stop();
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
    this.status.running = false;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  getStatus(): WatcherStatus {
    return { ...this.status };
  }

  private update(file: string): void {
    this.pending.delete(file);
    try {
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
          fs.realpathSync(file) === file && this.index.shouldIndex(file)) {
        this.index.indexFile(file, true);
      } else {
        this.index.deleteFile(file);
      }
      this.status.filesProcessed++;
      this.status.lastEvent = new Date().toISOString();
      this.status.lastFile = path.relative(this.config.projectRoot, file);
    } catch (error) { this.failed(error); }
  }
}
