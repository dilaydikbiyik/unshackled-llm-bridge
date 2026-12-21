import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  normalizeSkillName,
  parseSkillMarkdown,
  renderSkillFile,
  type PortableSkill,
  type SkillOrigin,
} from '@domain/bridge/skills';
import { defaultVaultRoot } from './store';

export interface SkillDiscoveryOptions {
  homeDir?: string;
  vaultRoot?: string;
  cwd?: string;
  origin?: SkillOrigin;
}

export interface SyncSkillResult {
  written: boolean;
  targetPath: string;
  reason?: 'exists';
}

/**
 * Discovers customized skills and slash-command prompts across Claude Code,
 * Codex CLI, Antigravity, the current project, and the shared `~/.unshackled`
 * skill vault.
 */
export function discoverSkills(options: SkillDiscoveryOptions = {}): PortableSkill[] {
  const home = options.homeDir ?? homedir();
  const vault = options.vaultRoot ?? defaultVaultRoot();
  const cwd = options.cwd;

  const sources: { dir: string; origin: SkillOrigin; mode: 'skill-dirs' | 'flat-md' }[] = [
    { dir: join(home, '.claude', 'skills'), origin: 'claude-code', mode: 'skill-dirs' },
    { dir: join(home, '.claude', 'commands'), origin: 'claude-code', mode: 'flat-md' },
    { dir: join(home, '.codex', 'skills'), origin: 'codex', mode: 'skill-dirs' },
    { dir: join(home, '.gemini', 'config', 'skills'), origin: 'antigravity', mode: 'skill-dirs' },
    { dir: join(home, '.gemini', 'antigravity', 'skills'), origin: 'antigravity', mode: 'skill-dirs' },
    { dir: join(home, '.gemini', 'antigravity', 'global_workflows'), origin: 'antigravity', mode: 'flat-md' },
    { dir: join(vault, 'skills'), origin: 'shared', mode: 'skill-dirs' },
  ];

  if (cwd) {
    sources.push(
      { dir: join(cwd, '.claude', 'skills'), origin: 'project', mode: 'skill-dirs' },
      { dir: join(cwd, '.claude', 'commands'), origin: 'project', mode: 'flat-md' },
      { dir: join(cwd, '.agents', 'skills'), origin: 'project', mode: 'skill-dirs' },
    );
  }

  const found: PortableSkill[] = [];
  const seenPaths = new Set<string>();

  for (const src of sources) {
    if (options.origin && src.origin !== options.origin) continue;
    if (!existsSync(src.dir)) continue;

    let entries: string[];
    try {
      entries = readdirSync(src.dir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = join(src.dir, entry);
      if (src.mode === 'skill-dirs') {
        const skillFile = join(full, 'SKILL.md');
        if (!existsSync(skillFile) || seenPaths.has(skillFile)) continue;
        seenPaths.add(skillFile);
        const parsed = readSkill(skillFile, entry, src.origin);
        if (parsed) found.push(parsed);
      } else if (entry.endsWith('.md')) {
        try {
          if (!statSync(full).isFile()) continue;
        } catch {
          continue;
        }
        if (seenPaths.has(full)) continue;
        seenPaths.add(full);
        const parsed = readSkill(full, basename(entry, '.md'), src.origin);
        if (parsed) found.push(parsed);
      }
    }
  }

  return found.sort((a, b) => a.name.localeCompare(b.name) || a.origin.localeCompare(b.origin));
}

export function findSkill(
  name: string,
  options: SkillDiscoveryOptions = {},
): PortableSkill | null {
  const slug = normalizeSkillName(name);
  const all = discoverSkills(options);
  return all.find((s) => s.name === slug) ?? null;
}

/**
 * Mirrors a skill (e.g. from Claude Code) into another agent's native skill
 * directory (`codex`, `antigravity`, `claude-code`, `shared`, or `project`).
 */
export function syncSkillToTarget(
  skill: PortableSkill,
  target: SkillOrigin,
  options: { homeDir?: string; vaultRoot?: string; cwd?: string; overwrite?: boolean } = {},
): SyncSkillResult {
  const home = options.homeDir ?? homedir();
  const vault = options.vaultRoot ?? defaultVaultRoot();
  const slug = normalizeSkillName(skill.name);

  let targetPath: string;
  switch (target) {
    case 'claude-code':
      targetPath = join(home, '.claude', 'skills', slug, 'SKILL.md');
      break;
    case 'codex':
      targetPath = join(home, '.codex', 'skills', slug, 'SKILL.md');
      break;
    case 'antigravity':
      targetPath = join(home, '.gemini', 'config', 'skills', slug, 'SKILL.md');
      break;
    case 'project':
      if (!options.cwd) throw new Error('cwd is required when syncing to project skills.');
      targetPath = join(options.cwd, '.agents', 'skills', slug, 'SKILL.md');
      break;
    case 'shared':
      targetPath = join(vault, 'skills', slug, 'SKILL.md');
      break;
  }

  if (existsSync(targetPath) && !options.overwrite) {
    return { written: false, targetPath, reason: 'exists' };
  }

  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, renderSkillFile(skill), 'utf8');
  return { written: true, targetPath };
}

function readSkill(filePath: string, fallbackName: string, origin: SkillOrigin): PortableSkill | null {
  try {
    const raw = readFileSync(filePath, 'utf8');
    return parseSkillMarkdown(raw, { fallbackName, origin, sourcePath: filePath });
  } catch {
    return null;
  }
}
