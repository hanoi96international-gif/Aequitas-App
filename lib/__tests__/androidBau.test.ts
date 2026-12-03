// Android-Bau: feste Versionen und ein gepruefter Modell-Download.
//
// Am 03.12.2026 brach der Release-Bau von 1.35.1 ab, ohne dass sich im Repo
// etwas Passendes geaendert hatte: build.gradle des Handerkennungs-Moduls zog
// tasks-vision als "latest.release", und Google veroeffentlichte am selben
// Abend 1.3.0 mit minSdk 28; die App hat minSdk 24. Dieser Test haelt fest,
// dass die eigenen Gradle-Dateien nur feste Versionen nennen, dass
// tasks-vision auf 1.2.3 steht und dass das Handmodell gegen seine SHA-256
// geprueft wird: im Gradle-Task vor dem Packen und in der fertigen APK oder
// im AAB (build-apk.yml, scripts/handmodell_pruefen.sh).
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

/**
 * Entfernt Kommentare aus Groovy- oder Kotlin-Gradle-Text. Zeichenketten
 * bleiben stehen, auch mit "//" darin (Adressen).
 */
function ohneKommentare(text: string): string {
  let aus = '';
  let i = 0;
  while (i < text.length) {
    const zwei = text.slice(i, i + 2);
    const drei = text.slice(i, i + 3);
    if (zwei === '//') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (zwei === '/*') {
      const ende = text.indexOf('*/', i + 2);
      i = ende < 0 ? text.length : ende + 2;
      aus += ' ';
    } else if (drei === "'''" || drei === '"""') {
      const ende = text.indexOf(drei, i + 3);
      const bis = ende < 0 ? text.length : ende + 3;
      aus += text.slice(i, bis);
      i = bis;
    } else if (text[i] === "'" || text[i] === '"') {
      const q = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== q && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      aus += text.slice(i, j + 1);
      i = j + 1;
    } else {
      aus += text[i];
      i++;
    }
  }
  return aus;
}

/** Liefert jede Stelle, an der eine Abhaengigkeit keine feste Version hat. */
function wanderndeVersionen(gradle: string): string[] {
  const text = ohneKommentare(gradle);
  const funde: string[] = [];
  // Koordinate "gruppe:name[:version]" in Anfuehrungszeichen.
  for (const m of text.matchAll(/(['"])([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::([^'"\n]*))?\1/g)) {
    if (m[4] === undefined || !istFest(m[4])) funde.push(m[0]);
  }
  // Version als eigenes Argument (Groovy: version: '...', Kotlin: name = ..., version = ...)
  // oder in einem version { }-Block.
  for (const m of text.matchAll(/\bversion\s*:\s*(['"])([^'"\n]*)\1/g)) {
    if (!istFest(m[2])) funde.push(m[0]);
  }
  for (const m of text.matchAll(/\bname\s*=\s*(['"])[^'"\n]*\1\s*,\s*version\s*=\s*(['"])([^'"\n]*)\2/g)) {
    if (!istFest(m[3])) funde.push(m[0]);
  }
  for (const m of text.matchAll(/\b(?:strictly|require|prefer)\s*\(?\s*(['"])([^'"\n]*)\1/g)) {
    if (!istFest(m[2])) funde.push(m[0]);
  }
  // Woerter, die immer eine wandernde Aufloesung bedeuten.
  for (const m of text.matchAll(/latest\.(?:release|integration|milestone)|\bchanging\s*=\s*true/gi)) {
    funde.push(m[0]);
  }
  return funde;
}

/** Alle eigenen Gradle-Dateien; android/ und ios/ erzeugt expo prebuild. */
function gradleDateien(): { datei: string; text: string }[] {
  const ergebnis: { datei: string; text: string }[] = [];
  const besuchen = (ordner: string, oben: boolean) => {
    for (const eintrag of fs.readdirSync(ordner, { withFileTypes: true })) {
      if (eintrag.name === 'node_modules' || eintrag.name.startsWith('.')) continue;
      if (oben && (eintrag.name === 'android' || eintrag.name === 'ios')) continue;
      const voll = path.join(ordner, eintrag.name);
      if (eintrag.isDirectory()) besuchen(voll, false);
      else if (/\.gradle(\.kts)?$/.test(eintrag.name)) {
        ergebnis.push({ datei: path.relative(wurzel, voll).split(path.sep).join('/'), text: fs.readFileSync(voll, 'utf8') });
      }
    }
  };
  besuchen(wurzel, true);
  return ergebnis;
}

describe('Android-Bau: nur feste Versionen', () => {
  const dateien = gradleDateien();

  it('findet die Gradle-Datei des Handerkennungs-Moduls', () => {
    expect(dateien.map((d) => d.datei)).toContain('modules/mediapipe-hand-detector/android/build.gradle');
  });

  it('keine eigene Gradle-Datei nennt eine wandernde Version', () => {
    for (const { datei, text } of dateien) {
      expect({ datei, funde: wanderndeVersionen(text) }).toEqual({ datei, funde: [] });
    }
  });

  it('tasks-vision steht fest auf 1.2.3 (minSdk 24, die Fassung von 1.35.0)', () => {
    const text = ohneKommentare(fs.readFileSync(BUILD_GRADLE, 'utf8'));
    const nennungen = [...text.matchAll(/com\.google\.mediapipe:tasks-vision:([^'"\s]*)/g)].map((m) => m[1]);
    expect(nennungen).toEqual(['1.2.3']);
  });
});

describe('wanderndeVersionen: jede wandernde Schreibweise faellt auf', () => {
  it.each([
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
    ["implementation group: 'g', name: 'a', version: '1.+'"],
    ["implementation group: 'g', name: 'a', version: 'latest.release'"],
    ['implementation(group = "g", name = "a", version = "1.+")'],
    ["implementation('g:a:1.2.3') { version { strictly '[1.2,1.3)' } }"],
    ['implementation("g:a:1.2.3") { version { prefer("1.+") } }'],
    ["implementation('g:a:1.2.3') { changing = true }"],
    ["classpath 'com.android.tools.build:gradle:8.+'"],
    ["def url = \"https://example.org/a\"; implementation 'g:a:+'"],
    ["/* Kommentar */ implementation 'g:a:+'"],
    ["def s = '// kein Kommentar'; implementation 'g:a:latest.release'"],
  ])('%s', (zeile) => {
    expect(wanderndeVersionen(zeile).length).toBeGreaterThan(0);
  });

  it.each([
    ["implementation 'com.google.mediapipe:tasks-vision:1.2.3'"],
    ['implementation "com.google.guava:guava:27.0.1-android"'],
    ["implementation 'g:a:1.0.0-rc01'"],
    ["implementation 'g:a:1.2.3@aar'"],
    ["implementation 'g:a:1.2.3:sources'"],
    ["implementation group: 'g', name: 'a', version: '1.2.3'"],
    ["implementation('g:a:1.2.3') { version { strictly '1.2.3' } }"],
    ["// implementation 'g:a:latest.release'"],
    ["/* implementation 'g:a:+' */"],
    ['def url = "https://storage.googleapis.com/m/float16/latest/hand_landmarker.task"'],
    ["version = ''"],
    ["project(':expo-modules-core')"],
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
