// MCP server of Vinculivo: the documentation index and context handoff of the Control Center, offered as a read-only
// tool to Lola (ArmotuSitio IDE) and any MCP client. Recorded decisions and evidence live in VS Code storage and stay there.
import { glob, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { defineServer, defineTool, serveStdio, type ServerDefinition } from '@armotusitio/mcp-kit';
import { buildHandoff, type ContextRecord, indexMarkdown, isRelevantMarkdown, SCAN_LIMITS, selectContext, SKIPPED_FOLDERS } from './core';

/** The extension's version, set by the build from package.json. */
declare const __VINCULIVO_VERSION__: string;

const SKIPPED = new Set<string>(SKIPPED_FOLDERS);
const DEFAULT_MAX_CHARS = 12_000;

interface ContextInput { task?: string; maxChars?: number }

/** Relevant project Markdown (agent instructions, root README, architecture and decision records), sorted and bounded. */
async function discover(root: string, signal: AbortSignal): Promise<{ files: string[]; partial: boolean }> {
  const files: string[] = [];
  let discovered = 0;
  let partial = false;
  for await (const match of glob('**/*.md', { cwd: root, exclude: (name) => SKIPPED.has(basename(name)) })) {
    signal.throwIfAborted();
    if (++discovered > SCAN_LIMITS.maxDiscovered) { partial = true; break; }
    const path = match.replace(/\\/g, '/');
    if (isRelevantMarkdown(path)) { files.push(path); }
  }
  files.sort((a, b) => a.localeCompare(b));
  return { files: files.slice(0, SCAN_LIMITS.maxFiles), partial: partial || files.length > SCAN_LIMITS.maxFiles };
}

const server = defineServer({
  name: 'vinculivo',
  version: __VINCULIVO_VERSION__,
  // Widened until @armotusitio/mcp-kit 0.1.2, which types tool outputs for exactOptionalPropertyTypes.
  tools: [
    defineTool<ContextInput, Record<string, unknown>>({
      name: 'vinculivo_project_context',
      description:
        'Indexes the project agent instructions (AGENTS.md, CLAUDE.md), root README and architecture and decision records, and returns the sections most relevant to a task with their file and line, plus a ready-to-use Markdown handoff. Likely credentials are redacted. It reads documentation only: it is evidence to review, not a guarantee that it is current.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', maxLength: 300, description: 'What the agent is about to do; ranks the sections. Omit to get the agent instructions and decisions first.' },
          maxChars: { type: 'integer', minimum: 1000, maximum: 50_000, description: `Size limit of the handoff. Default ${DEFAULT_MAX_CHARS}.` },
        },
        additionalProperties: false,
      },
      timeoutMs: 60_000,
      run: async (input, context) => {
        const task = input.task ?? '';
        const { files, partial } = await discover(context.root, context.signal);
        const records: ContextRecord[] = [];
        let skipped = 0;
        for (const file of files) {
          context.signal.throwIfAborted();
          // Refuses links that leave the project.
          const absolute = await context.resolvePath(file);
          if ((await stat(absolute)).size > SCAN_LIMITS.maxFileBytes) { skipped++; continue; }
          records.push(...indexMarkdown(file, await readFile(absolute, 'utf8')));
        }
        const selected = selectContext(records, task);
        const handoff = buildHandoff(basename(context.root), records, task, input.maxChars ?? DEFAULT_MAX_CHARS);
        const summary = [
          `${files.length} documentation file(s), ${records.length} section(s); ${selected.length} relevant to ${task ? 'the task' : 'agents'}` +
            (partial ? `; partial: the project has more Markdown than one scan reads (${SCAN_LIMITS.maxFiles} documents of ${SCAN_LIMITS.maxDiscovered} files)` : '') +
            (skipped ? `; ${skipped} file(s) over ${SCAN_LIMITS.maxFileBytes} bytes skipped` : '') + '.',
          'Documentation is evidence to review, not proof that it is current. Recorded decisions stay in the Vinculivo Control Center.',
          ...selected.slice(0, 12).map((record) => `- ${record.file}:${record.line} ${record.category}: ${record.title}`),
        ].join('\n');
        return {
          summary,
          data: {
            files: files.length, partial, skipped,
            sections: selected.map(({ file, line, title, category, excerpt, digest }) => ({ file, line, title, category, excerpt, digest })),
            handoff,
          },
        };
      },
    }),
  ] as unknown as ServerDefinition['tools'],
});

export default server;

if (process.argv[2] === 'mcp') { void serveStdio(server); }
