/** The user's memory preferences: salience.md in the memory directory. */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "./logger.ts";

/** Salience profile filename within the memory workspace directory. */
const SALIENCE_FILENAME = "salience.md";

/** Maximum characters for salience profile content injected into prompts. */
const MAX_SALIENCE_CHARS = 4000;

/** Default salience profile written on first install. */
const DEFAULT_SALIENCE_CONTENT = `# Memory Salience Profile

What to pay attention to and remember long-term.

## High priority
- People: names, relationships, roles, key facts about people mentioned
- Identity: who the user is — background, location, life situation
- Preferences: tastes, values, style, dietary needs, dislikes
- Plans: upcoming events, deadlines, appointments, travel
- Goals: what they're working toward — career, personal, creative
- Relationships: family, friends, colleagues, pets

## Medium priority
- Daily life: routines, recurring patterns, living situation
- Work: job, projects, professional context
- Health: details shared voluntarily
- Hobbies and interests

## Low priority — usually skip
- Transient tasks: what they're currently doing right now
- Pleasantries and small talk
- Information they're just passing through, not about them
`;

/**
 * Read the salience profile from the memory workspace directory.
 * Returns the raw file content (trimmed), or null if the file does not exist
 * or is empty. Uses mtime-based caching to avoid repeated disk I/O.
 */
const salienceCache = new Map<string, { mtimeMs: number; content: string | null }>();

export function readSalienceContent(memoryDir: string, logger?: Logger): string | null {
  const filePath = join(memoryDir, SALIENCE_FILENAME);

  let mtimeMs: number;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch (err: any) {
    if (err?.code !== "ENOENT") {
      logger?.warn(`Failed to stat salience profile ${filePath}: ${err?.message}`);
    }
    salienceCache.delete(filePath);
    return null;
  }

  const cached = salienceCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.content;
  }

  try {
    let content = readFileSync(filePath, "utf-8")
      .replace(/^\uFEFF/, "")
      .trim();
    if (!content) {
      salienceCache.set(filePath, { mtimeMs, content: null });
      return null;
    }
    if (content.length > MAX_SALIENCE_CHARS) {
      logger?.warn(`Salience profile exceeds ${MAX_SALIENCE_CHARS} chars, truncating`);
      content = content.slice(0, MAX_SALIENCE_CHARS);
    }
    salienceCache.set(filePath, { mtimeMs, content });
    return content;
  } catch (err: any) {
    logger?.warn(`Failed to read salience profile ${filePath}: ${err?.message}`);
    salienceCache.delete(filePath);
    return null;
  }
}

/** Create the default profile unless the user already has one. */
export function ensureSalienceFile(memoryDir: string, logger?: Logger): void {
  const filePath = join(memoryDir, SALIENCE_FILENAME);
  if (existsSync(filePath)) return;
  try {
    writeFileSync(filePath, DEFAULT_SALIENCE_CONTENT, "utf-8");
    logger?.info(`Created default salience profile at ${filePath}`);
  } catch (err) {
    logger?.warn(`Failed to create default salience profile: ${String(err)}`);
  }
}
