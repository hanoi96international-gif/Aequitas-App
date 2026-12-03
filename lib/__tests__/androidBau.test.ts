// Android-Bau: feste Versionen und ein gepruefter Modell-Download.
//
// Am 03.12.2026 brach der Release-Bau von 1.35.1 ab, ohne dass sich im Repo
// etwas Passendes geaendert hatte: build.gradle des Handerkennungs-Moduls zog
// tasks-vision als "latest.release", und Google veroeffentlichte am selben
// Abend 1.3.0 mit minSdk 28; die App hat minSdk 24. Dieser Test haelt fest,
// dass die eigenen Gradle-Dateien jede Abhaengigkeit nur in einer Form nennen,
// "gruppe:name:version" mit fester Version, und alles andere abweisen (Map-
// und Kotlin-Schreibweise, Versionskataloge, Regeln, die Versionen setzen),
// dass tasks-vision auf 1.2.3 steht und dass das Handmodell gegen seine
// SHA-256 geprueft wird: im Gradle-Task vor dem Packen und in der fertigen
// APK oder im AAB (build-apk.yml, scripts/handmodell_pruefen.sh). Gradle-
// Dateien unter node_modules und im erzeugten android/ liest er nicht.
import * as fs from 'fs';
import * as path from 'path';

const wurzel = path.resolve(__dirname, '..', '..');
const MODUL = path.join(wurzel, 'modules', 'mediapipe-hand-detector', 'android');
const BUILD_GRADLE = path.join(MODUL, 'build.gradle');
const SUMMENDATEI = path.join(MODUL, 'hand_landmarker.task.sha256');

// Dieselbe Summe wie im Dockerfile des Vergleichsdienstes
// (aequitas-biometric-beta, matching-service/Dockerfile): App und Dienst
// muessen dasselbe Modell verwenden, sonst stimmen die Landmarken nicht
// ueberein. Ein Wechsel ist eine bewusste Aenderung an beiden Stellen und hier.
const HANDMODELL_SHA256 = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';

