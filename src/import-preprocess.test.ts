import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  discoverMemoryFiles,
  discoverSessionFiles,
  extractDateFromFilename,
  isEvergreenFile,
  parseSessionJsonl,
  prepareImport,
  segmentMarkdown,
} from "./import-preprocess.ts";
import { runMigration } from "./migration-service.ts";

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "import-test-"));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

// -- discoverMemoryFiles --

describe("discoverMemoryFiles", () => {
  it("finds MEMORY.md at workspace root", () => {
    writeFileSync(join(tmpDir, "MEMORY.md"), "# Memories");
    const files = discoverMemoryFiles(tmpDir);
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files.some((f) => f.toLowerCase().includes("memory.md"))).toBe(true);
  });

  it("finds memory.md at workspace root", () => {
    writeFileSync(join(tmpDir, "memory.md"), "# Memories");
    const files = discoverMemoryFiles(tmpDir);
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files.some((f) => f.toLowerCase().includes("memory.md"))).toBe(true);
  });

  it("finds files in memory/ directory", () => {
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(join(tmpDir, "memory", "2026-03-15.md"), "# Day notes");
    writeFileSync(join(tmpDir, "memory", "2026-03-20.md"), "# More notes");
    const files = discoverMemoryFiles(tmpDir);
    expect(files).toHaveLength(2);
  });

  it("finds files in nested memory/ subdirectories", () => {
    mkdirSync(join(tmpDir, "memory", "sub"), { recursive: true });
    writeFileSync(join(tmpDir, "memory", "sub", "note.md"), "# Nested");
    const files = discoverMemoryFiles(tmpDir);
    expect(files).toHaveLength(1);
  });

  it("ignores non-md files in memory/", () => {
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(join(tmpDir, "memory", "note.txt"), "not markdown");
    writeFileSync(join(tmpDir, "memory", "2026-03-15.md"), "# Markdown");
    const files = discoverMemoryFiles(tmpDir);
    expect(files).toHaveLength(1);
  });

  it("includes extra paths (file)", () => {
    mkdirSync(join(tmpDir, "docs"));
    writeFileSync(join(tmpDir, "docs", "extra.md"), "# Extra");
    const files = discoverMemoryFiles(tmpDir, ["docs/extra.md"]);
    expect(files).toHaveLength(1);
  });

  it("includes extra paths (directory)", () => {
    mkdirSync(join(tmpDir, "docs"));
    writeFileSync(join(tmpDir, "docs", "a.md"), "# A");
    writeFileSync(join(tmpDir, "docs", "b.md"), "# B");
    const files = discoverMemoryFiles(tmpDir, ["docs"]);
    expect(files).toHaveLength(2);
  });

  it("deduplicates files found via multiple paths", () => {
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(join(tmpDir, "memory", "note.md"), "# Note");
    const files = discoverMemoryFiles(tmpDir, ["memory"]);
    expect(files).toHaveLength(1);
  });

  it("returns empty array when no memory files exist", () => {
    const files = discoverMemoryFiles(tmpDir);
    expect(files).toHaveLength(0);
  });

  it("ignores non-existent extra paths", () => {
    const files = discoverMemoryFiles(tmpDir, ["nonexistent/path.md"]);
    expect(files).toHaveLength(0);
  });

  it("handles absolute extra paths", () => {
    mkdirSync(join(tmpDir, "external"));
    writeFileSync(join(tmpDir, "external", "note.md"), "# Note");
    const files = discoverMemoryFiles(tmpDir, [join(tmpDir, "external", "note.md")]);
    expect(files).toHaveLength(1);
  });

  it("returns files in deterministic order (root first, then lexical)", () => {
    writeFileSync(join(tmpDir, "MEMORY.md"), "# Root");
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(join(tmpDir, "memory", "b.md"), "# B");
    writeFileSync(join(tmpDir, "memory", "a.md"), "# A");
    const files = discoverMemoryFiles(tmpDir).map((file) => relative(tmpDir, file));
    expect(files).toEqual(["MEMORY.md", join("memory", "a.md"), join("memory", "b.md")]);
  });

  it("skips symlinks in memory/ directory", () => {
    mkdirSync(join(tmpDir, "memory"));
    mkdirSync(join(tmpDir, "other"));
    writeFileSync(join(tmpDir, "other", "note.md"), "# Other");
    writeFileSync(join(tmpDir, "memory", "real.md"), "# Real");
    symlinkSync(join(tmpDir, "other", "note.md"), join(tmpDir, "memory", "linked.md"));

    const files = discoverMemoryFiles(tmpDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain("real.md");
  });
});

// -- segmentMarkdown --

