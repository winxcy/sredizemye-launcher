import path from 'node:path';
import { MinecraftFolder, Version } from '@xmcl/core';
import { createNodeInstallRuntime, resolveAssetObjectInstallFiles, type InstallFile } from '@xmcl/installer';
import { findMissingFiles } from '../src/main/runtime/xmcl-engine';

// Compare only the local asset scan. No installs, network requests or account data.
async function measure() {
  const [, , root, version] = process.argv;
  if (!root || !version) {
    throw new Error('node --import tsx tools/benchmark-assets.ts <папка minecraft> <ID версии>');
  }
  const mc = new MinecraftFolder(path.resolve(root));
  const resolved = await Version.parse(mc, version);
  const files = await resolveAssetObjectInstallFiles(resolved, mc, {});
  if (!files.length) throw new Error('В локальном индексе нет ресурсов для проверки.');
  const runtime = createNodeInstallRuntime();
  const check = async (file: InstallFile) => {
    const st = await runtime.stat(file.path);
    return Boolean(st && (!file.size || file.size < 0 || st.size === file.size));
  };
  const serial = async () => {
    const missing: InstallFile[] = [];
    for (const file of files) if (!(await check(file))) missing.push(file);
    return missing;
  };
  const batched = () => findMissingFiles(files, check);
  const reference = await serial();
  const run = async (scan: typeof serial) => {
    const start = performance.now();
    const missing = await scan();
    const ms = performance.now() - start;
    if (missing.length !== reference.length || missing.some((file, i) => file !== reference[i])) {
      throw new Error('Список недостающих файлов изменился во время проверки.');
    }
    return Number(ms.toFixed(2));
  };
  // One warmup of each method, then alternate which one goes first.
  await run(batched);
  const sequentialMs: number[] = [];
  const parallelMs: number[] = [];
  for (let i = 0; i < 9; i++) {
    if (i % 2 === 0) sequentialMs.push(await run(serial));
    parallelMs.push(await run(batched));
    if (i % 2 === 1) sequentialMs.push(await run(serial));
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  console.log(JSON.stringify({
    version, objects: files.length, missing: reference.length, sequentialMs, parallelMs,
    medianSequentialMs: median(sequentialMs), medianParallelMs: median(parallelMs),
  }, null, 2));
}

measure().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
