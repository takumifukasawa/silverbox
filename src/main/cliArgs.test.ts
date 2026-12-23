import { describe, it, expect } from 'vitest';
import { buildCliJob, formatCliProgress, parseCliArgs } from './cliArgs';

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

// `--format` (docs/spec/features-next-2.md G9): render-only, like --sharpen.
describe('parseCliArgs --format', () => {
  it("defaults to 'jpeg' and accepts jpeg, png and tiff", () => {
    const plain = parseCliArgs(['a.ARW']);
    expect('error' in plain ? plain.error : plain.format).toBe('jpeg');
    for (const v of ['jpeg', 'png', 'tiff']) {
      const parsed = parseCliArgs(['a.ARW', '--format', v]);
      expect('error' in parsed ? parsed.error : parsed.format).toBe(v);
    }
  });

  it('rejects an unknown or missing value (extensions are not format names)', () => {
    for (const argv of [['a.ARW', '--format', 'tif'], ['a.ARW', '--format', 'TIFF'], ['a.ARW', '--format']]) {
      expect(parseCliArgs(argv), argv.join(' ')).toEqual({ error: '--format must be jpeg|png|tiff' });
    }
  });

  it('is not valid with --check, --diff, --extract-look or --from-references', () => {
    const cases: [string[], string][] = [
      [['--check', 'a.ARW', '--format', 'tiff'], '--format is not valid with --check'],
      [['--diff', 'a.json', 'b.json', '--format', 'png'], '--format is not valid with --diff'],
      [['--extract-look', 'a.json', 'b.json', '--out', 'p.json', '--format', 'tiff'], '--format is not valid with --extract-look'],
      [['--from-references', 'a.JPG', '--out', 'p.json', '--format', 'tiff'], '--format is not valid with --from-references'],
    ];
    for (const [argv, error] of cases) expect(parseCliArgs(argv), argv.join(' ')).toEqual({ error });
  });

  it('reaches the render job, and a job without it is jpeg', () => {
    const parsed = parseCliArgs(['a.ARW', '--format', 'tiff']);
    if ('error' in parsed) throw new Error(parsed.error);
    const job = buildCliJob(parsed, '/work');
    expect(job.mode === 'render' && job.format).toBe('tiff');
    const plain = parseCliArgs(['a.ARW']);
    if ('error' in plain) throw new Error(plain.error);
    const plainJob = buildCliJob(plain, '/work');
    expect(plainJob.mode === 'render' && plainJob.format).toBe('jpeg');
  });
});

describe('parseCliArgs --look-hash (spec H2)', () => {
  it('builds a look-hash job with absolute paths', () => {
    const parsed = parseCliArgs(['--look-hash', 'a.json', 'sub/b.json']);
    if ('error' in parsed) throw new Error(parsed.error);
    expect(parsed.mode).toBe('look-hash');
    expect(buildCliJob(parsed, '/w')).toEqual({ mode: 'look-hash', looks: ['/w/a.json', '/w/sub/b.json'] });
    const json = parseCliArgs(['--look-hash', 'a.json', '--json']);
    expect('error' in json || json.json).toBe(true);
  });

  it('needs a look file and takes no render options', () => {
    expect(parseCliArgs(['--look-hash'])).toEqual({ error: '--look-hash needs at least one look file' });
    for (const [args, error] of [
      [['--look-hash', 'a.json', '--out', 'x'], '--out is not valid with --look-hash'],
      [['--look-hash', 'a.json', '--format', 'tiff'], '--format is not valid with --look-hash'],
      [['--look-hash', 'a.json', '--metadata', 'none'], '--metadata is not valid with --look-hash'],
      [['--look-hash', 'a.json', '--preset', 'p'], '--preset is not valid with --look-hash'],
    ] as const) {
      expect(parseCliArgs([...args])).toEqual({ error });
    }
  });

  it('prints sha256sum-style lines, errors on stderr, the object itself with --json', () => {
    const h = 'a'.repeat(64);
    expect(formatCliProgress({ input: '/w/a.json', lookHash: h }, false)).toEqual({ stderr: false, line: `${h}  /w/a.json` });
    expect(formatCliProgress({ input: '/w/a.json', error: 'boom' }, false)).toEqual({ stderr: true, line: '/w/a.json: ERROR boom' });
    expect(formatCliProgress({ input: '/w/a.json', lookHash: h }, true).line).toBe(JSON.stringify({ input: '/w/a.json', lookHash: h }));
  });
});

// AdobeRGB-compatible export (docs/spec/features-next-3.md A1).
describe('parseCliArgs --colorspace', () => {
  it('accepts srgb, p3 and adobergb, and the value reaches the render job', () => {
    for (const v of ['srgb', 'p3', 'adobergb']) {
      const parsed = parseCliArgs(['a.ARW', '--colorspace', v]);
      if ('error' in parsed) throw new Error(parsed.error);
      const job = buildCliJob(parsed, '/work');
      expect(job.mode === 'render' && job.colorSpace).toBe(v);
    }
  });

  it('rejects anything else', () => {
    expect(parseCliArgs(['a.ARW', '--colorspace', 'prophoto'])).toEqual({ error: '--colorspace must be srgb|p3|adobergb' });
  });
});