// Eine feste Version: Zahlen mit Punkten, danach hoechstens ein Zusatz wie
// "-android" oder "-rc01", ein Classifier (":sources") und ein Typ ("@aar").
// Kein "+", kein Bereich, kein "latest.*", keine Variable.
const FESTE_VERSION = /^\d+(?:\.\d+)*(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?(?::[A-Za-z0-9_.-]+)?(?:@[a-z]+)?$/;

function istFest(version: string): boolean {
  return FESTE_VERSION.test(version) && !/snapshot/i.test(version);
}

// Konfigurationen, unter denen Gradle Abhaengigkeiten fuehrt: implementation,
// api, classpath, testImplementation, kapt, coreLibraryDesugaring und so fort.
const KONFIGURATION =
  '(?:[a-z][A-Za-z]*)?(?:[Ii]mplementation|[Aa]pi|[Cc]ompileOnly|[Rr]untimeOnly|[Cc]lasspath|[Kk]apt|[Kk]sp|' +
  '[Aa]nnotationProcessor|[Cc]ompile|[Rr]untime|[Dd]esugaring|[Ll]intChecks)';

// Eine Zeile, die mit einer Konfiguration beginnt, nennt eine Abhaengigkeit.
const DEKLARATION = new RegExp(`^\\s*${KONFIGURATION}\\b(?!\\s*[=.{])`);

// Die einzige erlaubte Form einer Abhaengigkeit: "gruppe:name:version" in
// Anfuehrungszeichen, mit oder ohne Klammern, oder project(':modul');
// danach hoechstens ein Zeilenkommentar.
const ERLAUBTE_DEKLARATION = new RegExp(
  `^\\s*${KONFIGURATION}\\s*(?:\\(\\s*)?` +
    `(?:(['"])[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:([^'"\\s]+)\\1|project\\s*\\(\\s*(['"]):[A-Za-z0-9_.:-]+\\3\\s*\\))` +
    `\\s*\\)?\\s*(?://.*)?$`,
);

/**
 * Entfernt Kommentare aus Groovy- oder Kotlin-Gradle-Text. Zeichenketten
 * bleiben stehen, auch mit "//" darin (Adressen); mit leeren = true bleiben
 * nur ihre Anfuehrungszeichen. Ein nicht geschlossener Blockkommentar oder
 * eine nicht geschlossene dreifache Zeichenkette wirft: Der Rest der Datei
 * bliebe sonst ungeprueft.
 */
function ohneKommentare(text: string, leeren = false): string {
  let aus = '';
  let i = 0;
  while (i < text.length) {
    const zwei = text.slice(i, i + 2);
    const drei = text.slice(i, i + 3);
    if (zwei === '//') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (zwei === '/*') {
      const ende = text.indexOf('*/', i + 2);
      if (ende < 0) throw new Error('Blockkommentar nicht geschlossen');
      i = ende + 2;
      aus += ' ';
    } else if (drei === "'''" || drei === '"""') {
      const ende = text.indexOf(drei, i + 3);
      if (ende < 0) throw new Error('Zeichenkette nicht geschlossen');
      aus += leeren ? drei + drei : text.slice(i, ende + 3);
      i = ende + 3;
    } else if (text[i] === "'" || text[i] === '"') {
      const q = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== q && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      aus += leeren ? q + q : text.slice(i, j + 1);
      i = j + 1;
    } else {
      aus += text[i];
      i++;
    }
  }
  return aus;
}

/**
 * Liefert jede Stelle, an der eine Abhaengigkeit keine feste Version hat oder
 * nicht in der einzigen erlaubten Form steht. Leer heisst: alles fest.
 */
function wanderndeVersionen(gradle: string): string[] {
  let text: string;
  let ohneText: string;
  try {
    text = ohneKommentare(gradle);
    ohneText = ohneKommentare(gradle, true);
  } catch (e) {
    return [(e as Error).message];
  }
  const funde: string[] = [];
  // Jede Zeile, die eine Abhaengigkeit nennt, steht in der erlaubten Form.
  // Geprueft am Rohtext: Auch was ein falsch erkannter Kommentar verdeckt,
  // faellt so auf.
  for (const zeile of gradle.split('\n')) {
    if (!DEKLARATION.test(zeile)) continue;
    const m = zeile.match(ERLAUBTE_DEKLARATION);
    if (!m || (m[2] !== undefined && !istFest(m[2]))) funde.push(zeile.trim());
  }
  // Koordinate "gruppe:name[:version]" in Anfuehrungszeichen, auch mitten in
  // einer Zeile.
  for (const m of text.matchAll(/(['"])([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::([^'"\n]*))?\1/g)) {
    if (m[4] === undefined || !istFest(m[4])) funde.push(m[0]);
  }
  // Version in einem version { }-Block.
  for (const m of text.matchAll(/\b(?:strictly|require|prefer)\s*\(?\s*(['"])([^'"\n]*)\1/g)) {
    if (!istFest(m[2])) funde.push(m[0]);
  }
  // Woerter, die immer eine wandernde Aufloesung bedeuten.
  for (const m of text.matchAll(/latest\.(?:release|integration|milestone)|\bchanging\s*=\s*true/gi)) {
    funde.push(m[0]);
  }
  // Ausserhalb von Zeichenketten: Map- und Kotlin-Schreibweise (group:,
  // name =, version = ...), Kotlin mit getrennten Argumenten, Versionen aus
  // einem Katalog (libs.) und Versionen, die eine Regel nachtraeglich setzt.
  for (const m of ohneText.matchAll(/\b(?:group|name|version)\s*:(?!:)|[(,]\s*(?:group|name|version)\s*=/g)) {
    funde.push(m[0]);
  }
  for (const m of ohneText.matchAll(new RegExp(`\\b${KONFIGURATION}\\s*\\(\\s*(['"])\\1\\s*,`, 'g'))) {
    funde.push(m[0]);
  }
  for (const m of ohneText.matchAll(
    /\blibs\.|\b(?:versionCatalogs|resolutionStrategy|eachDependency|useVersion|useTarget|dependencySubstitution)\b/g,
  )) {
    funde.push(m[0]);
  }
  return funde;
}

/** Alle eigenen Dateien mit dieser Endung; android/ und ios/ erzeugt expo prebuild. */
function eigeneDateien(endung: RegExp): { datei: string; text: string }[] {
  const ergebnis: { datei: string; text: string }[] = [];
  const besuchen = (ordner: string, oben: boolean) => {
    for (const eintrag of fs.readdirSync(ordner, { withFileTypes: true })) {
      if (eintrag.name === 'node_modules' || eintrag.name.startsWith('.')) continue;
      if (oben && (eintrag.name === 'android' || eintrag.name === 'ios')) continue;
      const voll = path.join(ordner, eintrag.name);
      if (eintrag.isDirectory()) besuchen(voll, false);
      else if (endung.test(eintrag.name)) {
        ergebnis.push({ datei: path.relative(wurzel, voll).split(path.sep).join('/'), text: fs.readFileSync(voll, 'utf8') });
      }
    }
  };
  besuchen(wurzel, true);
  return ergebnis;
}

describe('Android-Bau: nur feste Versionen', () => {
  const dateien = eigeneDateien(/\.gradle(\.kts)?$/);

  it('findet die Gradle-Datei des Handerkennungs-Moduls', () => {
    expect(dateien.map((d) => d.datei)).toContain('modules/mediapipe-hand-detector/android/build.gradle');
  });

  it('keine eigene Gradle-Datei nennt eine wandernde Version', () => {
    for (const { datei, text } of dateien) {
      expect({ datei, funde: wanderndeVersionen(text) }).toEqual({ datei, funde: [] });
    }
  });

  it('kein eigener Versionskatalog (.toml), dessen Versionen der Waechter nicht liest', () => {
    expect(eigeneDateien(/\.toml$/).map((d) => d.datei)).toEqual([]);
  });

  it('tasks-vision steht fest auf 1.2.3 (minSdk 24, die Fassung von 1.35.0)', () => {
    const text = ohneKommentare(fs.readFileSync(BUILD_GRADLE, 'utf8'));
    const nennungen = [...text.matchAll(/com\.google\.mediapipe:tasks-vision:([^'"\s]*)/g)].map((m) => m[1]);
    expect(nennungen).toEqual(['1.2.3']);
  });
});

describe('wanderndeVersionen: abgewiesen wird, was nicht fest in der einen Form steht', () => {
  it.each([
    // Wandernde Versionen in der erlaubten Form.
    ["implementation 'com.google.mediapipe:tasks-vision:latest.release'"],
    ['implementation "com.google.mediapipe:tasks-vision:latest.integration"'],
    ["implementation 'g.h:a-b:latest.milestone'"],
    ['implementation("com.google.mediapipe:tasks-vision:latest.release")'],
    ["implementation 'g:a:+'"],
    ["implementation 'g:a:1.+'"],
    ["implementation 'g:a:1.2.+'"],
    ["implementation 'g:a:[1.2,2.0)'"],
    ["implementation 'g:a:(,1.3]'"],
    ["implementation 'g:a:[1.2,)'"],
    ["implementation 'g:a:1.2.3-SNAPSHOT'"],
    ["implementation 'g:a'"],
    ['implementation "g:a:${tasksVisionVersion}"'],
    ['implementation "g:a:$tasksVisionVersion"'],
    ["implementation 'g:a:' + tasksVisionVersion"],
    ["classpath 'com.android.tools.build:gradle:8.+'"],
    ["testImplementation 'g:a:+'"],
    ["def url = \"https://example.org/a\"; implementation 'g:a:+'"],
    ["dependencies { implementation 'g:a:+' }"],
    ["/* Kommentar */ implementation 'g:a:+'"],
    ["def s = '// kein Kommentar'; implementation 'g:a:latest.release'"],
    // Map- und Kotlin-Schreibweise, in jeder Reihenfolge, mit und ohne Version.
    ["implementation group: 'g', name: 'a', version: '1.+'"],
    ["implementation group: 'g', name: 'a', version: 'latest.release'"],
    ["implementation group: 'g', name: 'a', version: '1.2.3'"],
    ["implementation group: 'g', name: 'a', version: tasksVisionVersion"],
    ["implementation group: 'g', name: 'a'"],
    ['implementation(group = "g", name = "a", version = "1.+")'],
    ['implementation(group = "g", version = "1.+", name = "a")'],
    ['implementation(group = "g", name = "a", version = v)'],
    ['implementation("g", "a", "1.+")'],
    // Versionen in einem Block oder aus einer Regel.
    ["implementation('g:a:1.2.3') { version { strictly '[1.2,1.3)' } }"],
    ["implementation('g:a:1.2.3') { version { strictly '1.2.3' } }"],
    ["implementation('g:a:1.2.3') {\n  version { strictly '[1.2,1.3)' }\n}"],
    ['implementation("g:a:1.2.3") { version { prefer("1.+") } }'],
    ["implementation('g:a:1.2.3') { changing = true }"],
    ["configurations.all { resolutionStrategy.eachDependency { useVersion '1.+' } }"],
    ["configurations.all { resolutionStrategy { force 'g:a:1.2.3' } }"],
    ["substitute module('g:a') using module('g:a:1.2.3')"],
    // Versionskatalog und Dateien ohne Version.
    ['implementation(libs.tasks.vision)'],
    ['implementation libs.tasks.vision'],
    ["implementation files('libs/a.aar')"],
    ["implementation fileTree(dir: 'libs', include: ['*.aar'])"],
    // Mitten in einer Zeile, wo die Zeilenregel nicht greift: Hier faellt
    // jede Form an ihrer eigenen Regel auf.
    ["dependencies { implementation('g:a:1.2.3') { version { strictly '[1.2,1.3)' } } }"],
    ["dependencies { implementation('g:a:1.2.3') { changing = true } }"],
    ["dependencies { implementation group: 'g', name: 'a', version: v }"],
    ['dependencies { implementation(group = "g", name = "a", version = v) }'],
    ['dependencies { implementation("g", "a", "1.+") }'],
    ['dependencies { implementation(libs.tasks.vision) }'],
    // Text, den der Kommentarfilter falsch liest, verdeckt nichts.
    ["def r = /a\\/*/\nimplementation 'g:a:+'\n/* x */"],
    ["def r = /a\\/*/\nimplementation 'g:a:+'"],
    ["def r = /a\\/*/\ndependencies { implementation 'g:a:+' }"],
    ["def s = '''\nimplementation 'g:a:+'"],
    ["def s = '''\ndependencies { implementation libs.tasks.vision }"],
  ])('%s', (zeile) => {
    expect(wanderndeVersionen(zeile).length).toBeGreaterThan(0);
  });

  it.each([
    ["implementation 'com.google.mediapipe:tasks-vision:1.2.3'"],
    ['implementation "com.google.guava:guava:27.0.1-android"'],
    ["implementation 'g:a:1.0.0-rc01'"],
    ["implementation 'g:a:1.2.3@aar'"],
    ["implementation 'g:a:1.2.3:sources'"],
    ["implementation('g:a:1.2.3')"],
    ['implementation("g:a:1.2.3")'],
    ["implementation 'g:a:1.2.3' // Grund"],
    ["implementation project(':expo-modules-core')"],
    ["// implementation 'g:a:latest.release'"],
    ["/* implementation 'g:a:+' */"],
    ['def url = "https://storage.googleapis.com/m/float16/latest/hand_landmarker.task"'],
    ["version = ''"],
    ["group = 'expo.modules.mediapipehanddetector'"],
    ["project(':expo-modules-core')"],
    ['compileSdkVersion safeExtGet("compileSdkVersion", 36)'],
    ['logger.lifecycle("Datei name: x, version: y")'],
    ['if (inhalt ==~ /[0-9a-f]{64}  hand_landmarker\\.task\\n?/) {}'],
  ])('%s', (zeile) => {
    expect(wanderndeVersionen(zeile)).toEqual([]);
  });
});

describe('Handmodell: geprueft, nicht geglaubt', () => {
  const gradle = ohneKommentare(fs.readFileSync(BUILD_GRADLE, 'utf8'));

  it('die Summendatei nennt genau das Modell des Vergleichsdienstes', () => {
    const inhalt = fs.readFileSync(SUMMENDATEI, 'utf8');
    expect(inhalt).toMatch(/^[0-9a-f]{64} {2}hand_landmarker\.task\n?$/);
    expect(inhalt.slice(0, 64)).toBe(HANDMODELL_SHA256);
  });

  it('der Gradle-Task prueft jedes Modell gegen die Summendatei, auch ein schon vorhandenes', () => {
    expect(gradle).toContain('file("hand_landmarker.task.sha256")');
    expect(gradle).toContain('MessageDigest.getInstance("SHA-256")');
    // Bis 1.35.1 uebersprang der Task ein vorhandenes Modell ungeprueft.
    expect(gradle).not.toMatch(/\bonlyIf\b/);
  });

  it('der Download hat feste Grenzen fuer Zeit und Groesse', () => {
    expect(gradle).toMatch(/connectTimeout = 30_000/);
    expect(gradle).toMatch(/readTimeout = 60_000/);
    expect(gradle).toMatch(/long grenze = 64L \* 1024 \* 1024/);
    // Gesamtfrist, nach jedem Lesen geprueft: readTimeout allein begrenzt
    // einen Server nicht, der knapp darunter tropfenweise sendet.
    expect(gradle).toMatch(/long fristMillis = 5L \* 60 \* 1000/);
    expect(gradle).toMatch(/while \(\(n = input\.read\(puffer\)\) != -1\) \{\s*if \(System\.nanoTime\(\) - ende > 0\) \{/);
  });

  it('der Download folgt keiner Weiterleitung und nimmt nur die Antwort 200', () => {
    expect(gradle).toMatch(/instanceFollowRedirects = false/);
    expect(gradle).toMatch(/if \(verbindung\.responseCode != 200\) \{\s*throw new GradleException/);
  });

  it('build-apk.yml prueft das Modell im fertigen Paket', () => {
    const wf = fs.readFileSync(path.join(wurzel, '.github', 'workflows', 'build-apk.yml'), 'utf8');
    expect(wf).toContain(
      'bash scripts/handmodell_pruefen.sh "$PAKET" modules/mediapipe-hand-detector/android/hand_landmarker.task.sha256',
    );
  });

  it('die CI fuehrt die Missbrauchstests des Pruefskripts aus', () => {
    const ci = fs.readFileSync(path.join(wurzel, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('bash scripts/test_handmodell_pruefen.sh');
  });
});
