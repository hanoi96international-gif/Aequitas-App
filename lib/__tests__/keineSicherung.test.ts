// Android-Sicherung und Uebertragung auf ein anderes Geraet sind aus
// (plugins/withKeineSicherung.js).
//
// In AsyncStorage liegen die Sitzungsschluessel von WalletConnect. Mit
// allowBackup an (Expo-Standard) nahm die Android-Sicherung sie mit
// (docs/OFFEN.md im Haupt-Repo, Hinweis aus der Pruefung von #159). Dieser
// Test haelt fest, was das Plugin erzeugt: allowBackup="false" und Regeln,
// die fuer Cloud und Geraeteuebertragung jeden Bereich ausnehmen, ohne
// Ausnahme. build-apk.yml prueft das Ergebnis im Release-Bau
// (scripts/sicherung_pruefen.sh).
import * as fs from 'fs';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../../plugins/withKeineSicherung.js');

const wurzel = path.resolve(__dirname, '..', '..');

// Jeder Bereich, den Android fuer Sicherungsregeln kennt (sortiert).
const ALLE_BEREICHE = [
  'database',
  'device_database',
  'device_file',
  'device_root',
  'device_sharedpref',
  'external',
  'file',
  'root',
  'sharedpref',
];

/** Inhalt zwischen <name> und </name>, genau einmal vorhanden, sonst null. */
function abschnitt(xml: string, name: string): string | null {
  const treffer = [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))];
  return treffer.length === 1 ? treffer[0][1] : null;
}

/** Ob ein Abschnitt jeden Bereich ganz ausnimmt und sonst nichts sagt. */
function nimmtAllesAus(inhalt: string | null): boolean {
  if (inhalt === null) return false;
  const zeilen = inhalt.split('\n').map((z) => z.trim()).filter((z) => z !== '');
  const bereiche = zeilen.map((z) => z.match(/^<exclude domain="([a-z_]+)" path="\." \/>$/)?.[1] ?? null);
  if (bereiche.includes(null)) return false;
  return JSON.stringify([...bereiche].sort()) === JSON.stringify(ALLE_BEREICHE);
}

describe('Regeln ohne Daten', () => {
  it('das Plugin kennt genau die Bereiche von Android', () => {
    expect([...plugin.BEREICHE].sort()).toEqual(ALLE_BEREICHE);
  });

  it('Android 12 und neuer: Cloud und Geraeteuebertragung nehmen jeden Bereich aus', () => {
    const xml: string = plugin.uebertragungXml();
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules>\n')).toBe(true);
    const regeln = abschnitt(xml, 'data-extraction-rules');
    expect(nimmtAllesAus(abschnitt(regeln ?? '', 'cloud-backup'))).toBe(true);
    expect(nimmtAllesAus(abschnitt(regeln ?? '', 'device-transfer'))).toBe(true);
    // Ein fehlender Abschnitt hiesse: diese Art ganz erlaubt.
    expect(xml).not.toMatch(/<include\b/);
    expect(xml).not.toMatch(/disableIfNoEncryptionCapabilities/);
  });

  it('Android 11 und aelter: die Sicherung nimmt jeden Bereich aus', () => {
    const xml: string = plugin.sicherungXml();
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content>\n')).toBe(true);
    expect(nimmtAllesAus(abschnitt(xml, 'full-backup-content'))).toBe(true);
    expect(xml).not.toMatch(/<include\b/);
  });

  it.each([
    ['ein Bereich fehlt', (x: string) => x.replace('    <exclude domain="database" path="." />\n', '')],
    ['ein Pfad statt des ganzen Bereichs', (x: string) => x.replace('domain="database" path="."', 'domain="database" path="RKStorage"')],
    ['ein include', (x: string) => x.replace('<device-transfer>\n', '<device-transfer>\n    <include domain="file" path="." />\n')],
    ['ohne device-transfer', (x: string) => x.replace(/ {2}<device-transfer>[\s\S]*<\/device-transfer>\n/, '')],
    ['device-transfer doppelt', (x: string) => x.replace('</data-extraction-rules>', '  <device-transfer>\n  </device-transfer>\n</data-extraction-rules>')],
    ['ein unbekannter Bereich', (x: string) => x.replace('domain="external"', 'domain="extern"')],
  ])('Missbrauch faellt auf: %s', (_name, aendern) => {
    const xml = aendern(plugin.uebertragungXml());
    expect(xml).not.toBe(plugin.uebertragungXml());
    const regeln = abschnitt(xml, 'data-extraction-rules') ?? '';
    const beide = nimmtAllesAus(abschnitt(regeln, 'cloud-backup')) && nimmtAllesAus(abschnitt(regeln, 'device-transfer'));
    expect(beide && !/<include\b/.test(xml)).toBe(false);
  });
});

describe('Manifest und Einstellungen', () => {
  function manifest(attribute: Record<string, string>) {
    return { manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication', ...attribute } }] } };
  }

  it('setzt allowBackup=false und beide Regeldateien, auch gegen andere Werte', () => {
    const m = plugin.manifestSetzen(
      manifest({
        'android:allowBackup': 'true',
        'android:dataExtractionRules': '@xml/secure_store_data_extraction_rules',
        'android:fullBackupContent': '@xml/secure_store_backup_rules',
      }),
    );
    expect(m.manifest.application[0].$).toEqual({
      'android:name': '.MainApplication',
      'android:allowBackup': 'false',
      'android:dataExtractionRules': '@xml/aequitas_keine_uebertragung',
      'android:fullBackupContent': '@xml/aequitas_keine_sicherung',
    });
    // Zweimal angewandt: dasselbe Ergebnis.
    expect(plugin.manifestSetzen(m)).toEqual(m);
  });

  it('ohne <application> bricht das Plugin ab, statt still nichts zu setzen', () => {
    expect(() => plugin.manifestSetzen({ manifest: { $: {} } })).toThrow();
  });

  it('app.json: allowBackup aus, Regeln von expo-secure-store aus, Plugin eingetragen', () => {
    const expo = JSON.parse(fs.readFileSync(path.join(wurzel, 'app.json'), 'utf8')).expo;
    expect(expo.android.allowBackup).toBe(false);
    const plugins: unknown[] = expo.plugins;
    expect(plugins).toContain('./plugins/withKeineSicherung.js');
    const secureStore = plugins.filter((p) => p === 'expo-secure-store' || (Array.isArray(p) && p[0] === 'expo-secure-store'));
    expect(secureStore).toEqual([['expo-secure-store', { configureAndroidBackup: false }]]);
  });

  it('build-apk.yml prueft das zusammengefuehrte Manifest, die CI die Missbrauchsfaelle', () => {
    const wf = fs.readFileSync(path.join(wurzel, '.github', 'workflows', 'build-apk.yml'), 'utf8');
    expect(wf).toContain('bash scripts/sicherung_pruefen.sh "$manifest" android/app/src/main/res/xml plugins/withKeineSicherung.js');
    const ci = fs.readFileSync(path.join(wurzel, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('bash scripts/test_sicherung_pruefen.sh');
  });
});
