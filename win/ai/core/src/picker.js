// Built by Hari - MIT License
'use strict';
const catalog = require('../data/models.json');

/**
 * Recommend a model tier for this hardware.
 * @param {{ramGB:number, vramGB?:number, gpuVendor?:'nvidia'|'amd'|'intel'|'apple'|'none', os?:'win'|'mac'|'linux', variant?:'standard'|'uncensored'}} hw
 * @returns {{tier:string, model:string, verified:boolean, variant:string, runsOn:'gpu'|'unified'|'cpu', budgetGB:number, warnings:string[], catalog:object[]}}
 */
function pickModel(hw) {
  const variant = hw.variant === 'uncensored' ? 'uncensored' : 'standard';
  const ram = Number(hw.ramGB) || 0;
  const vram = Number(hw.vramGB) || 0;
  const vendor = hw.gpuVendor || 'none';
  const warnings = [];
  let budget; let runsOn; let cap = catalog.tiers.length - 1;

  if (vendor === 'apple' || (hw.os === 'mac' && vendor === 'none' && !vram)) {
    runsOn = 'unified'; budget = ram * 0.6;
  } else if ((vendor === 'nvidia' || vendor === 'amd') && vram >= 3) {
    runsOn = 'gpu'; budget = vram;
    if (vendor === 'amd') warnings.push('AMD GPU support in Ollama varies by card and driver; if it feels slow, pick a smaller model.');
  } else {
    runsOn = 'cpu'; budget = ram * 0.5;
    cap = catalog.tiers.findIndex((t) => t.id === 'small'); // CPU-only: keep replies quick
    if (vendor === 'intel') warnings.push('Intel graphics are not used by Ollama; running on CPU.');
  }
  let idx = -1;
  catalog.tiers.forEach((t, i) => { if (t.memGB <= budget && i <= cap) idx = i; });
  if (idx < 0) { idx = 0; warnings.push('Very little memory available: the Tiny model may still be slow. Close other apps first.'); }
  const tier = catalog.tiers[idx];
  const choice = tier[variant];
  return {
    tier: tier.id, model: choice.tag, verified: !!choice.verified, variant, runsOn, budgetGB: +budget.toFixed(1), warnings,
    catalog: listCatalog(variant),
  };
}

/** Full catalog for the Settings picker, both variants per tier. */
function listCatalog(variant) {
  return catalog.tiers.map((t) => ({
    tier: t.id, label: t.label, params: t.params, memGB: t.memGB,
    standard: t.standard, uncensored: t.uncensored, selected: t[variant === 'uncensored' ? 'uncensored' : 'standard'].tag,
  }));
}
module.exports = { pickModel, listCatalog, catalog };
