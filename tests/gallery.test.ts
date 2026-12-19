import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertSafeScreenshotFilename,
  listScreenshotsInGameDir,
  readScreenshot,
  screenshotDirectory,
  screenshotFile,
  transferImages,
} from '../src/main/screenshots';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
let root: string;
let game: string;
let dir: string;
let target: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-gallery-'));
  game = path.join(root, 'game');
  fs.mkdirSync(game);
  dir = screenshotDirectory(game, true);
  target = path.join(root, 'target');
  fs.mkdirSync(target);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Screenshot gallery', () => {
  it('indexes all files, newest first, without opening image data or crossing links', async () => {
    for (let i = 0; i < 128; i++) fs.writeFileSync(path.join(dir, i + '.PNG'), png);
    const old = path.join(dir, 'старый снимок.jpg');
    fs.writeFileSync(old, Buffer.from([255, 216, 255, 0]));
    fs.utimesSync(old, 100, 100);
    fs.writeFileSync(path.join(dir, 'empty.png'), '');
    fs.writeFileSync(path.join(dir, '.secret.png'), png);
    fs.writeFileSync(path.join(dir, 'note.txt'), png);
    fs.mkdirSync(path.join(dir, 'nested.png'));
    if (process.platform !== 'win32') fs.symlinkSync(old, path.join(dir, 'link.jpg'));
    const list = await listScreenshotsInGameDir(game);
    expect(list).toHaveLength(129);
    expect(list.at(-1)).toEqual({ filename: 'старый снимок.jpg', mtimeMs: 100_000, sizeBytes: 4 });
    expect(await listScreenshotsInGameDir(target)).toEqual([]);
  });
  it.each([
    '../x.png',
    '..\\x.png',
    '/tmp/x.png',
    'C:\\a.png',
    'a.png:data.png',
    'exe.cmd',
    'lpt1.png',
    '.bad.jpg',
    'aux.jpeg',
    'a.png ',
  ])('rejects %s', (name) => {
    expect(() => assertSafeScreenshotFilename(name)).toThrow();
  });
  it('imports, copies and moves byte-for-byte, preserving all pre-existing names', async () => {
    const original = path.join(target, 'Портрет @2x.png');
    fs.writeFileSync(original, png);
    expect(await transferImages('import', [{ path: original }, { path: original }], dir)).toMatchObject({
      completed: 2,
      failed: 0,
      added: ['Портрет @2x.png', 'Портрет @2x (1).png'],
    });
    const list = await listScreenshotsInGameDir(game);
    const sources = list.map((item) => ({ path: screenshotFile(game, item), expected: item }));
    fs.writeFileSync(original, 'preserve me');
    expect(await transferImages('copy', sources, target)).toMatchObject({ completed: 2, failed: 0 });
    expect(await listScreenshotsInGameDir(game)).toHaveLength(2);
    expect(await transferImages('move', sources, target)).toMatchObject({ completed: 2, failed: 0 });
    expect(await listScreenshotsInGameDir(game)).toHaveLength(0);
    expect(fs.readFileSync(original, 'utf8')).toBe('preserve me');
    expect(fs.readdirSync(target)).toHaveLength(5);
    for (const entry of fs.readdirSync(target)) {
      const file = path.join(target, entry);
      if (file !== original) expect(fs.readFileSync(file)).toEqual(png);
    }
  });
  it('refuses changed sources, same-folder moves and invalid images, without losing any originals', async () => {
    const file = path.join(dir, 'one.png');
    fs.writeFileSync(file, png);
    const [expected] = await listScreenshotsInGameDir(game);
    expect((await readScreenshot(file, expected)).bytes).toEqual(png);
    expect(await transferImages('move', [{ path: file, expected }], dir)).toMatchObject({
      completed: 0,
      failed: 1,
    });
    fs.writeFileSync(file, Buffer.concat([png, png]));
    expect(() => screenshotFile(game, expected)).toThrow(/изменился/);
    expect(await transferImages('move', [{ path: file, expected }], target)).toMatchObject({
      completed: 0,
      failed: 1,
    });
    expect(fs.readFileSync(file)).toEqual(Buffer.concat([png, png]));
    fs.writeFileSync(file, 'bad');
    expect(await transferImages('move', [{ path: file }], target)).toMatchObject({ completed: 0, failed: 1 });
    expect(fs.readdirSync(target)).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe('bad');
  });
  it('isolates missing and changed gallery entries from valid files in one selection', async () => {
    for (const name of ['one.png', 'two.png', 'three.png']) fs.writeFileSync(path.join(dir, name), png);
    const entries = await listScreenshotsInGameDir(game);
    fs.unlinkSync(path.join(dir, entries[0].filename));
    fs.appendFileSync(path.join(dir, entries[1].filename), 'replaced');
    const res = await transferImages(
      'move',
      entries.map((expected) => ({ gameDir: game, expected })),
      target,
    );
    expect(res).toMatchObject({
      completed: 1,
      failed: 2,
      skipped: entries.slice(0, 2).map((p) => p.filename),
    });
    expect(fs.readdirSync(target)).toEqual([entries[2].filename]);
    expect(fs.readdirSync(dir)).toEqual([entries[1].filename]);
  });
  it('reports partial transfers independently and treats oversize PNGs as files, not previews', async () => {
    const good = path.join(target, 'one.png'),
      big = path.join(target, 'two.png');
    fs.writeFileSync(good, png);
    const data = Buffer.from(png);
    data.writeUInt32BE(15_000, 16);
    data.writeUInt32BE(15_000, 20);
    fs.writeFileSync(big, data);
    expect(await transferImages('import', [{ path: good }, { path: big }], dir)).toMatchObject({
      completed: 1,
      failed: 1,
      added: ['one.png'],
      firstError: expect.stringContaining('слишком велико'),
    });
    expect(fs.readdirSync(dir)).toEqual(['one.png']);
    expect(fs.readdirSync(target)).toHaveLength(2);
  });
});
