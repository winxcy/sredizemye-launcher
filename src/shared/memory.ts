import type { GraphicsPreset } from './types';

// Whole GiB steps match the slider. Leave space for the operating system and native allocations.
export function memoryBudget(totalMb: number, packMb = 6144) {
  const max = Math.max(2, Math.floor(totalMb / 1024) - (totalMb >= 6144 ? 2 : 1));
  const normal = totalMb >= 15000 ? 6 : totalMb >= 10000 ? 4 : totalMb >= 6000 ? 3 : 2;
  const upper = Math.min(max, totalMb <= 9500 ? normal : 8);
  const recommended = Math.min(upper, Math.max(normal, Math.round(packMb / 1024)));
  return {
    maxMb: max * 1024,
    normalMb: Math.min(max, normal) * 1024,
    recommendedMb: recommended * 1024,
    upperMb: upper * 1024,
    label: recommended === upper ? `${upper} ГБ` : `${recommended}–${upper} ГБ`,
  };
}

export function presetMemoryMb(totalMb: number, preset: GraphicsPreset) {
  const budget = memoryBudget(totalMb);
  if (preset === 'economy') return Math.min(budget.normalMb, 3072);
  if (preset === 'low') return Math.min(budget.normalMb, 4096);
  if (preset === 'quality' || preset === 'shaders') return Math.min(budget.upperMb, totalMb >= 15000 ? 8192 : 6144);
  return budget.normalMb;
}
