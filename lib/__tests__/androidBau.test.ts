// Android-Bau: feste Versionen und ein gepruefter Modell-Download.
//
// Am 03.12.2026 brach der Release-Bau von 1.35.1 ab, ohne dass sich im Repo
// etwas Passendes geaendert hatte: build.gradle des Handerkennungs-Moduls zog
// tasks-vision als "latest.release", und Google veroeffentlichte am selben
// Abend 1.3.0 mit minSdk 28; die App hat minSdk 24. Dieser Test haelt fest,
// dass die eigenen Gradle-Dateien jede Abhaengigkeit nur in einer Form nennen,
// "gruppe:name:version" mit fester Version oder project(':modul'), dass
// tasks-vision auf 1.2.3 steht und dass das Handmodell gegen seine SHA-256
// geprueft wird: im Gradle-Task vor dem Packen und in der fertigen APK oder im
// AAB (build-apk.yml, scripts/handmodell_pruefen.sh).
//
// Der Waechter (wanderndeVersionen) liest Text, er fuehrt Gradle nicht aus.
// Er verlangt die eine Form bei jedem Konfigurationswort (implementation,
// api, classpath, ...) an jeder Stelle der Datei, auch in Kommentaren und
// Zeichenketten, weil er Groovy nicht sicher zerlegen kann. Daneben weist er
// ab: jedes Wort mit "ependenc" ausser dem Block "dependencies {" und
// useCoreDependencies() (also dependencies.add, getDependencies(),
// withDependencies, dependencyFactory und so fort), jedes Wort add, addAll,
// addProvider und so fort, auch auf einem Empfaenger (delegate.add, h.add mit
// einem Closure-Parameter), ausser sockets.add(s) als eigener Anweisung
// (davor ueber Leerraum nur "{", ";" oder der Anfang des Texts; das gilt in
// jeder Gradle-Datei, gebraucht wird es im Waechter des Downloads),
// extendsFrom, Versionskataloge und Regeln, die Versionen setzen, die Woerter
// strictly, require, prefer, reject und changing, version mit einem Wert
// (Plugin-Version, Map-Schreibweise), eine Koordinate, die mit "+" an einem
// ":" zusammengesetzt wird, jedes apply ausser einem Plugin nach ID und dem
// Plugin aus expo-modules-core und jeden Schraegstrich ausserhalb von
// Kommentaren und Zeichenketten: Groovy liest ihn je nach Zusammenhang als
// Teilen oder als Beginn eines Slashy-Strings, und dessen Anfuehrungszeichen
// ordnete der Waechter sonst falsch zu. Erlaubt ist nur ein Slashy-String
// direkt nach "==~" auf einer Zeile, ohne Anfuehrungszeichen, "$" und "\/"
// (so prueft der Waechter des Downloads die Summendatei). Ebenso weist er ab,
// was Groovy anders zerlegt als er: jedes "\r", ein "\" in einer dreifachen
// Zeichenkette, sechs oder mehr Anfuehrungszeichen in Folge an ihrem Ende
// und ausserhalb von Kommentaren und Zeichenketten "$/" (Beginn eines
// Dollar-Slashy-Strings, auch vor "//" und "/*") und "#" ("#!" am Anfang des
// Texts ist fuer Groovy ein Kommentar bis zum Zeilenende). Code in "${...}"
// und "$name" einer Zeichenkette mit doppelten Anfuehrungszeichen prueft er
// wie Code ausserhalb von Zeichenketten, aber ohne die Ausnahmen fuer den
// Block "dependencies {" und fuer sockets.add(s). In "${...}" laesst er nur
// Namen, Ziffern, Punkte, Kommas, Klammern und Leerzeichen zu, in "$name" nur
// einen Namen aus ASCII, auch mit Punkten. Jedes andere "$" darin weist er ab,
// ebenso einen Namen, dem ein Zeichen ausserhalb von ASCII folgt (Groovy
// zaehlt etwa Umlaute zum Namen). Nicht sieht er eine Koordinate, die Groovy
// anders aus Teilen zusammensetzt (join, GString), wenn sie ohne
// Konfigurationswort und ohne diese Woerter in den Bau kommt, etwa ueber
// einen Namen in einer Zeichenkette (project['dependencies'],
// delegate.'add'(x), 'add' x, invokeMethod, evaluate) oder ueber eine eigene
// Konfiguration; das bleibt Sache der Pruefung jedes PRs. Gradle-Dateien
// unter node_modules und im erzeugten android/ liest er nicht.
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

// Ein Konfigurationswort als ganzes Wort, ohne folgendes "=", "." oder "{"
// (Zuweisung, Eigenschaft oder Block der Konfiguration selbst).
const KONFIGURATIONSWORT = new RegExp(`\\b${KONFIGURATION}\\b(?!\\s*[=.{])`, 'g');

