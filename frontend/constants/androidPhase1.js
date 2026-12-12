/**
 * Android rollout flags. Phase 1 = GPS capture only (no Maps SDK, no Health Connect).
 * Flip to true when enabling Phase 2 (maps + health import).
 */
module.exports = {
  ANDROID_MAPS_ENABLED: false,
  ANDROID_HEALTH_CONNECT_ENABLED: false,
};
