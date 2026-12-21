import type { AgentId } from './agents';

/**
 * Cross-agent custom skill & instruction portability.
 *
 * Claude Code, Codex CLI, and Antigravity all store custom skills as Markdown
 * files with lightweight YAML frontmatter (`name`, `description`), just in
 * different directories. Parsing and serializing them in pure domain code lets
 * any agent discover, apply, or mirror another agent's skills without manual
 * copy-pasting.
 */
export type SkillOrigin =
  | Extract<AgentId, 'claude-code' | 'codex' | 'antigravity'>
  | 'shared'
  | 'project';

export interface PortableSkill {
  /** Normalized slug identifier (e.g. `code-review`, `deploy-checks`). */
  name: string;
  description: string;
  /** Markdown body without the frontmatter header. */
  body: string;
  origin: SkillOrigin;
  /** Absolute file path where this skill was discovered. */
  sourcePath: string;
}

export function normalizeSkillName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unnamed-skill';
}

/**
 * Parses a Markdown skill file (`SKILL.md` or slash-command `.md`) with
 * optional YAML frontmatter (`--- ... ---`).
 */
export function parseSkillMarkdown(
  raw: string,
  meta: { fallbackName: string; origin: SkillOrigin; sourcePath: string },
): PortableSkill {
  const trimmed = raw.replace(/^\uFEFF/, '');
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(trimmed);

  let name = meta.fallbackName;
  let description = '';
  let body = trimmed.trim();

  if (fmMatch) {
    const frontmatter = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
    const parsed = parseSimpleYaml(frontmatter);
    if (parsed['name']) name = parsed['name'];
    if (parsed['description']) description = parsed['description'];
  }

  if (!description) {
    // Fall back to the first non-heading prose line as a summary.
    const firstLine = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('```'));
    description = firstLine ? firstLine.slice(0, 160) : `Skill imported from ${meta.origin}`;
  }

  return {
    name: normalizeSkillName(name),
    description,
    body,
    origin: meta.origin,
    sourcePath: meta.sourcePath,
  };
}

/**
 * Renders a portable skill into standard `SKILL.md` format compatible with
 * Claude Code (`~/.claude/skills/<name>/SKILL.md`), Codex CLI
 * (`~/.codex/skills/<name>/SKILL.md`), and Antigravity
 * (`~/.gemini/antigravity/skills/<name>/SKILL.md`).
 */
export function renderSkillFile(skill: Pick<PortableSkill, 'name' | 'description' | 'body' | 'origin'>): string {
  const safeDesc = skill.description.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();
  return [
    '---',
    `name: ${normalizeSkillName(skill.name)}`,
    `description: "${safeDesc}"`,
    `synced_from: ${skill.origin}`,
    '---',
    '',
    skill.body.trim(),
    '',
  ].join('\n');
}

/** Minimal single-level YAML key/value parser supporting quoted and folded values. */
function parseSimpleYaml(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  let currentKey: string | null = null;

  for (const line of block.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (currentKey && /^\s+/.test(line)) {
      out[currentKey] = `${out[currentKey] ?? ''} ${line.trim()}`.trim();
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) {
      currentKey = null;
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      out[key] = '';
      currentKey = key;
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
    currentKey = null;
  }
  return out;
}
