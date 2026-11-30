// Built by Hari - MIT License
'use strict';
const { pickModel, catalog } = require('../../core/src/picker');

const PROFILES = ['fast', 'bigger', 'battery'];

/**
 * Recommend a model per profile.
 *  fast (default): the 4B "small" tier, or smaller if the hardware cannot carry it. Quick replies first.
 *  bigger: the largest tier the hardware can run (only when the user asks for more quality).
 *  battery: one tier below fast (minimum Tiny), to save power.
 * Tiers that would not fit the free disk are skipped. battery is chosen automatically only via profile 'auto' on battery power.
 * @param {object} hw from detectHardware (ramGb, vramGb, gpuVendor, diskFreeBytes, onBattery)
 * @param {{flavor?:'standard'|'uncensored', profile?:'fast'|'bigger'|'battery'|'auto', rows?:object[]}} o
 */
function recommendModel(hw, { flavor = 'standard', profile = 'fast', rows } = {}) {
  const variant = flavor === 'uncensored' ? 'uncensored' : 'standard';
  const prof = profile === 'auto' ? (hw.onBattery ? 'battery' : 'fast') : (PROFILES.includes(profile) ? profile : 'fast');
  const picked = pickModel({ ramGB: hw.ramGb, vramGB: hw.vramGb || 0, gpuVendor: hw.gpuVendor || 'none', os: 'win', variant });
  const tiers = catalog.tiers;
  const maxIdx = tiers.findIndex((t) => t.id === picked.tier);
  const smallIdx = tiers.findIndex((t) => t.id === 'small');
  let idx = prof === 'bigger' ? maxIdx : Math.min(maxIdx, smallIdx);
  if (prof === 'battery') idx = Math.max(0, idx - 1);
  const warnings = [...picked.warnings];
  // Disk: step down while the tier's download plus a 2 GB reserve does not fit. 0 or unknown disk skips the check.
  if (hw.diskFreeBytes > 0 && rows) {
    const need = (i) => (rows.find((r) => r.tier === tiers[i].id && r.flavor === variant) || {}).sizeBytes + 2e9;
    const start = idx;
    while (idx > 0 && need(idx) > hw.diskFreeBytes) idx--;
    if (idx !== start) warnings.push('Free disk space is low, so a smaller model was chosen.');
    if (need(idx) > hw.diskFreeBytes) warnings.push('Not enough free disk space for any model. Free some space first.');
  }
  const tier = tiers[idx];
  const where = picked.runsOn === 'gpu' ? 'your graphics card' : 'your processor and memory';
  const why = prof === 'fast' ? `a ${tier.params} model answers quickly on ${where}.`
    : prof === 'bigger' ? `the biggest model (${tier.params}) that fits ${where} comfortably.`
      : `a small ${tier.params} model saves battery.`;
  return {
    modelId: tier[variant].tag, tier: tier.id, profile: prof, flavor: variant, verified: !!tier[variant].verified, runsOn: picked.runsOn,
    maxTier: picked.tier, reason: why + (warnings.length ? ' ' + warnings[0] : ''), warnings,
  };
}
module.exports = { recommendModel, PROFILES };
