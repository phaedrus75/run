// Share app.config.js's flags. An ES re-export resolves back to this file in TypeScript.
export const {
  ANDROID_MAPS_ENABLED,
  ANDROID_HEALTH_CONNECT_ENABLED,
}: {
  ANDROID_MAPS_ENABLED: boolean;
  ANDROID_HEALTH_CONNECT_ENABLED: boolean;
} = require('./androidPhase1.js');
