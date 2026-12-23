// Metro config: web support for the Duely web app (and the desktop app built from it).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// expo-sqlite on web ships wa-sqlite as a .wasm asset.
config.resolver.assetExts.push('wasm');

// Phone-only native modules get web stand-ins in src/web-shims.
const WEB_SHIMS = {
  'react-native-android-widget': 'android-widget.tsx',
  'react-native-document-scanner-plugin': 'document-scanner.ts',
  'react-native-keyboard-controller': 'keyboard-controller.tsx',
  '@react-native-google-signin/google-signin': 'google-signin.ts',
  'expo-secure-store': 'secure-store.ts',
  'expo-task-manager': 'task-manager.ts',
  'expo-background-task': 'background-task.ts',
  'expo-notifications': 'notifications.ts',
};
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // tslib's ESM wrapper breaks Metro's web interop (`__extends` of undefined); use its plain ESM build.
  if (platform === 'web' && moduleName === 'tslib') {
    return { type: 'sourceFile', filePath: require.resolve('tslib/tslib.es6.mjs') };
  }
  if (platform === 'web' && WEB_SHIMS[moduleName]) {
    return { type: 'sourceFile', filePath: path.join(__dirname, 'src/web-shims', WEB_SHIMS[moduleName]) };
  }
  return upstream ? upstream(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
};

// expo-sqlite on web uses SharedArrayBuffer, which needs cross-origin isolation (dev server).
config.server.enhanceMiddleware = (middleware) => (req, res, next) => {
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  return middleware(req, res, next);
};

module.exports = config;
