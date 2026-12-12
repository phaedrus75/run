/** @type {import('expo/config').ExpoConfig} */
const appJson = require('./app.json');
const {
  ANDROID_MAPS_ENABLED,
  ANDROID_HEALTH_CONNECT_ENABLED,
} = require('./constants/androidPhase1');

const isAndroidBuild = process.env.EAS_BUILD_PLATFORM === 'android';

function filterPlugins(plugins) {
  return plugins.filter((entry) => {
    const name = Array.isArray(entry) ? entry[0] : entry;
    if (isAndroidBuild && !ANDROID_HEALTH_CONNECT_ENABLED && name === 'expo-health-connect') {
      return false;
    }
    if (isAndroidBuild && !ANDROID_MAPS_ENABLED && name === 'expo-maps') {
      return false;
    }
    return true;
  });
}

module.exports = () => {
  const autolinkExclude = [];
  if (isAndroidBuild && !ANDROID_HEALTH_CONNECT_ENABLED) {
    autolinkExclude.push('react-native-health-connect');
  }
  if (isAndroidBuild && !ANDROID_MAPS_ENABLED) {
    autolinkExclude.push('expo-maps');
  }

  const expo = {
    ...appJson.expo,
    // iOS receives updates only for its exact version and build number.
    ...(!isAndroidBuild && {
      updates: { url: `https://u.expo.dev/${appJson.expo.extra.eas.projectId}` },
    }),
    plugins: filterPlugins(appJson.expo.plugins ?? []),
    ...(autolinkExclude.length > 0
      ? {
          autolinking: {
            ...(appJson.expo.autolinking ?? {}),
            exclude: [
              ...(appJson.expo.autolinking?.exclude ?? []),
              ...autolinkExclude,
            ],
          },
        }
      : {}),
  };

  if (ANDROID_MAPS_ENABLED) {
    const mapsApiKey = process.env.GOOGLE_MAPS_API_KEY ?? '';
    expo.android = {
      ...expo.android,
      config: {
        ...expo.android?.config,
        googleMaps: { apiKey: mapsApiKey },
      },
    };
  }

  return expo;
};