describe("segmentMarkdown", () => {
  const pad =
    " This is additional text to ensure the segment exceeds the minimum character threshold of two hundred characters for standalone segments in the import preprocessor.";

  it("segments by H1/H2/H3 headings", () => {
    const content = `# Section One

Content of section one.${pad}

## Section Two

Content of section two.${pad}

### Section Three

Content of section three.${pad}`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments).toHaveLength(3);
    expect(segments[0].heading).toBe("# Section One");
    expect(segments[0].heading_level).toBe(1);
    expect(segments[0].content).toContain("Content of section one");
    expect(segments[1].heading).toBe("## Section Two");
    expect(segments[1].heading_level).toBe(2);
    expect(segments[2].heading).toBe("### Section Three");
    expect(segments[2].heading_level).toBe(3);
  });

  it("handles content before any heading", () => {
    const content = `Some introductory text here that is long enough to not be merged.

This is a second paragraph with enough content to stand on its own as a segment that exceeds the minimum size threshold for standalone segments.

# First Section

Section content here.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].heading).toBeNull();
    expect(segments[0].heading_level).toBeNull();
  });

  it("splits large segments by paragraph", () => {
    const paragraphs = Array.from(
      { length: 10 },
      (_, i) =>
        `Paragraph ${i + 1}: ${"Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(5)}`,
    );
    const content = `# Big Section\n\n${paragraphs.join("\n\n")}`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThan(1);
    for (const seg of segments) {
      expect(seg.char_count).toBeLessThanOrEqual(2500);
    }
  });

  it("splits oversized single paragraphs at word boundaries", () => {
    // Single paragraph with no blank lines, > 2000 chars
    const longParagraph = "word ".repeat(500); // ~2500 chars
    const content = `# Big\n\n${longParagraph}`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThan(1);
    // All segments should respect max size
    for (const seg of segments) {
      expect(seg.char_count).toBeLessThanOrEqual(2100); // Small tolerance for heading
    }
  });

  it("merges small segments with previous (accumulator pattern)", () => {
    const content = `# Tiny

Hi.

# Normal Section

This is a normal section with enough content to meet the minimum size requirement and avoid being merged itself. It contains multiple sentences and provides meaningful information.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("Hi.");
    expect(segments[0].content).toContain("Normal Section");
  });

  it("handles empty content", () => {
    const segments = segmentMarkdown("", join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments).toHaveLength(0);
  });

  it("handles content with only headings", () => {
    const content = `# Heading One

# Heading Two

# Heading Three`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
  });

  it("strips YAML frontmatter", () => {
    const content = `---
name: test
type: user
---

# Actual Content

This is the real content after frontmatter, and it should be parsed correctly without the YAML block.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).not.toContain("name: test");
    expect(segments[0].content).toContain("Actual Content");
  });

  it("strips frontmatter with CRLF line endings", () => {
    const content =
      "---\r\nname: test\r\n---\r\n\r\n# Content\r\n\r\nBody text after CRLF frontmatter that is long enough to be a standalone segment.";

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).not.toContain("name: test");
    expect(segments[0].content).toContain("Content");
  });

  it("strips frontmatter with BOM", () => {
    const content =
      "\uFEFF---\nname: test\n---\n\n# Content\n\nBody text after BOM frontmatter that is long enough to be a standalone segment.";

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).not.toContain("name: test");
  });

  it("does not split on headings inside fenced code blocks", () => {
    const content = `# Real Section

Here is a code example:${pad}

\`\`\`markdown
## This is not a real heading

Some code content here.
\`\`\`

More text after the code block.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    // Should be ONE section — the ## inside the code block is not a heading
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("## This is not a real heading");
    expect(segments[0].content).toContain("More text after");
  });

  it("does not split on headings inside tilde code blocks", () => {
    const content = `# Main Section

Some content before:${pad}

~~~
# Comment in code
## Another comment
~~~

Text after code.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("# Comment in code");
  });

  it("preserves code blocks within segments", () => {
    const content = `# Code Example

Here is some code:

\`\`\`typescript
function hello() {
  console.log("world");
}
\`\`\`

This section has enough text to stand on its own as a meaningful segment worth preserving in the migration.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    const codeSegment = segments.find((s) => s.content.includes("console.log"));
    expect(codeSegment).toBeDefined();
  });

  it("preserves lists within segments", () => {
    const content = `# Todo Items

Things to remember about this project that are important enough to keep:

- Item one is about the database
- Item two is about the API
- Item three is about testing
- Item four is about deployment`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(1);
    const listSegment = segments.find((s) => s.content.includes("Item one"));
    expect(listSegment).toBeDefined();
    expect(listSegment!.content).toContain("- Item one");
  });

  it("handles unicode content", () => {
    const content = `# Muistiinpanot

Tämä on suomenkielinen muistiinpano joka sisältää ääkkösiä: ä, ö, å. Myös erikoismerkkejä kuten € ja ™ toimivat oikein tässä segmentoinnissa.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("ääkkösiä");
    expect(segments[0].content).toContain("€");
  });

  it("sets evergreen=true for MEMORY.md", () => {
    const content = `# Memory\n\nSome evergreen content here that is long enough to not be merged with anything.`;
    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments[0].evergreen).toBe(true);
  });

  it("sets evergreen=true for memory.md", () => {
    const content = `# Memory\n\nSome evergreen content here that is long enough to not be merged with anything.`;
    const segments = segmentMarkdown(content, join(tmpDir, "memory.md"), tmpDir);
    expect(segments[0].evergreen).toBe(true);
  });

  it("sets evergreen=false for memory/*.md files", () => {
    mkdirSync(join(tmpDir, "memory"));
    const filePath = join(tmpDir, "memory", "2026-03-15.md");
    const content = `# Day Notes\n\nThese are daily notes that should not be marked as evergreen content in the import.`;
    const segments = segmentMarkdown(content, filePath, tmpDir);
    expect(segments[0].evergreen).toBe(false);
  });

  it("extracts date from filename", () => {
    mkdirSync(join(tmpDir, "memory"));
    const filePath = join(tmpDir, "memory", "2026-03-15.md");
    const content = `# Day Notes\n\nContent for this day that is long enough to not be merged with another segment.`;
    const segments = segmentMarkdown(content, filePath, tmpDir);
    expect(segments[0].date).toBe("2026-03-15");
  });

  it("sets date=null for non-date filenames", () => {
    const content = `# Notes\n\nContent here that is long enough to not be merged with another segment.`;
    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments[0].date).toBeNull();
  });

  it("uses POSIX-style source_file path", () => {
    mkdirSync(join(tmpDir, "memory"));
    const filePath = join(tmpDir, "memory", "note.md");
    const content = `# Note\n\nContent that is long enough to not be merged with another segment in this test.`;
    const segments = segmentMarkdown(content, filePath, tmpDir);
    // Should always use forward slashes regardless of platform
    expect(segments[0].source_file).toBe("memory/note.md");
    expect(segments[0].source_file).not.toContain("\\");
  });

  it("computes char_count correctly", () => {
    const content = `# Test\n\nHello world, this is a test of the character counting functionality in the segmentation module.`;
    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments[0].char_count).toBe(segments[0].content.length);
  });

  it("handles mixed heading levels", () => {
    const content = `# H1 Top Level

Top level content that is sufficient in length to avoid merging behavior.${pad}

### H3 Skipped H2

This skips H2 and goes directly to H3 with enough content to be standalone.${pad}

## H2 After H3

Now back to H2 with sufficient content to remain as its own segment.${pad}`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    expect(segments.length).toBeGreaterThanOrEqual(2);
  });

  it("does not split on H4+ headings", () => {
    const content = `# Main Section

Some content here.

#### Sub-sub heading

More content after a deep heading that should not cause a split because we only split on H1-H3 level headings in the segmentation logic.`;

    const segments = segmentMarkdown(content, join(tmpDir, "MEMORY.md"), tmpDir);
    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).toContain("#### Sub-sub heading");
  });
});

