'use strict';
// dist/mcp.mjs is built by `npm test` (scripts/build-mcp.mjs) before the suites run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const loadTool = async () => (await import('../dist/mcp.mjs')).default.tools[0];
function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vinculivo-mcp-')));
  const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
  put('AGENTS.md', '# Rules\nRun the tests before every commit.\n## Secrets\napi_key = sk-abcdefghijklmnopqrstuvwxyz123456\n');
  put('docs/adr/001-database.md', '# Use PostgreSQL\nWe store orders in PostgreSQL with migrations.\n');
  put('README.md', '# Shop\nA demo shop.\n');
  put('src/notes.md', '# Private notes\nNot documentation.\n');
  put('node_modules/lib/AGENTS.md', '# Vendor rules\nIgnore me.\n');
  return root;
}
const context = (root) => ({
  root, locale: 'en', signal: new AbortController().signal, progress: async () => {},
  resolvePath: async (relative) => join(root, relative),
});

test('the MCP manifest declares one read-only tool and matches the bundled server', () => {
  const manifest = JSON.parse(readFileSync(join(__dirname, '../dist/mcp-tools.json'), 'utf8'));
  assert.deepEqual(manifest.tools.map((tool) => [tool.name, tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.openWorldHint]),
    [['vinculivo_project_context', true, false, false]]);
  const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8'));
  assert.deepEqual(pkg.armotusitio.mcp, { protocol: 1, command: 'node', args: ['dist/mcp.mjs', 'mcp'], tools: 'dist/mcp-tools.json' });
  assert.equal(manifest.server.version, pkg.version);
});

test('project_context ranks project documentation for the task, redacts credentials and skips other Markdown', async () => {
  const root = project();
  try {
    const result = await (await loadTool()).run({ task: 'database migrations' }, context(root));
    assert.equal(result.data.files, 3);
    assert.equal(result.data.sections[0].file, 'docs/adr/001-database.md');
    assert.equal(result.data.sections[0].category, 'Architecture decision');
    assert.match(result.data.handoff, /# Vinculivo — Project Context Handoff/);
    const text = JSON.stringify(result);
    assert.doesNotMatch(text, /sk-abcdefghijklmnopqrstuvwxyz/);
    assert.doesNotMatch(text, /Private notes|Vendor rules/);
    assert.match(result.summary, /not proof that it is current/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
