#!/usr/bin/env node
/**
 * mcp-diff — Unified diff, patch, and 3-way merge for Claude/Cursor.
 * Built by dpm (digital product mill). MIT License.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as Diff from "diff";
import { readFile } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";

const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10MB safety cap

const TOOLS = [
  {
    name: "diff",
    description:
      "Compute a unified diff between two text strings (POSIX unified-diff format).",
    inputSchema: {
      type: "object",
      properties: {
        text_a: { type: "string", description: "Original text" },
        text_b: { type: "string", description: "Modified text" },
        context_lines: { type: "integer", default: 3, minimum: 0, maximum: 20 },
        filename: { type: "string", default: "text", description: "Filename label for the diff header" },
      },
      required: ["text_a", "text_b"],
    },
  },
  {
    name: "apply_patch",
    description:
      "Apply a unified diff patch to text. Returns the patched result, or an error if any hunk fails to apply.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Original text to patch" },
        patch: { type: "string", description: "Unified diff patch string" },
      },
      required: ["text", "patch"],
    },
  },
  {
    name: "three_way_merge",
    description:
      "Three-way merge of two divergent edits of a common base. Returns merged text with <<<<<<< / ======= / >>>>>>> conflict markers where needed.",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", description: "Common ancestor text" },
        a: { type: "string", description: "Variant A (e.g. ours)" },
        b: { type: "string", description: "Variant B (e.g. theirs)" },
        label_a: { type: "string", default: "A" },
        label_b: { type: "string", default: "B" },
      },
      required: ["base", "a", "b"],
    },
  },
  {
    name: "compare_files",
    description:
      "Read two local files (absolute paths required) and return a unified diff between them.",
    inputSchema: {
      type: "object",
      properties: {
        path_a: { type: "string", description: "Absolute path to file A" },
        path_b: { type: "string", description: "Absolute path to file B" },
        context_lines: { type: "integer", default: 3, minimum: 0, maximum: 20 },
      },
      required: ["path_a", "path_b"],
    },
  },
  {
    name: "summarize_diff",
    description:
      "Parse a unified diff and return structured stats: lines added, lines removed, files affected, hunk count.",
    inputSchema: {
      type: "object",
      properties: {
        patch: { type: "string", description: "Unified diff string" },
      },
      required: ["patch"],
    },
  },
  {
    name: "structured_diff",
    description:
      "Line-by-line structured diff as a JSON array of operations. Useful when an LLM should reason about changes without parsing unified-diff text.",
    inputSchema: {
      type: "object",
      properties: {
        text_a: { type: "string" },
        text_b: { type: "string" },
      },
      required: ["text_a", "text_b"],
    },
  },
];

function checkSize(s: string, label: string): void {
  if (typeof s !== "string") throw new Error(`${label} must be a string`);
  const bytes = Buffer.byteLength(s, "utf8");
  if (bytes > MAX_INPUT_BYTES) {
    throw new Error(`${label} too large: ${bytes} bytes (max ${MAX_INPUT_BYTES})`);
  }
}

function validateAbsolutePath(p: string, label: string): string {
  if (typeof p !== "string" || !p.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (!isAbsolute(p)) {
    throw new Error(`${label} must be an absolute path (got: ${p})`);
  }
  const normalized = normalize(p);
  if (normalized.split("/").includes("..")) {
    throw new Error(`${label} must not contain '..' segments`);
  }
  return normalized;
}

const tools: Record<string, (args: any) => any | Promise<any>> = {
  diff({ text_a, text_b, context_lines = 3, filename = "text" }) {
    checkSize(text_a, "text_a");
    checkSize(text_b, "text_b");
    const patch = Diff.createPatch(filename, text_a, text_b, "", "", { context: context_lines });
    return { patch };
  },

  apply_patch({ text, patch }) {
    checkSize(text, "text");
    checkSize(patch, "patch");
    const result = Diff.applyPatch(text, patch);
    if (result === false) {
      throw new Error("Patch failed to apply cleanly. One or more hunks did not match the source text.");
    }
    return { result };
  },

  three_way_merge({ base, a, b, label_a = "A", label_b = "B" }) {
    checkSize(base, "base");
    checkSize(a, "a");
    checkSize(b, "b");
    const merged = Diff.merge(a, b, base, {
      mineLabel: label_a,
      theirsLabel: label_b,
      baseLabel: "base",
    });
    const lines: string[] = [];
    let hasConflict = false;
    for (const hunk of merged.hunks ?? []) {
      for (const ln of hunk.lines as any[]) {
        if (typeof ln === "string") {
          const prefix = ln.charAt(0);
          const content = ln.slice(1);
          if (prefix === " " || prefix === "+") lines.push(content);
        } else if (ln && Array.isArray(ln.mine)) {
          hasConflict = true;
          lines.push(`<<<<<<< ${label_a}`);
          for (const m of ln.mine) lines.push(m.slice(1));
          lines.push("=======");
          for (const t of ln.theirs) lines.push(t.slice(1));
          lines.push(`>>>>>>> ${label_b}`);
        }
      }
    }
    return { merged: lines.join("\n"), has_conflicts: hasConflict || !!merged.conflict };
  },

  async compare_files({ path_a, path_b, context_lines = 3 }) {
    const a = validateAbsolutePath(path_a, "path_a");
    const b = validateAbsolutePath(path_b, "path_b");
    const [text_a, text_b] = await Promise.all([readFile(a, "utf8"), readFile(b, "utf8")]);
    checkSize(text_a, `contents of ${path_a}`);
    checkSize(text_b, `contents of ${path_b}`);
    const patch = Diff.createPatch(path_a, text_a, text_b, path_a, path_b, { context: context_lines });
    return {
      patch,
      bytes_a: Buffer.byteLength(text_a, "utf8"),
      bytes_b: Buffer.byteLength(text_b, "utf8"),
    };
  },

  summarize_diff({ patch }) {
    checkSize(patch, "patch");
    const parsed = Diff.parsePatch(patch);
    let added = 0;
    let removed = 0;
    let hunks = 0;
    const files: string[] = [];
    for (const fp of parsed) {
      const name = fp.newFileName || fp.oldFileName || "(unnamed)";
      const cleaned = name.replace(/^[ab]\//, "");
      if (!files.includes(cleaned)) files.push(cleaned);
      hunks += fp.hunks.length;
      for (const h of fp.hunks) {
        for (const line of h.lines) {
          if (line.startsWith("+") && !line.startsWith("+++")) added++;
          else if (line.startsWith("-") && !line.startsWith("---")) removed++;
        }
      }
    }
    return {
      lines_added: added,
      lines_removed: removed,
      files_affected: files,
      hunk_count: hunks,
      net_change: added - removed,
    };
  },

  structured_diff({ text_a, text_b }) {
    checkSize(text_a, "text_a");
    checkSize(text_b, "text_b");
    const changes = Diff.diffLines(text_a, text_b);
    let lineA = 1;
    let lineB = 1;
    const result: any[] = [];
    for (const c of changes) {
      const lineCount = c.count ?? 0;
      const op = c.added ? "insert" : c.removed ? "delete" : "equal";
      const entry: any = { op, value: c.value, line_count: lineCount };
      if (op === "delete" || op === "equal") {
        entry.line_a = lineA;
        lineA += lineCount;
      }
      if (op === "insert" || op === "equal") {
        entry.line_b = lineB;
        lineB += lineCount;
      }
      result.push(entry);
    }
    return { changes: result };
  },
};

const server = new Server(
  { name: "mcp-diff", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const fn = tools[name];
  if (!fn) {
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
  try {
    const result = await fn(args ?? {});
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("mcp-diff running on stdio");