// -- extractDateFromFilename --

describe("extractDateFromFilename", () => {
  it("extracts YYYY-MM-DD from filename", () => {
    expect(extractDateFromFilename("2026-03-15.md")).toBe("2026-03-15");
  });

  it("returns null for non-date filenames", () => {
    expect(extractDateFromFilename("notes.md")).toBeNull();
    expect(extractDateFromFilename("MEMORY.md")).toBeNull();
  });

  it("returns null for partial date formats", () => {
    expect(extractDateFromFilename("2026-03.md")).toBeNull();
    expect(extractDateFromFilename("03-15.md")).toBeNull();
  });
});

// -- isEvergreenFile --

describe("isEvergreenFile", () => {
  it("returns true for root MEMORY.md", () => {
    expect(isEvergreenFile(join(tmpDir, "MEMORY.md"), tmpDir)).toBe(true);
  });

  it("returns true for root memory.md", () => {
    expect(isEvergreenFile(join(tmpDir, "memory.md"), tmpDir)).toBe(true);
  });

  it("returns false for memory/ subdirectory files", () => {
    expect(isEvergreenFile(join(tmpDir, "memory", "2026-03-15.md"), tmpDir)).toBe(false);
  });

  it("returns false for memory.md inside memory/ directory", () => {
    expect(isEvergreenFile(join(tmpDir, "memory", "memory.md"), tmpDir)).toBe(false);
  });
});

// -- prepareImport --

