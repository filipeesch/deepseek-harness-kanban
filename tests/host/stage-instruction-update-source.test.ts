import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

/**
 * The delivery mechanism is an invariant of the contract, not an implementation
 * detail: a stage-instruction update must reach an already-admitted request and must
 * never be pushed into a conversation by the plugin. This guard fails if a future edit
 * reaches for steering, injection, or the deprecated request hook instead.
 */
describe('instruction update uses admission only', () => {
  it('never injects, steers, or hooks a request to deliver the notice', async () => {
    const source = await readFile(path.join(root, 'src/host/stage-instruction-update.ts'), 'utf8');
    for (const forbidden of ['.inject(', '.steer(', "'agent/request'", 'steerMessage', 'sessionController']) {
      expect(source, forbidden).not.toContain(forbidden);
    }
    // It contributes exactly one runtime-context section, through the prompt registry.
    expect(source).toContain('systemPrompt');
    expect(source).toContain('context({');
  });

  it('does not write Hub state while rendering', async () => {
    const source = await readFile(path.join(root, 'src/host/stage-instruction-update.ts'), 'utf8');
    // Rendering is a pure read of the committed task; only the durable-append
    // reconciliation callback (clear) may write, and only with the exact version.
    expect(source).not.toContain('hubs.hub(');
    expect(source).not.toContain('transact(');
  });
});
