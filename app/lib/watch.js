// Read-only watcher for one CVT state folder. Never writes, creates or deletes anything in it.
// log/*.jsonl: fs.watch where it works, plus a poll (fs.watch on macOS can miss events or not start when the folder
// does not exist yet). Each file is read from its last offset; a half-written last line waits for its newline.
'use strict';

const fs = require('fs');
const path = require('path');

const POLL_MS = 1500;
const FIRST_READ_MAX = 8 * 1024 * 1024;      // a file's first read starts at most this far from its end
const CHUNK = 1024 * 1024;
const MAX_AGE_MS = 14 * 24 * 3600 * 1000;    // older log files are skipped at start (new appends are still read)

class StateWatcher {
  /** @param {string} dir  @param {{lines:(session:string, lines:object[])=>void, settings:(o:object|null)=>void, lessons:(text:string)=>void}} on */
  constructor(dir, on) {
    this.dir = dir;
    this.logDir = path.join(dir, 'log');
    this.on = on;
    this.files = new Map();        // name -> { offset, rest, busy, again }
    this.small = new Map();        // settings.json / lessons.jsonl / hafiza.md -> "mtime:size"
    this.watchers = [];
    this.timer = null;
    this.stopped = false;
  }

  async start() {
    await this.scan(true);
    await this.readSmall();
    this.tryWatch();
    this.timer = setInterval(() => { this.scan(false); this.readSmall(); this.tryWatch(); }, POLL_MS);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const w of this.watchers) try { w.close(); } catch { /* already closed */ }
    this.watchers = [];
  }

  /** fs.watch on the folder and log/ once they exist; any error leaves the poll alone in charge. */
  tryWatch() {
    if (this.stopped || this.watchers.length >= 2) return;
    const watch = (p, fn) => {
      try {
        const w = fs.watch(p, { persistent: false }, fn);
        w.on('error', () => { try { w.close(); } catch { /* ignore */ } this.watchers = this.watchers.filter(x => x !== w); });
        this.watchers.push(w);
        return true;
      } catch { return false; }
    };
    if (!this.watchers.some(w => w.cvtKind === 'dir') && fs.existsSync(this.dir)) {
      if (watch(this.dir, (_, name) => { if (name === 'settings.json' || name === 'lessons.jsonl' || name === 'hafiza.md') this.readSmall(); if (name === 'log') this.scan(false); }))
        this.watchers[this.watchers.length - 1].cvtKind = 'dir';
    }
    if (!this.watchers.some(w => w.cvtKind === 'log') && fs.existsSync(this.logDir)) {
      if (watch(this.logDir, (_, name) => { if (name && name.endsWith('.jsonl')) this.read(name, false); else this.scan(false); }))
        this.watchers[this.watchers.length - 1].cvtKind = 'log';
    }
  }

  async scan(initial) {
    let names;
    try { names = (await fs.promises.readdir(this.logDir)).filter(n => n.endsWith('.jsonl')); } catch { return; }
    const now = Date.now();
    // Oldest first, so the newest session's lines are ingested last.
    const stats = [];
    for (const n of names) {
      try { stats.push([n, await fs.promises.stat(path.join(this.logDir, n))]); } catch { /* vanished */ }
    }
    stats.sort((a, b) => a[1].mtimeMs - b[1].mtimeMs);
    for (const [n, st] of stats) {
      const f = this.files.get(n);
      if (!f) {
        const skip = initial && now - st.mtimeMs > MAX_AGE_MS;
        this.files.set(n, { offset: skip ? st.size : -1, rest: '', busy: false, again: false });
        if (!skip) await this.read(n, initial);
      } else if (st.size !== f.offset) {
        await this.read(n, initial);
      }
    }
  }

  /** Reads what is new in one log file; serialized per file. */
  async read(name, initial) {
    if (this.stopped || !name.endsWith('.jsonl') || name.includes('/') || name.includes('\\')) return;
    let f = this.files.get(name);
    if (!f) { f = { offset: -1, rest: '', busy: false, again: false }; this.files.set(name, f); }
    if (f.busy) { f.again = true; return; }
    f.busy = true;
    try {
      do {
        f.again = false;
        await this.readOnce(name, f);
      } while (f.again && !this.stopped);
    } finally { f.busy = false; }
  }

  async readOnce(name, f) {
    const p = path.join(this.logDir, name);
    let fh;
    try { fh = await fs.promises.open(p, 'r'); } catch { return; }
    try {
      const { size } = await fh.stat();
      let skipFirst = false;
      if (f.offset < 0) {                       // first read of this file: tail-capped
        f.offset = Math.max(0, size - FIRST_READ_MAX);
        skipFirst = f.offset > 0;
      } else if (size < f.offset) {              // truncated or replaced: start over
        f.offset = 0; f.rest = '';
      }
      if (size === f.offset) return;
      const session = name.replace(/\.jsonl$/, '');
      let text = '';
      while (f.offset < size) {
        const len = Math.min(CHUNK, size - f.offset);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, f.offset);
        if (!bytesRead) break;
        f.offset += bytesRead;
        text += buf.toString('utf8', 0, bytesRead);
      }
      text = f.rest + text;
      const parts = text.split('\n');
      f.rest = parts.pop();                      // no newline yet: kept for the next read
      if (skipFirst) parts.shift();              // the cut first line of a tail read
      const lines = [];
      for (const raw of parts) {
        if (!raw.trim()) continue;
        try { lines.push(JSON.parse(raw)); } catch { /* a bad line is skipped */ }
      }
      if (lines.length && !this.stopped) this.on.lines(session, lines);
    } finally { await fh.close(); }
  }

  async readSmall() {
    for (const name of ['settings.json', 'lessons.jsonl', 'hafiza.md']) {
      const p = path.join(this.dir, name);
      let key = 'missing', text = null;
      try {
        const st = await fs.promises.stat(p);
        key = `${st.mtimeMs}:${st.size}`;
        if (this.small.get(name) === key) continue;
        text = await fs.promises.readFile(p, 'utf8');
      } catch { if (this.small.get(name) === key) continue; }
      this.small.set(name, key);
      if (this.stopped) return;
      if (name === 'settings.json') {
        let o = null; try { o = text == null ? null : JSON.parse(text); } catch { o = null; }
        this.on.settings(o);
      } else if (name === 'hafiza.md') { if (this.on.hafiza) this.on.hafiza(text || ''); }
      else this.on.lessons(text || '');
    }
  }
}

module.exports = { StateWatcher };
