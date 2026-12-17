import { describe, expect, it } from 'vitest';
import { redactPaths } from '../../src/host/workflow-transfer/redact.js';

describe('redactPaths', () => {
  it('reduces an absolute path to its last segment wherever it appears in a message', () => {
    expect(redactPaths('open /Users/filipe.esch/.dsh/profiles/web/kanban-private/attachments/t1/a.txt failed')).toBe('open <path>/a.txt failed');
    expect(redactPaths("EEXIST: file already exists, open '/tmp/x/y/z.bin'")).toBe("EEXIST: file already exists, open '<path>/z.bin'");
    expect(redactPaths('fatal: could not read bundle "/private/tmp/scratch/t1-abc.bundle"')).toBe('fatal: could not read bundle "<path>/t1-abc.bundle"');
    expect(redactPaths('a /one/two and /three/four/five.txt together')).toBe('a <path>/two and <path>/five.txt together');
    expect(redactPaths('C:\\Users\\me\\profile\\file.txt missing')).toBe('<path>/file.txt missing');
  });

  it('leaves ordinary text, ratios and short slashes alone', () => {
    for (const text of ['The branch "feature/x" already exists at another commit.', 'needs commits this repository does not have (base 0123456789ab)', '3/4 tasks imported', 'and/or', 'The task already exists in this Hub; it was left unchanged.', '']) expect(redactPaths(text)).toBe(text);
  });
});
