const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  { ignores: ['tmp/**', '.tmp*/**', '.pytest_cache/**', 'dist/**', 'output/**', 'android/**', 'ios/**', 'playwright-report/**', 'test-results/**', 'assets/Barion_Bari_3D_Repository_Starter_Pack/**'] },
  expoConfig,
  { files: ['scripts/**/*.{js,cjs}'], languageOptions: { globals: { __dirname: 'readonly' } } },
  { files: ['jest.setup.js'], languageOptions: { globals: { jest: 'readonly' } } },
  {
    files: ['src/components/bari3d/**/*.{ts,tsx}'],
    rules: {
      // Three.js / React Three Fiber intrinsic element props trigger react/no-unknown-property.
      'react/no-unknown-property': ['warn', { ignore: ['position', 'rotation', 'dispose', 'object', 'intensity'] }],
    },
  },
  {
    ignores: [
      'dist/**',
      '.expo/**',
      'assets/Barion_Bari_3D_Repository_Starter_Pack/**',
    ],
    rules: {
      // React Native Animated values are intentionally read during render to build interpolation nodes.
      'react-hooks/refs': 'off',
      // Event timestamps and one-time state hydration are valid in this non-compiled Expo runtime.
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-effect': 'off',
    },
  },
]);
