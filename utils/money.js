/**
 * Money helpers. All amounts are rupees; round to paise with round2 at every stored/displayed step.
 */

/** Round to paise (2 decimals), half away from zero, immune to binary noise (1.005 → 1.01). */
function round2(n) {
  const v = Number(n) || 0;
  return Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100) / 100;
}

module.exports = { round2 };
