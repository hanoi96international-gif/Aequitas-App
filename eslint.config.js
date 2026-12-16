// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  // Erzeugtes, das .gitignore ausschliesst. ESLint liest .gitignore nicht,
  // und die CI prueft die ganze App (`npx expo lint .`): Ohne diese Liste
  // hinge ein lokales Ergebnis davon ab, ob vorher `expo start`, `expo
  // prebuild` oder ein Web-Export lief. Die Muster gelten nur an der Wurzel;
  // `modules/*/android/` (eigener Code) bleibt geprueft, nur dessen Bauordner
  // nicht.
  {
    ignores: [
      'dist/*',
      '.expo/',
      'expo-env.d.ts',
      'web-build/',
      'android/',
      'ios/',
      '.kotlin/',
      'app-example/',
      'modules/*/android/build/',
      'modules/*/android/.cxx/',
    ],
  },
  // Tests: jest.mock() muss vor dem Laden des Moduls stehen, und
  // jest.isolateModules() verlangt require() -- nur so bekommt jeder Fall
  // einen frischen Modulzustand. config.test.ts liest process.env bewusst
  // dynamisch (prueft jede Variable aus einer Liste).
  {
    files: ['**/__tests__/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'import/first': 'off',
      'expo/no-dynamic-env-var': 'off',
    },
  },
]);