// Die einzige erlaubte Form ab einem Konfigurationswort: "gruppe:name:version"
// in Anfuehrungszeichen, mit oder ohne Klammern, oder project(':modul').
// Danach folgt in der Zeile nur noch ein Zeilenkommentar, ";" oder "}": kein
// Block, kein weiteres Argument, kein "+".
const ERLAUBTE_FORM = new RegExp(
  `${KONFIGURATION}\\s*(?:\\(\\s*)?` +
    `(?:(['"])[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:([^'"\\s]+)\\1|project\\s*\\(\\s*(['"]):[A-Za-z0-9_.:-]+\\3\\s*\\))` +
    `\\s*\\)?[ \\t]*(?=$|//|;|\\})`,
  'my',
);

// apply fuehrt fremde Skripte mit allen Rechten des Baus aus, die dieser
// Waechter nicht liest. Erlaubt sind ein Plugin nach seiner ID und das Plugin
// aus expo-modules-core, genau so, wie die Expo-Vorlage es einbindet.
const ERLAUBTES_APPLY = /^apply (?:plugin: '[A-Za-z0-9_.-]+'|from: expoModulesCorePlugin)[ \t]*$/;
const EXPO_PLUGIN =
  'def expoModulesCorePlugin = new File(project(":expo-modules-core").projectDir.absolutePath, "ExpoModulesCorePlugin.gradle")';

/**
 * Die Zeile um eine Stelle, ohne Einrueckung: so steht ein Fund im
 * Testbericht. Gesucht wird nur bis zu 200 Zeichen davor und danach; eine
 * laengere Zeile steht gekuerzt im Bericht. So kostet jeder Fund hoechstens
 * 400 Zeichen, auch in einer Datei ohne Zeilenumbruch.
 */
function zeileBei(text: string, stelle: number): string {
  const von = Math.max(0, stelle - 200);
  const davor = text.slice(von, stelle).lastIndexOf('\n');
  const danach = text.slice(stelle, stelle + 200).indexOf('\n');
  const anfang = davor < 0 ? von : von + davor + 1;
  const ende = danach < 0 ? Math.min(text.length, stelle + 200) : stelle + danach;
  return text.slice(anfang, ende).trim();
}

/**
 * Ob genau diese Anweisung an dieser Stelle steht und dort eine eigene
 * Anweisung ist: Davor steht, ueber Leerraum und Zeilenumbrueche hinweg, nur
 * "{", ";" oder der Anfang des Texts. Damit steht kein Empfaenger davor,
 * auch nicht ueber ".", "?.", ".@", ".&" oder "::" mit Leerraum oder einem
 * Zeilenumbruch dazwischen. "}" zaehlt nicht: "foo {} sockets.add(s)" auf
 * einer Zeile ist in Groovy eine Befehlskette, add laeuft dann auf dem
 * Ergebnis von foo.
 */
function alsAnweisung(text: string, stelle: number, anweisung: string): boolean {
  if (stelle < 0 || !text.startsWith(anweisung, stelle)) return false;
  let i = stelle - 1;
  while (i >= 0 && /\s/.test(text[i])) i--;
  return i < 0 || '{;'.includes(text[i]);
}

/** Ob der klebrige Ausdruck genau an dieser Stelle des Texts passt. */
function folgt(text: string, stelle: number, klebrig: RegExp): boolean {
  klebrig.lastIndex = stelle;
  return klebrig.test(text);
}

/**
 * Der einzige Slashy-String, den der Waechter durchlaesst: eine Zeile, ohne
 * Anfuehrungszeichen und "$", und kein "\" vor einem "/". Ohne "\/" endet er
 * fuer Groovy wie fuer den Waechter am naechsten "/", und ohne "$" enthaelt
 * er keinen Code.
 */