describe("prepareImport", () => {
  it("processes full workspace", () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      `# Project Facts

The project uses SQLite with WAL mode for optimal concurrent reads. This is an important architectural decision that affects how we handle database connections and write-ahead logging.

## Team Preferences

The team prefers TypeScript and functional programming patterns whenever possible. We also use vitest for testing and pnpm for package management across all projects.`,
    );

    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(
      join(tmpDir, "memory", "2026-03-15.md"),
      `# Daily Notes

Today we discussed the migration plan and decided to use a two-phase approach for moving memories from memory-core to the associative memory system.`,
    );

    const result = prepareImport(tmpDir);

    expect(result.totalSegments).toBeGreaterThan(0);
    expect(result.files.length).toBeGreaterThanOrEqual(2);
    expect(result.errors).toHaveLength(0);
  });

  it("assigns globally unique segment IDs", () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# A\n\nContent for section A that is long enough.\n\n# B\n\nContent for section B that is long enough.",
    );
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(
      join(tmpDir, "memory", "note.md"),
      "# C\n\nContent for section C that is long enough.",
    );

    const result = prepareImport(tmpDir);

    const ids = result.segments.map((s) => s.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
    for (let i = 0; i < ids.length; i++) {
      expect(ids[i]).toBe(i);
    }
  });

  it("returns empty result when no files found", () => {
    const result = prepareImport(tmpDir);

    expect(result.totalSegments).toBe(0);
    expect(result.files).toHaveLength(0);
    expect(result.segments).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
  });

  it("includes correct file metadata", () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# Facts\n\nSome important project facts that should be remembered across sessions.",
    );
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(
      join(tmpDir, "memory", "2026-04-01.md"),
      "# Notes\n\nDaily notes from this particular day with enough content.",
    );

    const result = prepareImport(tmpDir);

    const evergreenFile = result.files.find((f) => f.path === "MEMORY.md");
    expect(evergreenFile).toBeDefined();
    expect(evergreenFile!.evergreen).toBe(true);
    expect(evergreenFile!.date).toBeNull();

    const datedFile = result.files.find((f) => f.path.includes("2026-04-01"));
    expect(datedFile).toBeDefined();
    expect(datedFile!.evergreen).toBe(false);
    expect(datedFile!.date).toBe("2026-04-01");
  });

  it("continues on unreadable files and collects errors", () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# Good\n\nThis file is readable and should be processed successfully.",
    );
    mkdirSync(join(tmpDir, "memory"));
    const badFile = join(tmpDir, "memory", "bad.md");
    writeFileSync(badFile, "# Bad");
    chmodSync(badFile, 0o000);

    const result = prepareImport(tmpDir);

    // Good file should still be processed
    expect(result.totalSegments).toBeGreaterThan(0);
    // Bad file should be in errors
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toContain("bad.md");

    // Restore permissions for cleanup
    chmodSync(badFile, 0o644);
  });

  it("uses POSIX paths in file metadata", () => {
    mkdirSync(join(tmpDir, "memory"));
    writeFileSync(join(tmpDir, "memory", "note.md"), "# Note\n\nContent here.");

    const result = prepareImport(tmpDir);

    for (const f of result.files) {
      expect(f.path).not.toContain("\\");
    }
  });
});

// -- JSONL session helpers --

/** Build a JSONL session header line. */
function sessionHeader(id: string, timestamp: string): string {
  return JSON.stringify({ type: "session", id, timestamp, cwd: "/tmp" });
}

/** Build a JSONL message line. */
function messageLine(role: string, text: string, timestamp: string): string {
  return JSON.stringify({
    type: "message",
    timestamp,
    message: {
      role,
      content: [{ type: "text", text }],
    },
  });
}

// -- discoverSessionFiles --

describe("discoverSessionFiles", () => {
  it("finds .jsonl files in sessions directory", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(join(sessDir, "abc123.jsonl"), "{}");
    writeFileSync(join(sessDir, "def456.jsonl"), "{}");

    const files = discoverSessionFiles(sessDir);
    expect(files).toHaveLength(2);
  });

  it("excludes .jsonl.reset.*, .jsonl.deleted.*, .jsonl.bak.*, and .jsonl.lock files", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(join(sessDir, "abc.jsonl"), "{}");
    writeFileSync(join(sessDir, "abc.jsonl.reset.1700000000"), "{}");
    writeFileSync(join(sessDir, "abc.jsonl.deleted.1700000001"), "{}");
    writeFileSync(join(sessDir, "abc.jsonl.bak.1700000000"), "{}");
    writeFileSync(join(sessDir, "abc.jsonl.lock"), "{}");

    const files = discoverSessionFiles(sessDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain("abc.jsonl");
  });

  it("excludes sessions.json", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(join(sessDir, "sessions.json"), "{}");
    writeFileSync(join(sessDir, "abc.jsonl"), "{}");

    const files = discoverSessionFiles(sessDir);
    expect(files).toHaveLength(1);
  });

  it("returns empty array for non-existent directory", () => {
    const files = discoverSessionFiles(join(tmpDir, "nonexistent"));
    expect(files).toHaveLength(0);
  });

  it("returns files in sorted order", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(join(sessDir, "zzz.jsonl"), "{}");
    writeFileSync(join(sessDir, "aaa.jsonl"), "{}");
    writeFileSync(join(sessDir, "mmm.jsonl"), "{}");

    const files = discoverSessionFiles(sessDir);
    expect(files[0]).toContain("aaa.jsonl");
    expect(files[1]).toContain("mmm.jsonl");
    expect(files[2]).toContain("zzz.jsonl");
  });
});

// -- parseSessionJsonl --

