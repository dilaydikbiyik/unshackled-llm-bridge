import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HandoffCapsule } from '@domain/bridge/capsule';

/**
 * Local-only file vault under `~/.unshackled/` (override with `UNSHACKLED_HOME`).
 *
 * Stores handoff capsules, relay cursors, and portable persona text as plain
 * JSON/Markdown files with owner-only permissions (`0700` dirs, `0600` files):
 * inspectable, zero external database dependencies, nothing leaves the machine.
 */
export interface VaultStore {
  readonly root: string;
  saveCapsule(capsule: HandoffCapsule): HandoffCapsule;
  getCapsule(id: string): HandoffCapsule | null;
  listCapsules(limit?: number): HandoffCapsule[];
  latestCapsule(target?: string): HandoffCapsule | null;
  markRelayed(capsuleId: string, target: string, lastIndex: number): HandoffCapsule | null;
  getPersona(): string;
  setPersona(text: string): void;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function defaultVaultRoot(): string {
  return process.env['UNSHACKLED_HOME']?.trim() || join(homedir(), '.unshackled');
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'capsule';
}

function writePrivateFile(file: string, content: string): void {
  writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Platforms without POSIX chmod (e.g. Windows) ignore this safely.
  }
}

export function createVaultStore(root = defaultVaultRoot()): VaultStore {
  const capsulesDir = join(root, 'capsules');
  const personaFile = join(root, 'persona.md');

  const ensureDir = (dir: string) => {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore on filesystems that don't support POSIX modes.
    }
  };

  const capsulePath = (id: string) => join(capsulesDir, `${safeId(id)}.json`);

  const readJson = <T>(file: string): T | null => {
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  };

  const writeJson = (file: string, dir: string, value: unknown): void => {
    ensureDir(dir);
    writePrivateFile(file, JSON.stringify(value, null, 2) + '\n');
  };

  const listCapsules = (limit = 30): HandoffCapsule[] => {
    if (!existsSync(capsulesDir)) return [];
    const items: HandoffCapsule[] = [];
    for (const entry of readdirSync(capsulesDir)) {
      if (!entry.endsWith('.json')) continue;
      const capsule = readJson<HandoffCapsule>(join(capsulesDir, entry));
      if (capsule) items.push(capsule);
    }
    return items
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit);
  };

  return {
    root,

    saveCapsule(capsule) {
      writeJson(capsulePath(capsule.id), capsulesDir, capsule);
      return capsule;
    },

    getCapsule(id) {
      return readJson<HandoffCapsule>(capsulePath(id));
    },

    listCapsules,

    latestCapsule(target) {
      const all = listCapsules(100);
      if (!target) return all[0] ?? null;
      return all.find((c) => c.target === target) ?? all[0] ?? null;
    },

    markRelayed(capsuleId, target, lastIndex) {
      if (!target || FORBIDDEN_KEYS.has(target)) return null;
      const capsule = readJson<HandoffCapsule>(capsulePath(capsuleId));
      if (!capsule) return null;
      const prev = Object.prototype.hasOwnProperty.call(capsule.relayedThrough, target)
        ? capsule.relayedThrough[target]
        : undefined;
      if (prev === undefined || lastIndex > prev) {
        capsule.relayedThrough[target] = lastIndex;
        writeJson(capsulePath(capsuleId), capsulesDir, capsule);
      }
      return capsule;
    },

    getPersona() {
      if (!existsSync(personaFile)) return '';
      return readFileSync(personaFile, 'utf8').trim();
    },

    setPersona(text) {
      ensureDir(root);
      writePrivateFile(personaFile, text.trim() + '\n');
    },
  };
}