const SLASHY = /\/(?:[^'"\n/\\$]|\\(?!\/))*\//y;

/**
 * Was nach einem "$" in einer Zeichenkette mit doppelten Anfuehrungszeichen
 * stehen darf: "{...}" mit Namen, Ziffern, ".", ",", Klammern und Leerzeichen
 * darin, also ohne Zeichenkette, Block, Closure und weiteres "$", oder ein
 * Name aus ASCII mit Punkten ("$a.b"). Beides liest Groovy als Code.
 */
const GSTRING_CODE = /\{([\w.(), ]*)\}|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/y;

/**
 * Der Code der "$"-Stellen einer Zeichenkette mit doppelten Anfuehrungszeichen
 * zwischen von und bis (ohne die Anfuehrungszeichen). "\" nimmt das naechste
 * Zeichen mit. Ein "$" ohne die Form von GSTRING_CODE wirft: In "${...}"
 * koennte eine Zeichenkette oder ein Closure stehen, das der Waechter anders
 * zerlegt als Groovy, und ein "$" ohne "{" und ohne Namen danach uebersetzt
 * Groovy nicht. Ebenso wirft ein Zeichen ausserhalb von ASCII direkt nach dem
 * Namen oder nach einem "." dahinter: Groovy zaehlt Buchstaben und andere
 * Zeichen ausserhalb von ASCII zum Namen (nach "$a", einem Umlaut und ".add"
 * liest Groovy die Eigenschaft add), der Waechter nur ASCII.
 */
function gstringCode(text: string, von: number, bis: number): string[] {
  const code: string[] = [];
  for (let k = von; k < bis; k++) {
    if (text[k] === '\\') {
      k++;
    } else if (text[k] === '$') {
      GSTRING_CODE.lastIndex = k + 1;
      const m = GSTRING_CODE.exec(text);
      if (!m) throw new Error('"$" in einer Zeichenkette ohne erlaubte Form danach: ' + zeileBei(text, k));
      const ende = GSTRING_CODE.lastIndex;
      if (m[1] === undefined && text.charCodeAt(text[ende] === '.' ? ende + 1 : ende) > 0x7f) {
        throw new Error('Name nach "$" mit einem Zeichen ausserhalb von ASCII danach: ' + zeileBei(text, k));
      }
      code.push(m[1] ?? m[0]);
      k = ende - 1;
    }
  }
  return code;
}

/**
 * Entfernt Kommentare aus Groovy- oder Kotlin-Gradle-Text. Zeichenketten
 * bleiben stehen, auch mit "//" darin (Adressen); mit leeren = true bleiben
 * nur ihre Anfuehrungszeichen, bei doppelten gefolgt vom Code ihrer
 * "$"-Stellen (gstringCode), jeder in Klammern: So trifft diesen Code weder
 * die Ausnahme fuer den Block "dependencies {" noch die fuer sockets.add(s)
 * als eigene Anweisung. Ein Slashy-String in der Form von SLASHY direkt
 * nach "==~" (ueber Leerraum und Kommentare hinweg) bleibt ganz stehen: Dort
 * liest Groovy sicher einen Slashy-String. Es wirft, wo Groovy anders zerlegen
 * koennte als der Waechter:
 * - bei jedem anderen Schraegstrich ausserhalb von Kommentaren und
 *   Zeichenketten: Groovy koennte dort einen Slashy-String lesen, dessen
 *   Anfuehrungszeichen der Waechter als Beginn einer Zeichenkette naehme;
 * - bei "$/" ausserhalb von Kommentaren und Zeichenketten: Groovy beginnt
 *   dort einen Dollar-Slashy-String bis "/$", auch vor "//" und "/*", die
 *   der Waechter als Beginn eines Kommentars laese;
 * - bei "#" ausserhalb von Kommentaren und Zeichenketten: "#!" am Anfang des
 *   Texts ist fuer Groovy ein Kommentar bis zum Zeilenende, auch ueber
 *   Anfuehrungszeichen und "/*" darin; anderswo uebersetzt Groovy "#" nicht;
 * - bei jedem "\r": Groovy beendet einen Zeilenkommentar auch an einem
 *   einzelnen "\r" und setzt eine Zeichenkette nach "\" und "\r\n" fort;
 * - bei einem "\" in einer dreifachen Zeichenkette: Groovy liest "\'''" als
 *   Escape und schliesst dort nicht, Kotlin in """...""" schon;
 * - bei sechs oder mehr Anfuehrungszeichen in Folge am Ende einer dreifachen
 *   Zeichenkette: Groovy schliesst sie dann mit den ersten drei, und die
 *   naechsten drei oeffnen eine neue. Drei bis fuenf in Folge schliesst Groovy
 *   mit den letzten drei, und so liest sie auch der Waechter.
 * Ebenso wirft ein nicht geschlossener Blockkommentar oder eine nicht
 * geschlossene dreifache Zeichenkette: Der Rest der Datei bliebe sonst
 * ungeprueft.
 */
function ohneKommentare(text: string, leeren = false): string {
  const cr = text.indexOf('\r');
  if (cr >= 0) throw new Error('"\\r" (Groovy zerlegt dort anders als der Waechter): ' + zeileBei(text, cr));
  let aus = '';
  // Die letzten drei Zeichen ausserhalb von Leerraum und Kommentaren; nach
  // einer Zeichenkette oder einem Slashy-String deren letztes Zeichen.
  let letzte = '';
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
    } else if (text[i] === '/') {
      SLASHY.lastIndex = i;
      const s = letzte === '==~' ? SLASHY.exec(text) : null;
      if (!s) throw new Error('Schraegstrich ausserhalb von Kommentar und Zeichenkette: ' + zeileBei(text, i));
      aus += s[0];
      letzte = '/';
      i += s[0].length;
    } else if (zwei === '$/') {
      throw new Error('"$/" (Groovy beginnt dort einen Dollar-Slashy-String): ' + zeileBei(text, i));
    } else if (text[i] === '#') {
      throw new Error('"#" ausserhalb von Kommentar und Zeichenkette: ' + zeileBei(text, i));
    } else if (drei === "'''" || drei === '"""') {
      // Die erste Folge von drei oder mehr Anfuehrungszeichen beendet die
      // Zeichenkette. Bei drei bis fuenf in Folge schliesst Groovy mit den
      // letzten drei ('''a'''' ist "a'"), bei sechs und mehr mit den ersten
      // drei. Folgen ab sechs weist der Waechter ab.
      let ende = text.indexOf(drei, i + 3);
      if (ende < 0) throw new Error('Zeichenkette nicht geschlossen');
      let folge = 3;
      while (folge < 6 && text[ende + folge] === drei[0]) folge++;
      if (folge === 6) {
        throw new Error('Sechs oder mehr Anfuehrungszeichen am Ende einer dreifachen Zeichenkette: ' + zeileBei(text, ende));
      }
      ende += folge - 3;
      if (text.slice(i + 3, ende).includes('\\')) {
        throw new Error('"\\" in einer dreifachen Zeichenkette: ' + zeileBei(text, i));
      }
      const code = drei === '"""' ? gstringCode(text, i + 3, ende) : [];
      aus += leeren ? drei + drei + code.map((c) => ` (${c}) `).join('') : text.slice(i, ende + 3);
      letzte = drei[0];
      i = ende + 3;
    } else if (text[i] === "'" || text[i] === '"') {
      const q = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== q && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      const code = q === '"' ? gstringCode(text, i + 1, j) : [];
      aus += leeren ? q + q + code.map((c) => ` (${c}) `).join('') : text.slice(i, j + 1);
      letzte = q;
      i = j + 1;
    } else {
      aus += text[i];
      if (!/\s/.test(text[i])) letzte = (letzte + text[i]).slice(-3);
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
  // Jedes Konfigurationswort steht in der erlaubten Form. Geprueft am Rohtext:
  // Auch was ein falsch erkannter Kommentar verdeckt (Slashy-String mit "/*"),
  // faellt so auf, ebenso ein Konfigurationswort in einem Kommentar oder einer
  // Zeichenkette.
  for (const m of gradle.matchAll(KONFIGURATIONSWORT)) {
    ERLAUBTE_FORM.lastIndex = m.index;
    const f = ERLAUBTE_FORM.exec(gradle);
    if (!f || (f[2] !== undefined && !istFest(f[2]))) funde.push(zeileBei(gradle, m.index));
  }
  // Koordinate "gruppe:name[:version]" in Anfuehrungszeichen, auch ohne
  // Konfigurationswort (force, module(...)).
  for (const m of text.matchAll(/(['"])([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::([^'"\n]*))?\1/g)) {
    if (m[4] === undefined || !istFest(m[4])) funde.push(m[0]);
  }
  // Versionen, die immer wandern, auch in einer Variablen.
  for (const m of text.matchAll(/latest\.(?:release|integration|milestone)/gi)) {
    funde.push(m[0]);
  }
  // Ausserhalb von Zeichenketten: Abhaengigkeiten ueber die API statt ueber
  // ein Konfigurationswort. Ein Fund ist jedes Wort mit "ependenc"
  // (dependencies.add, project.dependencies, getDependencies(),
  // withDependencies, dependencyFactory, DependencySet) ausser dem Block
  // "dependencies {" und dem Aufruf useCoreDependencies() der Expo-Vorlage,
  // ebenso extendsFrom, das eine weitere Konfiguration einhaengt, und
  // version mit einem Wert (Plugin-Version, Map-Schreibweise), nicht aber die
  // Zuweisung "version = ...".
  for (const m of ohneText.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const wort = m[0];
    const ende = m.index + wort.length;
    if (/[Dd]ependenc/.test(wort)) {
      const block = wort === 'dependencies' && folgt(ohneText, ende, /[ \t]*\{/y);
      const expo = wort === 'useCoreDependencies' && folgt(ohneText, ende, /\(\)/y);
      if (!block && !expo) funde.push(zeileBei(ohneText, m.index));
    } else if (/[Ee]xtendsFrom/.test(wort)) {
      funde.push(zeileBei(ohneText, m.index));
    } else if (wort === 'version' && folgt(ohneText, ende, /[ \t]*[('"{:]|[ \t]+[A-Za-z_$]/y)) {
      funde.push(zeileBei(ohneText, m.index));
    }
  }
  // Ausserhalb von Zeichenketten: jedes Wort add, addAll, addProvider und so
  // fort, ohne Empfaenger (add(...) und add x im Block dependencies) und mit
  // einem (delegate.add, h.add mit einem Closure-Parameter). Erlaubt ist nur
  // genau sockets.add(s) als eigene Anweisung, mit der der Waechter des
  // Downloads seine Sockets sammelt (siehe alsAnweisung).
  for (const m of ohneText.matchAll(/(?<![\w$])add(?:[A-Z][\w$]*)?(?![\w$])/g)) {
    if (!alsAnweisung(ohneText, m.index - 'sockets.'.length, 'sockets.add(s)')) {
      funde.push(zeileBei(ohneText, m.index));
    }
  }
  // Eine Koordinate aus Teilen: eine Zeichenkette aus Zeichen einer
  // Koordinate, die mit ":" beginnt oder endet und mit "+" an eine andere
  // grenzt ('g' + ':a:+', 'g:' + 'a:+'). Der Rueckblick auf das "+" laeuft
  // nur dort, wo ein Anfuehrungszeichen steht (Vorausblick davor), nicht an
  // jeder Stelle einer Leerraum-Folge. Sonst wuchse die Zeit mit dem Quadrat
  // ihrer Laenge.
  for (const m of text.matchAll(
    /(?=['"])(?<=\+\s*)(['"])(?::[\w.:+[\](),-]*|[\w.:+[\](),-]*:)\1|(['"])(?::[\w.:+[\](),-]*|[\w.:+[\](),-]*:)\2(?=\s*\+)/g,
  )) {
    funde.push(m[0]);
  }
  // Ausserhalb von Zeichenketten: Versionen aus einem Katalog (libs.) und
  // Regeln, die Versionen nachtraeglich setzen.
  for (const m of ohneText.matchAll(
    /\blibs\.|\b(?:versionCatalogs|resolutionStrategy|eachDependency|useVersion|useTarget|dependencySubstitution)\b/g,
  )) {
    funde.push(m[0]);
  }
  // Ausserhalb von Zeichenketten: Versionsangaben in einem Block und wandernde
  // Module, auch mit einer Variablen (strictly(v)) und in Kotlin (isChanging).
  for (const m of ohneText.matchAll(/\b(?:strictly|require|prefer|reject|changing|isChanging)\b/g)) {
    funde.push(m[0]);
  }
  // Jedes apply in der erlaubten Form, am Rohtext wie die Konfigurationswoerter,
  // und expoModulesCorePlugin genau wie in der Expo-Vorlage.
  for (const m of gradle.matchAll(/\bapply\b[^\n]*/g)) {
    if (!ERLAUBTES_APPLY.test(m[0])) funde.push(m[0].trim());
  }
  if (/\bexpoModulesCorePlugin\b/.test(gradle)) {
    const zuweisungen = gradle.match(/\bexpoModulesCorePlugin\s*=/g) ?? [];
    if (zuweisungen.length !== 1 || !gradle.includes(EXPO_PLUGIN)) funde.push('expoModulesCorePlugin');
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

describe('wanderndeVersionen: diese Schreibweisen weist der Waechter ab, diese laesst er stehen', () => {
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
    // Mitten in einer Zeile.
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
    // Auch auskommentiert: Konfigurationswoerter liest der Waechter im Rohtext.
    ["// implementation 'g:a:latest.release'"],
    ["/* implementation 'g:a:+' */"],
    // Aus der Pruefung von #162: Abhaengigkeit ueber eine Variable, ueber
    // dependencies.add, Version als Variable in strictly, Kotlin-Name
    // isChanging, Slashy-String vor einem spaeter geschlossenen Kommentar,
    // fremdes Skript.
    ["def dep = 'com.google.mediapipe' + ':tasks-vision:1.+'\ndependencies { implementation dep }"],
    ["dependencies.add('implementation', 'g' + ':a:1.+')"],
    ['dependencies { implementation("g:a:1.2.3") { version { strictly(v) } } }'],
    ['dependencies { implementation("g:a:1.2.3") { isChanging = true } }'],
    ["def r = /a\\/*/\ndependencies { implementation 'g:a:+' }\n/* x */"],
    ["apply from: 'https://example.org/x.gradle'"],
    // Aus der Pruefung von #164: Abhaengigkeit ueber getDependencies(),
    // withDependencies und dependencyFactory, Koordinate aus Teilen.
    [
      "def dep = 'com.google.mediapipe' + ':tasks-vision:+'\n" +
        'configurations.implementation.getDependencies().add(dependencyFactory.create(dep))',
    ],
    [
      "def dep = 'com.google.mediapipe' + ':tasks-vision:+'\n" +
        'configurations.implementation.withDependencies { d -> d.add(dependencyFactory.create(dep)) }',
    ],
    ["def dep = 'g' + ':a:+'\nproject.getDependencies().add(configurations.implementation.name, dep)"],
    // Aus der Pruefung von #165: add auf dem Delegaten und auf einem
    // Closure-Parameter im Block dependencies, Koordinate aus join.
    ["dependencies { delegate.add(configurations.implementation.name, ['g', 'a', '+'].join(':')) }"],
    ["dependencies { h -> h.add(configurations.implementation.name, ['g', 'a', '+'].join(':')) }"],
    // Aus der Pruefung von #166: ein Empfaenger vor sockets, mit Leerraum oder
    // einem Zeilenumbruch nach dem Punkt, und ueber ".@".
    ['delegate. sockets.add(s)'],
    ['delegate.\nsockets.add(s)'],
    ['delegate.@sockets.add(s)'],
    // Aus der Pruefung von #167: Befehlskette nach "}" auf derselben Zeile.
    ['foo {} sockets.add(s)'],
    // Aus der Pruefung von #168: Ein Anfuehrungszeichen in einem Slashy-String
    // verdeckte dem Waechter den Rest der Zeile, auch in der Form "$/.../$".
    ["def a = /'/; foo {} sockets.add(s)"],
    ["def a = /'/; delegate.add(x)"],
    ["def a = /'/; configurations.x.extendsFrom(y)"],
    ["def a = $/'/$; delegate.add(x)"],
    // Teilen, das als Slashy-String gelesen den Rest der Zeile verdeckte: nur
    // nach "==~" liest der Waechter einen Slashy-String. Teilen ist ein Fund.
    ["def c = { a / + /'/ }; foo {} sockets.add(s); def m = ''"],
    ['def n = a / b / c'],
    // Nach "==~", aber mit "\/" (Groovy liest weiter als der Waechter), mit
    // "$", mit einem Anfuehrungszeichen oder ueber zwei Zeilen.
    ["x ==~ /a\\\\/ + 'z/; foo {} sockets.add(s); def q = ''"],
    ['x ==~ /a\\//'],
    ['x ==~ /a$b/'],
    ["x ==~ /'/"],
    ['x ==~ /a\nb/'],
    // Ein "/*" direkt nach dem Slashy-String ist fuer Groovy kein Kommentar.
    ['x ==~ /ab/* (foo {} sockets.add(s)) */ c/'],
    // Anders zerlegt als in Groovy (mit Groovy 3.0.24 nachgeprueft): Ein
    // einzelnes "\r" beendet einen Zeilenkommentar, "\" vor "\r\n" setzt eine
    // Zeichenkette in der naechsten Zeile fort ...
    ['// k\r delegate.add(x)'],
    ["def t = 'a\\\r\nb'; delegate.add(x); def q = ''"],
    // ... eine dreifache Zeichenkette endet bei vier oder fuenf
    // Anfuehrungszeichen in Folge mit den letzten drei, bei sechs und mehr mit
    // den ersten drei (Pruefung von #169, auch direkt nach den oeffnenden
    // drei), und "\'''" schliesst sie nicht.
    ["def t = '''a''''; delegate.add(x); def q = ''"],
    ['def t = """a""""; delegate.add(x); def q = ""'],
    ["'''println'''''' ; ''' ; delegate.add(x) ; def q = ''''''"],
    ['"""println"""""" ; """ ; delegate.add(x) ; def q = """"""'],
    ["delegate[''] = { it } ; ''''''''' ; ''' ; delegate.add(x) ; def q = ''''''"],
    ["def t = '''a\\''' ; ''' ; delegate.add(x) ; ''' ; \\''' ; '''"],
    ['def u = """a\\""" ; """ ; delegate.add(x) ; """ ; \\""" ; """'],
    // Code in "${...}" und "$name" einer Zeichenkette mit doppelten
    // Anfuehrungszeichen sehen die Regeln ausserhalb von Zeichenketten, ohne
    // die Ausnahmen fuer den Block dependencies und fuer sockets.add(s).
    ['def s = "${dependencies.add(c, d)}"'],
    ['def s = """${dependencies.add(c, d)}"""'],
    ['def s = "$delegate.add"'],
    ['"${dependencies}" { implementation \'g:a:1.2.3\' }'],
    ['def s = "${sockets.add(s)}"'],
    // Anfuehrungszeichen und Closures in "${...}" zerlegt der Waechter anders
    // als Groovy, ebenso ein "$" ohne erlaubte Form danach und einen Namen,
    // dem ein Zeichen ausserhalb von ASCII folgt (Groovy liest es als Teil
    // des Namens, auch nach einem Punkt).
    ['def s = "a ${ "b" + delegate.add(x) } c"'],
    ["def s = \"${ '}' + delegate.add(x) }\""],
    ['def s = "${ { delegate.add(x) }() }"'],
    ['def s = "a $ b"'],
    ['def s = "$a\xe4.add"'],
    ['def s = "$a.\xa2b.add"'],
    // Differenzpruefung gegen Groovy 3.0.24: "$/" beginnt einen
    // Dollar-Slashy-String, auch vor "//" und "/*", und "#!" am Anfang des
    // Texts einen Kommentar bis zum Zeilenende.
    ['def s = $//x/$; delegate.add(x)'],
    ['def s = $/*x/$; delegate.add(x); /* */'],
    ["#!'''\ndelegate.add(x)\ndef q = '''a''' + \"'''\""],
    ['#! /*\ndelegate.add(x)\n/* */'],
    // Je Regel ein Fall, den nur sie findet.
    ['dependencies { implementation dep }'],
    ['dependencies.add(c, d)'],
    ['project.getDependencies().add(configurations.implementation.name, dep)'],
    ['configurations.implementation.withDependencies { d -> d.add(dependencyFactory.create(dep)) }'],
    ['def handler = project.getDependencies()'],
    ['dependencies { delegate.addProvider(c, p) }'],
    ['h.sockets.add(s)'],
    ['sockets.add(t)'],
    ['configurations.implementation.extendsFrom(configurations.eigene)'],
    ["plugins { id 'g.plugin' version '1.+' }"],
    ["def dep = 'g' + ':a:+'"],
    ["def dep = 'g:' + 'a:+'"],
    ['dependencies { add(c, d) }'],
    ['dependencies { add c, d }'],
    ['configurations.all { dependencies.all { version { strictly(v) } } }'],
    ['configurations.all { dependencies.all { isChanging = true } }'],
    ["def v = 'latest.release'"],
    ['apply from: expoModulesCorePlugin'],
    ["def expoModulesCorePlugin = 'https://example.org/x.gradle'\napply from: expoModulesCorePlugin"],
    [EXPO_PLUGIN + "\nexpoModulesCorePlugin = 'https://example.org/x.gradle'\napply from: expoModulesCorePlugin"],
    ["/* offen\nconfigurations.all { resolutionStrategy.force 'g:a:1.2.3' }"],
    ["def s = '''\nconfigurations.all { resolutionStrategy.force 'g:a:1.2.3' }"],
    // Bewusst streng: platform() und ein Blockkommentar hinter der Abhaengigkeit.
    ["implementation platform('g:bom:1.0.0')"],
    ["implementation 'g:a:1.2.3' /* Grund */"],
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
    ["kapt { correctErrorTypes = true }"],
    ['configurations.implementation.canBeResolved = false'],
    ["dependencies { implementation 'g:a:1.2.3' }"],
    ["implementation 'g:a:1.2.3'; implementation 'g:b:1.0.0'"],
    ["apply plugin: 'com.android.library'"],
    [EXPO_PLUGIN + '\napply from: expoModulesCorePlugin'],
    ['applyKotlinExpoModulesCorePlugin()'],
    ["def x = flag ? name : 'y'"],
    ["tasks.register(name: 'x')"],
    ['sockets.add(s)'],
    ['private Socket merke(Socket s) {\n  sockets.add(s)\n  return s\n}'],
    ['foo {}; sockets.add(s)'],
    ['ok = inhalt ==~ /[0-9a-f]{64}  x\\.task\\n?/'],
    ['ok = inhalt ==~ /* Kommentar */ /a/ /* Kommentar */'],
    ["def t = '''a'''' + ' add '"],
    ["def t = '''a''''' + ' add '"],
    ["def t = '''''''' + ' add '"],
    ['def t = """a"""" + " add "'],
    ['def t = """a""""" + " add "'],
    ['def t = """""""" + " add "'],
    ['logger.lifecycle("Lade: ${url}, Frist ${fristMillis.intdiv(1000)} s, $handModel.name")'],
    ['logger.lifecycle("Gr\xf6\xdfe ${handModel.length()} Bytes, SHA-256 $soll.")'],
    ['def s = "\\${dependencies}"'],
    ['logger.lifecycle("nicht changing, kein strictly, kein add(x)")'],
    ['def url = "https://storage.googleapis.com/m/float16/latest/hand_landmarker.task"'],
    ["version = ''"],
    ["group = 'expo.modules.mediapipehanddetector'"],
    ["project(':expo-modules-core')"],
    ['compileSdkVersion safeExtGet("compileSdkVersion", 36)'],
    ['logger.lifecycle("Datei name: x, version: y")'],
    ['useCoreDependencies()'],
    ["project.dependencies { implementation 'g:a:1.2.3' }"],
    ["version = '1.0.0'"],
    ['logger.lifecycle("Version: " + project.version)'],
    ["def teil = new File(handModel.path + '.part')"],
    ['if (inhalt ==~ /[0-9a-f]{64}  hand_landmarker\\.task\\n?/) {}'],
    ["def address = 'x'"],
  ])('%s', (zeile) => {
    expect(wanderndeVersionen(zeile)).toEqual([]);
  });

  it('bleibt bei langen Eingaben schnell (Zeit nicht im Quadrat der Laenge)', () => {
    const leer = ' \t\n'.repeat(50_000);
    const start = Date.now();
    // Lange Leerraum-Folgen, auch vor einer Teil-Koordinate.
    expect(wanderndeVersionen(leer)).toEqual([]);
    expect(wanderndeVersionen("def dep = 'g' +" + leer + "':a:+'").length).toBeGreaterThan(0);
    // Viele Funde in einer Zeile ohne Umbruch.
    expect(wanderndeVersionen('add '.repeat(100_000)).length).toBeGreaterThan(0);
    // Viele erlaubte Slashy-Strings und viel Leerraum vor einem Schraegstrich.
    expect(wanderndeVersionen('x ==~ /a/\n'.repeat(50_000))).toEqual([]);
    expect(wanderndeVersionen('x ==~' + leer + '/a').length).toBeGreaterThan(0);
    // Viele "$"-Stellen in GStrings: Namen mit Punkt, Namen in """...""",
    // "$a$a..." ohne Trenner, ein langer Name mit Punkten und "${" ohne "}"
    // (mit und ohne Punkte im Namen).
    expect(wanderndeVersionen('def s = "' + '$a.b '.repeat(50_000) + '"')).toEqual([]);
    expect(wanderndeVersionen('def s = """' + '$a\n'.repeat(50_000) + '"""')).toEqual([]);
    expect(wanderndeVersionen('def s = "' + '$a'.repeat(100_000) + '"')).toEqual([]);
    expect(wanderndeVersionen('def s = "$' + 'a.'.repeat(100_000) + 'a"')).toEqual([]);
    expect(wanderndeVersionen('def s = "${' + 'a'.repeat(100_000) + '"').length).toBeGreaterThan(0);
    expect(wanderndeVersionen('def s = "${' + 'a.'.repeat(100_000) + '"').length).toBeGreaterThan(0);
    expect(Date.now() - start).toBeLessThan(2_000);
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
    expect(gradle).toMatch(/long fristMillis = 5L \* 60 \* 1000/);
  });

  it('zur Frist schliesst ein Waechter die Sockets und trennt die Verbindung, in jeder Phase', () => {
    // readTimeout allein begrenzt einen Server nicht, der knapp darunter
    // tropfenweise sendet; disconnect() allein wartet im Koerper der Antwort
    // auf das laufende Lesen. Hier steht, dass die Teile im Code sind. Wie sie
    // wirken (TLS-Handschlag, Kopfzeilen, Chunk-Kopf, Koerper), zeigt der
    // Pruefstand in der Beschreibung des PRs.
    expect(gradle).toContain('(javax.net.ssl.HttpsURLConnection) new java.net.URL(url).openConnection()');
    expect(gradle).toMatch(/verbindung\.setSSLSocketFactory\(new javax\.net\.ssl\.SSLSocketFactory\(\) \{/);
    expect(gradle.match(/merke\(basis\.createSocket\(/g)).toHaveLength(6);
    expect(gradle).toMatch(
      /waechter\.scheduleAtFixedRate\(\{\s*abgelaufen\.set\(true\)\s*for \(s in sockets\.toArray\(\)\) \{\s*try \{\s*\(\(Socket\) s\)\.close\(\)/,
    );
    expect(gradle).toMatch(/try \{\s*verbindung\.disconnect\(\)/);
    expect(gradle).toMatch(/\} as Runnable, fristMillis, 1000L, java\.util\.concurrent\.TimeUnit\.MILLISECONDS\)/);
    expect(gradle).toMatch(/finally \{\s*waechter\.shutdownNow\(\)/);
  });

  it('nach der Frist gilt jedes Lesen und jeder Fehler als Fristfehler', () => {
    expect(gradle).toMatch(
      /while \(\(n = input\.read\(puffer\)\) != -1\) \{\s*if \(abgelaufen\.get\(\)\) \{\s*throw new GradleException\(fristMeldung\)/,
    );
    expect(gradle).toMatch(
      /\}\s*if \(abgelaufen\.get\(\)\) \{\s*throw new GradleException\(fristMeldung\)\s*\}\s*\} catch \(Exception e\) \{\s*if \(abgelaufen\.get\(\)\) \{\s*throw new GradleException\(fristMeldung, e\)/,
    );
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