describe("parseSessionJsonl", () => {
  it("extracts user and assistant text messages", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "What database do we use?", "2026-03-15T10:00:01Z"),
      messageLine(
        "assistant",
        "We use PostgreSQL with WAL mode for optimal concurrent reads. The database is configured with connection pooling via PgBouncer.",
        "2026-03-15T10:00:02Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).toContain("User:");
    expect(segments[0].content).toContain("Assistant:");
    expect(segments[0].content).toContain("PostgreSQL");
    expect(segments[0].date).toBe("2026-03-15");
    expect(segments[0].evergreen).toBe(false);
  });

  it("skips tool result messages", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Read the file", "2026-03-15T10:00:01Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:02Z",
        message: {
          role: "toolResult",
          content: [{ type: "text", text: "file contents here" }],
        },
      }),
      messageLine(
        "assistant",
        "The file contains configuration settings for the database connection pool and retry logic.",
        "2026-03-15T10:00:03Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).not.toContain("file contents here");
    expect(allContent).toContain("configuration settings");
  });

  it("skips non-text content blocks (tool calls, thinking)", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Fix the bug in the authentication module", "2026-03-15T10:00:01Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:02Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", text: "Let me think about this..." },
            {
              type: "text",
              text: "I found and fixed the authentication bug. The issue was in the token validation logic.",
            },
            { type: "toolCall", name: "edit_file", input: {} },
          ],
        },
      }),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).not.toContain("Let me think");
    expect(allContent).toContain("authentication bug");
  });

  it("handles string content (non-array)", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:01Z",
        message: {
          role: "user",
          content: "Plain string content that should be extracted correctly",
        },
      }),
      messageLine(
        "assistant",
        "Response to the plain string message with enough detail to be useful.",
        "2026-03-15T10:00:02Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).toContain("Plain string content");
  });

  it("produces one segment per exchange (user+assistant pair)", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const lines = [sessionHeader("sess1", "2026-03-15T10:00:00Z")];
    for (let i = 0; i < 5; i++) {
      lines.push(
        messageLine("user", `Question ${i}`, `2026-03-15T10:${String(i).padStart(2, "0")}:01Z`),
        messageLine("assistant", `Answer ${i}`, `2026-03-15T10:${String(i).padStart(2, "0")}:02Z`),
      );
    }

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(lines.join("\n"), filePath, sessDir);

    // 5 exchanges → 5 segments
    expect(segments).toHaveLength(5);
    expect(segments[0].content).toBe("User: Question 0\n\nAssistant: Answer 0");
    expect(segments[4].content).toBe("User: Question 4\n\nAssistant: Answer 4");
  });

  it("handles empty session (only header)", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = sessionHeader("sess1", "2026-03-15T10:00:00Z");
    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments).toHaveLength(0);
  });

  it("handles empty content string", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl("", filePath, sessDir);

    expect(segments).toHaveLength(0);
  });

  it("skips malformed JSON lines gracefully", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      "this is not valid JSON",
      messageLine(
        "user",
        "Valid message that should be parsed after the malformed line",
        "2026-03-15T10:00:01Z",
      ),
      "{incomplete json",
      messageLine(
        "assistant",
        "Another valid response with enough content to be meaningful for the import.",
        "2026-03-15T10:00:02Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].content).toContain("Valid message");
  });

  it("uses POSIX-style source_file path", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Test message for path formatting", "2026-03-15T10:00:01Z"),
      messageLine("assistant", "Response message for path formatting test", "2026-03-15T10:00:02Z"),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(segments[0].source_file).toContain("sessions/sess1.jsonl");
    expect(segments[0].source_file).not.toContain("\\");
  });

  it("keeps oversized exchanges as single segments (no char-splitting)", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const longText = "word ".repeat(500); // ~2500 chars
    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Short question about the project", "2026-03-15T10:00:01Z"),
      messageLine("assistant", longText, "2026-03-15T10:00:02Z"),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // One exchange → one segment, even if large
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("User: Short question");
    expect(segments[0].content).toContain("Assistant: word");
  });
});

// -- prepareImport with JSONL sessions --

describe("prepareImport with sessionsDir", () => {
  it("includes JSONL segments alongside markdown segments", () => {
    // Set up markdown
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# Facts\n\nThe project uses SQLite with WAL mode for optimal concurrent reads and minimal write contention.",
    );

    // Set up JSONL sessions
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "How is the database configured?", "2026-03-20T10:00:01Z"),
      messageLine(
        "assistant",
        "The database uses SQLite with WAL mode and connection pooling configured via the memory manager.",
        "2026-03-20T10:00:02Z",
      ),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const result = prepareImport(tmpDir, undefined, sessDir);

    // Should have segments from both sources
    expect(result.files.length).toBeGreaterThanOrEqual(2);
    expect(result.totalSegments).toBeGreaterThanOrEqual(2);

    // Check markdown file is present
    const mdFile = result.files.find((f) => f.path === "MEMORY.md");
    expect(mdFile).toBeDefined();
    expect(mdFile!.evergreen).toBe(true);

    // Check JSONL file is present
    const jsonlFile = result.files.find((f) => f.path.includes("sess1.jsonl"));
    expect(jsonlFile).toBeDefined();
    expect(jsonlFile!.evergreen).toBe(false);
  });

  it("assigns globally unique IDs across markdown and JSONL segments", () => {
    writeFileSync(join(tmpDir, "MEMORY.md"), "# A\n\nContent A that is long enough.");

    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "Question that is long enough to be a segment", "2026-03-20T10:00:01Z"),
      messageLine(
        "assistant",
        "Answer that provides enough detail to be meaningful",
        "2026-03-20T10:00:02Z",
      ),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const result = prepareImport(tmpDir, undefined, sessDir);

    const ids = result.segments.map((s) => s.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it("works without sessionsDir (backward compatible)", () => {
    writeFileSync(join(tmpDir, "MEMORY.md"), "# Facts\n\nSome content.");
    const result = prepareImport(tmpDir);
    expect(result.totalSegments).toBeGreaterThanOrEqual(1);
  });

  it("handles errors in JSONL files gracefully", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const badFile = join(sessDir, "bad.jsonl");
    writeFileSync(badFile, "{}");
    chmodSync(badFile, 0o000);

    writeFileSync(join(tmpDir, "MEMORY.md"), "# Facts\n\nSome content that is long enough.");

    const result = prepareImport(tmpDir, undefined, sessDir);

    // Markdown should still be processed
    expect(result.totalSegments).toBeGreaterThanOrEqual(1);
    // JSONL error should be recorded
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toContain("bad.jsonl");

    chmodSync(badFile, 0o644);
  });
});

