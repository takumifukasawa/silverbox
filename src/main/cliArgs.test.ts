import { describe, it, expect } from 'vitest';
import { buildCliJob, parseCliArgs } from './cliArgs';

// `--sharpen` (docs/spec/features-next-2.md F3): render-only, like its
// neighbours --quality/--max-dim/--metadata/--colorspace.

describe('parseCliArgs --sharpen', () => {
  it("defaults to 'none' and accepts every strength", () => {
    const plain = parseCliArgs(['a.ARW']);
    expect('error' in plain ? plain.error : plain.sharpen).toBe('none');
    for (const v of ['none', 'low', 'standard', 'high']) {
      const parsed = parseCliArgs(['a.ARW', '--sharpen', v]);
      expect('error' in parsed ? parsed.error : parsed.sharpen).toBe(v);
    }
  });

  it('rejects an unknown or missing value', () => {
    expect(parseCliArgs(['a.ARW', '--sharpen', 'max'])).toEqual({ error: '--sharpen must be none|low|standard|high' });
    expect(parseCliArgs(['a.ARW', '--sharpen'])).toEqual({ error: '--sharpen must be none|low|standard|high' });
  });

  it('is not valid with --check, --diff, --extract-look or --from-references', () => {
    const cases: [string[], string][] = [
      [['--check', 'a.ARW', '--sharpen', 'low'], '--sharpen is not valid with --check'],
      [['--diff', 'a.json', 'b.json', '--sharpen', 'low'], '--sharpen is not valid with --diff'],
      [['--extract-look', 'a.json', 'b.json', '--out', 'p.json', '--sharpen', 'low'], '--sharpen is not valid with --extract-look'],
      [['--from-references', 'a.JPG', '--out', 'p.json', '--sharpen', 'low'], '--sharpen is not valid with --from-references'],
    ];
    for (const [argv, error] of cases) expect(parseCliArgs(argv), argv.join(' ')).toEqual({ error });
  });

  it("'none' stays valid with --check (it is the default)", () => {
    const parsed = parseCliArgs(['--check', 'a.ARW', '--sharpen', 'none']);
    expect('error' in parsed).toBe(false);
  });

  it('reaches the render job', () => {
    const parsed = parseCliArgs(['a.ARW', '--sharpen', 'standard']);
    if ('error' in parsed) throw new Error(parsed.error);
    const job = buildCliJob(parsed, '/work');
    expect(job.mode).toBe('render');
    expect(job.mode === 'render' && job.sharpen).toBe('standard');
  });
});
