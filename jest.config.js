const expo = require('jest-expo/jest-preset');

module.exports = {
  preset: 'jest-expo',
  // lib/__tests__/hilfe: gemeinsame Hilfen der Tests, selbst keine Tests.
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/', '/__tests__/hilfe/'],
  // Zeitgrenze je Test (OFFEN Nr. 151): 120 s statt Jests Vorgabe von 5 s.
  // Die langen Tests der Quantengeld-Bibliotheken rechnen unter Last bis etwa
  // 40 s. Die Vorgabe griff bei ihnen nur deshalb nicht, weil Jests Zeitgeber
  // erst feuert, wenn die Ereignisschleife frei wird, und diese Tests ohne
  // Pause durchrechnen. Wartet ein Test nach mehr als 5 s Rechnen auf einen
  // Timer oder eine Datei, scheiterte er je nach Last. Ein haengender Test
  // scheitert jetzt nach 120 s.
  testTimeout: 120_000,
  // @noble/post-quantum (lib/pq.ts) und seine @noble-Abhaengigkeiten sind
  // reine ES-Module: Jest muss sie wie die Expo-Pakete uebersetzen. Ebenso
  // plist ab 5 (overrides in package.json); es kommt ueber
  // @expo/config-plugins, das plugins/ laedt. Und domutils ab 4 mit seinen
  // Abhaengigkeiten (overrides); react-native-svg/css laedt es ueber css-select.
  transformIgnorePatterns: [
    expo.transformIgnorePatterns[0].replace('(?!(.pnpm|', '(?!(.pnpm|@noble|plist/|domutils/|dom-serializer/|domhandler/|domelementtype/|entities/|'),
    ...expo.transformIgnorePatterns.slice(1),
  ],
};