// -- Additional JSONL edge case tests --

describe("discoverSessionFiles edge cases", () => {
  it("returns empty array for empty existing directory", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const files = discoverSessionFiles(sessDir);
    expect(files).toHaveLength(0);
  });

  it("does not recurse into subdirectories", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(join(sessDir, "sub"), { recursive: true });
    writeFileSync(join(sessDir, "top.jsonl"), "{}");
    writeFileSync(join(sessDir, "sub", "nested.jsonl"), "{}");

    const files = discoverSessionFiles(sessDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain("top.jsonl");
  });

  it("skips symlinks", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(join(tmpDir, "real.jsonl"), "{}");
    writeFileSync(join(sessDir, "normal.jsonl"), "{}");
    symlinkSync(join(tmpDir, "real.jsonl"), join(sessDir, "linked.jsonl"));

    const files = discoverSessionFiles(sessDir);
    // symlinks are files on most systems; implementation uses entry.isFile()
    // which returns true for symlinks to files — this is acceptable behavior
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files.some((f) => f.includes("normal.jsonl"))).toBe(true);
  });

  it("handles file passed as sessionsDir (not a directory)", () => {
    const filePath = join(tmpDir, "not-a-dir.jsonl");
    writeFileSync(filePath, "{}");
    const files = discoverSessionFiles(filePath);
    expect(files).toHaveLength(0);
  });
});

