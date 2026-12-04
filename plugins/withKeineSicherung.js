const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

// Keine Android-Sicherung der App-Daten und keine Uebertragung auf ein
// anderes Geraet.
//
// Geheimes (Seed, Wallet-Schluessel, Schluessel des Quantengelds) liegt in
// expo-secure-store und ist an den Schluesselspeicher dieses Geraets
// gebunden. In AsyncStorage liegen aber die Sitzungsdaten von WalletConnect,
// darunter die Sitzungsschluessel des SDK: Mit ihnen lassen sich Nachrichten
// dieser Sitzung lesen und faelschen. Ohne diese Einstellung nahm die
// Android-Sicherung (Expo-Standard: allowBackup an) sie mit. Was die App
// selbst in AsyncStorage und in Dateien ablegt, ist nicht geheim oder mit
// Schluesseln aus expo-secure-store verschluesselt, die keine Sicherung
// mitnimmt. Die Wallet richtet man auf einem neuen Geraet aus dem Seed neu ein.
//
// Drei Stellen, weil Android sie je nach Version liest:
// - android:allowBackup="false": keine Sicherung in die Cloud. Bis Android 11
//   auch keine Uebertragung von Geraet zu Geraet und keine Sicherung ueber adb.
// - android:dataExtractionRules (Android 12 und neuer): Auf manchen Geraeten
//   uebertraegt Android die Daten trotz allowBackup="false" auf ein neues
//   Geraet. Die Regeln nehmen jeden Bereich aus, fuer die Cloud und fuer die
//   Uebertragung.
// - android:fullBackupContent (Android 11 und aelter): dieselben Ausschluesse
//   als zweite Sicherung neben allowBackup="false".
//
// expo-secure-store bringt eigene Regeln mit, die nur seine Daten ausnehmen;
// app.json schaltet sie ab (configureAndroidBackup: false). android/ erzeugt
// expo prebuild neu, deshalb steht das hier und nicht im erzeugten Manifest.
// build-apk.yml prueft das zusammengefuehrte Manifest des Release-Baus
// (scripts/sicherung_pruefen.sh).

const UEBERTRAGUNG = 'aequitas_keine_uebertragung';
const SICHERUNG = 'aequitas_keine_sicherung';

// Jeder Bereich, den Android kennt. path="." ist der ganze Bereich: Ein
// Ordner nimmt alles darunter mit.
const BEREICHE = [
  'root',
  'file',
  'database',
  'sharedpref',
  'external',
  'device_root',
  'device_file',
  'device_database',
  'device_sharedpref',
];

function ausschluesse(einzug) {
  return BEREICHE.map((b) => `${einzug}<exclude domain="${b}" path="." />`);
}

/** res/xml/aequitas_keine_uebertragung.xml (Android 12 und neuer). */
function uebertragungXml() {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<data-extraction-rules>',
    '  <cloud-backup>',
    ...ausschluesse('    '),
    '  </cloud-backup>',
    '  <device-transfer>',
    ...ausschluesse('    '),
    '  </device-transfer>',
    '</data-extraction-rules>',
    '',
  ].join('\n');
}

/** res/xml/aequitas_keine_sicherung.xml (Android 11 und aelter). */
function sicherungXml() {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<full-backup-content>',
    ...ausschluesse('  '),
    '</full-backup-content>',
    '',
  ].join('\n');
}

/** Setzt die drei Attribute am <application>-Element (auch fuer Tests). */
function manifestSetzen(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.$['android:allowBackup'] = 'false';
  app.$['android:dataExtractionRules'] = `@xml/${UEBERTRAGUNG}`;
  app.$['android:fullBackupContent'] = `@xml/${SICHERUNG}`;
  return manifest;
}

function withKeineSicherung(config) {
  config = withAndroidManifest(config, (c) => {
    c.modResults = manifestSetzen(c.modResults);
    return c;
  });
  return withDangerousMod(config, [
    'android',
    async (c) => {
      const ordner = path.join(c.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(ordner, { recursive: true });
      fs.writeFileSync(path.join(ordner, `${UEBERTRAGUNG}.xml`), uebertragungXml());
      fs.writeFileSync(path.join(ordner, `${SICHERUNG}.xml`), sicherungXml());
      return c;
    },
  ]);
}

module.exports = withKeineSicherung;
module.exports.BEREICHE = BEREICHE;
module.exports.UEBERTRAGUNG = UEBERTRAGUNG;
module.exports.SICHERUNG = SICHERUNG;
module.exports.uebertragungXml = uebertragungXml;
module.exports.sicherungXml = sicherungXml;
module.exports.manifestSetzen = manifestSetzen;