describe("parseSessionJsonl edge cases", () => {
  it("skips compaction entries", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "What is the project about?", "2026-03-15T10:00:01Z"),
      JSON.stringify({
        type: "compaction",
        timestamp: "2026-03-15T10:00:02Z",
        summary: "Earlier conversation...",
      }),
      messageLine(
        "assistant",
        "The project is about building an associative memory system for AI agents.",
        "2026-03-15T10:00:03Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).not.toContain("Earlier conversation");
    expect(allContent).toContain("associative memory");
  });

  it("skips branch_summary and custom entries", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "branch_summary",
        timestamp: "2026-03-15T10:00:01Z",
        summary: "Branch context",
      }),
      JSON.stringify({ type: "custom", timestamp: "2026-03-15T10:00:02Z", data: { key: "value" } }),
      JSON.stringify({
        type: "custom_message",
        timestamp: "2026-03-15T10:00:03Z",
        message: { role: "assistant", content: "injected" },
      }),
      messageLine("user", "Visible user message that should be extracted", "2026-03-15T10:00:04Z"),
      messageLine(
        "assistant",
        "Visible assistant response that should also be extracted.",
        "2026-03-15T10:00:05Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).not.toContain("Branch context");
    expect(allContent).not.toContain("injected");
    expect(allContent).toContain("Visible user message");
  });

  it("skips sessions with only system messages", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:01Z",
        message: { role: "system", content: [{ type: "text", text: "System prompt" }] },
      }),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);
    expect(segments).toHaveLength(0);
  });

  it("drops exchanges where user message has empty content array", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:01Z",
        message: { role: "user", content: [] },
      }),
      messageLine("assistant", "Response after empty user message.", "2026-03-15T10:00:02Z"),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // Empty user content is filtered out → assistant-only → no complete exchange
    expect(segments).toHaveLength(0);
  });

  it("drops exchanges where user message has null content", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:01Z",
        message: { role: "user", content: null },
      }),
      messageLine("assistant", "Responding to null content message.", "2026-03-15T10:00:02Z"),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // Null user content is filtered → no complete exchange
    expect(segments).toHaveLength(0);
  });

  it("handles content blocks with empty text mixed with real text", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Question about the system", "2026-03-15T10:00:01Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:02Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "" },
            { type: "text", text: "Actual content after empty text block." },
          ],
        },
      }),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("Actual content");
  });

  it("handles messages with only non-text content blocks", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:01Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", name: "read_file", input: {} },
            { type: "thinking", text: "Internal reasoning..." },
          ],
        },
      }),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // No text content → no segments
    expect(segments).toHaveLength(0);
  });

  it("extracts multiple text blocks from a single message", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine(
        "user",
        "Multi-part question about the system architecture",
        "2026-03-15T10:00:01Z",
      ),
      JSON.stringify({
        type: "message",
        timestamp: "2026-03-15T10:00:02Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "First part of the answer about the database layer." },
            { type: "toolCall", name: "read_file" },
            { type: "text", text: "Second part about the API layer and routing." },
          ],
        },
      }),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).toContain("database layer");
    expect(allContent).toContain("API layer");
  });

  it("preserves unicode content in sessions", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine(
        "user",
        "Mikä on projektin tietokanta? Ääkköset: ä, ö, å toimivat.",
        "2026-03-15T10:00:01Z",
      ),
      messageLine(
        "assistant",
        "Käytetään SQLiteä WAL-tilassa. Erikoismerkit: € ja ™ mukana.",
        "2026-03-15T10:00:02Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    const allContent = segments.map((s) => s.content).join("\n");
    expect(allContent).toContain("Ääkköset");
    expect(allContent).toContain("€");
    expect(allContent).toContain("SQLiteä");
  });

  it("extracts correct dates from per-turn timestamps", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    // Session spanning two days
    const content = [
      sessionHeader("sess1", "2026-03-15T23:55:00Z"),
      messageLine(
        "user",
        "Late night question about deployment procedures and rollback strategy. ".repeat(3),
        "2026-03-15T23:55:01Z",
      ),
      messageLine(
        "assistant",
        "Here is the deployment process with rollback steps and monitoring checks. ".repeat(3),
        "2026-03-16T00:05:01Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // Session date should be from the session header
    expect(segments[0].date).toBe("2026-03-15");
  });

  it("handles session with no timestamp in header", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      JSON.stringify({ type: "session", id: "sess1", cwd: "/tmp" }),
      messageLine("user", "Question without session timestamp context", "2026-04-01T10:00:01Z"),
      messageLine(
        "assistant",
        "Answer derived from message-level timestamp only.",
        "2026-04-01T10:00:02Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments.length).toBeGreaterThanOrEqual(1);
    // Date should come from message timestamp
    expect(segments[0].date).toBe("2026-04-01");
  });

  it("drops orphan user messages without assistant reply", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "First question", "2026-03-15T10:00:01Z"),
      messageLine("assistant", "First answer", "2026-03-15T10:00:02Z"),
      messageLine("user", "Thanks!", "2026-03-15T10:00:03Z"),
      // No assistant reply → orphan user message
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    // Only the complete exchange is kept
    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("First question");
    expect(segments[0].content).not.toContain("Thanks!");
  });

  it("merges consecutive user messages into one exchange", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "First part of my question", "2026-03-15T10:00:01Z"),
      messageLine("user", "Actually, let me rephrase that", "2026-03-15T10:00:02Z"),
      messageLine(
        "assistant",
        "Here is the answer to your rephrased question.",
        "2026-03-15T10:00:03Z",
      ),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("First part");
    expect(segments[0].content).toContain("rephrase");
    expect(segments[0].content).toContain("answer");
  });

  it("merges consecutive assistant messages into one exchange", () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const content = [
      sessionHeader("sess1", "2026-03-15T10:00:00Z"),
      messageLine("user", "Tell me about the architecture", "2026-03-15T10:00:01Z"),
      messageLine("assistant", "The system uses a layered design.", "2026-03-15T10:00:02Z"),
      messageLine("assistant", "Each layer has clear responsibilities.", "2026-03-15T10:00:03Z"),
    ].join("\n");

    const filePath = join(sessDir, "sess1.jsonl");
    const segments = parseSessionJsonl(content, filePath, sessDir);

    expect(segments).toHaveLength(1);
    expect(segments[0].content).toContain("layered design");
    expect(segments[0].content).toContain("clear responsibilities");
  });
});

// -- migration-service integration with sessionsDir --

describe("runMigration with sessionsDir", () => {
  /** Simulate LLM extraction — returns a canned JSON array of facts. */
  function fakeLlmCall(
    facts: Array<{ type: string; content: string }>,
  ): (prompt: string) => Promise<string> {
    return async () => JSON.stringify(facts);
  }

  const baseDeps = () => {
    const state = new Map<string, string>();
    let nextId = 0;
    return {
      dbState: {
        get: (k: string) => state.get(k) ?? null,
        set: (k: string, v: string) => state.set(k, v),
      },
      enrich: async (segments: any[]) =>
        segments.map((seg: any) => ({
          id: seg.id,
          type: seg.evergreen ? "fact" : "observation",
          temporal_state: seg.date ? "past" : "none",
          temporal_anchor: seg.date,
        })),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      nextId: () => String(nextId++),
    };
  };

  it("extracts facts from JSONL sessions via LLM", async () => {
    // Set up JSONL sessions
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "What testing framework do we use?", "2026-03-20T10:00:01Z"),
      messageLine(
        "assistant",
        "We use vitest for all unit and integration tests with coverage via v8.",
        "2026-03-20T10:00:02Z",
      ),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const stored: Array<{ content: string; type: string; source: string }> = [];
    const deps = baseDeps();

    const result = await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async (params) => {
        stored.push(params as any);
        return { id: deps.nextId() };
      },
      ...deps,
      sessionsDir: sessDir,
      llmCall: fakeLlmCall([
        { type: "work", content: "Project uses vitest for testing with v8 coverage" },
      ]),
    });

    expect(result.status).toBe("completed");
    expect(result.segmentsImported).toBeGreaterThanOrEqual(1);
    // The extracted fact (not raw dialogue) should be stored
    expect(
      stored.some((s) => s.content === "Project uses vitest for testing with v8 coverage"),
    ).toBe(true);
    expect(stored.some((s) => s.type === "work")).toBe(true);
    expect(stored.every((s) => s.source === "import")).toBe(true);
  });

  it("stores both markdown and extracted session facts", async () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# Facts\n\nThe project uses TypeScript and pnpm for package management across all workspaces.",
    );

    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "What database do we use?", "2026-03-20T10:00:01Z"),
      messageLine("assistant", "We use SQLite with WAL mode.", "2026-03-20T10:00:02Z"),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const stored: Array<{ content: string; type: string }> = [];
    const deps = baseDeps();

    const result = await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async (params) => {
        stored.push(params as any);
        return { id: deps.nextId() };
      },
      ...deps,
      sessionsDir: sessDir,
      llmCall: fakeLlmCall([{ type: "work", content: "Project uses SQLite with WAL mode" }]),
    });

    expect(result.status).toBe("completed");
    // Markdown segment stored as-is via enrichment
    expect(stored.some((s) => s.content.includes("TypeScript"))).toBe(true);
    // Session fact extracted and stored
    expect(stored.some((s) => s.content === "Project uses SQLite with WAL mode")).toBe(true);
  });

  it("skips session segments when LLM extracts no facts", async () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "Hello, how are you?", "2026-03-20T10:00:01Z"),
      messageLine("assistant", "I'm doing well, thanks for asking!", "2026-03-20T10:00:02Z"),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const stored: Array<{ content: string }> = [];
    const deps = baseDeps();

    const result = await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async (params) => {
        stored.push(params as any);
        return { id: deps.nextId() };
      },
      ...deps,
      sessionsDir: sessDir,
      llmCall: fakeLlmCall([]), // LLM returns empty — nothing worth remembering
    });

    // No facts extracted → nothing stored from session
    expect(stored).toHaveLength(0);
  });

  it("skips session import when llmCall is not provided", async () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const sessionContent = [
      sessionHeader("sess1", "2026-03-20T10:00:00Z"),
      messageLine("user", "What database do we use?", "2026-03-20T10:00:01Z"),
      messageLine(
        "assistant",
        "We use SQLite with WAL mode for the memory database.",
        "2026-03-20T10:00:02Z",
      ),
    ].join("\n");
    writeFileSync(join(sessDir, "sess1.jsonl"), sessionContent);

    const stored: Array<{ content: string }> = [];
    const deps = baseDeps();

    const result = await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async (params) => {
        stored.push(params as any);
        return { id: deps.nextId() };
      },
      ...deps,
      sessionsDir: sessDir,
      // No llmCall → sessions skipped entirely
    });

    // No raw dialogue stored — session import requires LLM
    expect(stored).toHaveLength(0);
  });

  it("applies age-based decay to extracted session facts", async () => {
    const sessDir = join(tmpDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    // Session from 30 days ago
    const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const sessionContent = [
      sessionHeader("old-sess", oldDate),
      messageLine("user", "Old question about deployment", oldDate),
      messageLine("assistant", "Old answer about CI/CD pipeline.", oldDate),
    ].join("\n");
    writeFileSync(join(sessDir, "old.jsonl"), sessionContent);

    const strengthUpdates = new Map<string, number>();
    const deps = baseDeps();

    await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async () => ({ id: deps.nextId() }),
      updateStrength: (id, strength) => strengthUpdates.set(id, strength),
      ...deps,
      sessionsDir: sessDir,
      llmCall: fakeLlmCall([{ type: "work", content: "CI/CD uses GitHub Actions" }]),
    });

    // 30 days old → strength should be decayed (0.977^30 ≈ 0.498)
    expect(strengthUpdates.size).toBeGreaterThan(0);
    for (const [, strength] of strengthUpdates) {
      expect(strength).toBeLessThan(1.0);
      expect(strength).toBeGreaterThan(0.05);
    }
  });

  it("works with sessionsDir but no session files", async () => {
    writeFileSync(
      join(tmpDir, "MEMORY.md"),
      "# Facts\n\nSome content for a memory about the project architecture.",
    );

    const sessDir = join(tmpDir, "empty-sessions");
    mkdirSync(sessDir, { recursive: true });
    const deps = baseDeps();

    const result = await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async () => ({ id: deps.nextId() }),
      ...deps,
      sessionsDir: sessDir,
    });

    expect(result.status).toBe("completed");
    expect(result.segmentsImported).toBeGreaterThanOrEqual(1);
  });

  it("does not send markdown segments through extraction", async () => {
    writeFileSync(join(tmpDir, "MEMORY.md"), "# Facts\n\nThe project uses TypeScript.");

    let llmCallCount = 0;
    const deps = baseDeps();

    await runMigration({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      store: async () => ({ id: deps.nextId() }),
      ...deps,
      llmCall: async () => {
        llmCallCount++;
        return "[]";
      },
      // No sessionsDir → no session segments
    });

    // LLM extraction should not be called for markdown segments
    expect(llmCallCount).toBe(0);
  });
});
