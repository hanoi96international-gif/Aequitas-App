// Jeder Eintrag, den die App in den sicheren Speicher schreibt, traegt
// WHEN_UNLOCKED_THIS_DEVICE_ONLY: direkt als Option oder ueber
// lib/geraetSpeicher.ts. Ohne die Option legt expo-secure-store den Eintrag auf
// iOS so an, dass er mit einer Sicherung auf ein anderes Geraet wandern kann.
// Der Test liest die Quellen der App mit dem TypeScript-Parser; ein Kommentar
// ist dort kein Code. Er meldet:
// - ein Schreiben (setItemAsync, setItem), dessen drittes Argument die Option
//   nicht in jedem Zweig traegt. Sie traegt ein Objekt, dessen letzter Eintrag
//   fuer keychainAccessible SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ist und
//   nach dem weder etwas ausgebreitet wird (...) noch ein berechneter Name
//   steht ([n]: x); ein Ternaer, dessen beide Zweige sie tragen; ein
//   Bezeichner, wenn jede Deklaration dieses Namens in der Datei, gleich in
//   welchem Gueltigkeitsbereich, eine const ohne export mit einem solchen Wert
//   ist und der Name sonst nur als Argument eines direkten SecureStore-Aufrufs
//   vorkommt oder als Wert einer weiteren const ohne export, deren Name
//   ebenso nur so vorkommt (siehe nurGelesen). Dann kann nichts das Objekt
//   veraendern, etwa Object.assign oder eine Zuweisung an einen Eintrag. Alles
//   andere gilt als ohne Option, etwa ein Funktionsaufruf, let oder ein
//   Parameter gleichen Namens;
// - jede Zeichenkette (auch der feste Teil einer Vorlage `...${x}...`), die
//   expo-secure-store als ganzen Pfadteil nennt (auch
//   `expo-secure-store/build/...` oder `../node_modules/expo-secure-store`),
//   ausser in `import * as SecureStore from 'expo-secure-store'`, und den Namen
//   des nativen Moduls ExpoSecureStore als Zeichenkette oder Bezeichner;
// - SecureStore ohne Punkt dahinter (etwa `const S = SecureStore` oder
//   `SecureStore['setItemAsync']`), `SecureStore.<Name>` im Ziel einer
//   Zuweisung, von ++, -- oder delete (siehe beschrieben), und eine Funktion
//   zum Lesen, Schreiben oder Loeschen, die nicht direkt aufgerufen wird (etwa
//   `const f = SecureStore.setItemAsync`);
// - jede Einbindung des Helfers ausser `import { ... } from '.../geraetSpeicher'`
//   und jede seiner Funktionen geraetLesen, geraetSchreiben und geraetLoeschen,
//   die umbenannt (`geraetLesen as lesen`), nicht direkt aufgerufen (etwa
//   `const f = geraetLesen` oder `G.geraetLesen(...)`) oder ausserhalb des
//   Helfers als Funktion deklariert wird;
// - einen direkten Zugriff auf einen Namen, den dieselbe Datei ueber den Helfer
//   liest, schreibt oder loescht: Auf iOS steht der Wert nach dem Umzug unter
//   einem anderen Namen, ein direkter Zugriff faende ihn nicht oder legte den
//   alten Namen wieder an. Verglichen wird der erste Bezeichner im ersten
//   Argument, bei einer Zeichenkette ihr Text.
// Grenzen: Er liest nur die Ordner in ORDNER mit allen Unterordnern ausser
// __tests__ und node_modules und dort nur Dateien mit den Endungen in ARTEN,
// ohne Testdateien (*.test.*). Er vergleicht die Namen nur je Datei und nur
// als Bezeichner, nicht als Werte: Kopiert die Datei einen Namen in eine
// andere Konstante, faellt ein direkter Zugriff ueber diese nicht auf. Er
// sieht keinen Code und keinen Namen, den das Programm erst zur Laufzeit
// zusammensetzt, keinen nativen Code und keinen anderen Weg in den
// Schluesselbund als expo-secure-store.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';

const wurzel = path.resolve(__dirname, '..', '..');
const ORDNER = ['app', 'components', 'constants', 'contexts', 'hooks', 'lib', 'modules', 'src', 'store'];
const OPTION = 'WHEN_UNLOCKED_THIS_DEVICE_ONLY';
const MODUL = 'expo-secure-store';
// Das Paket als ganzer Pfadteil, auch in einem Pfad durch node_modules.
const MODUL_PFAD = /(^|\/)expo-secure-store(\/|$)/;
const NATIV = 'ExpoSecureStore';
const HELFER = path.join('lib', 'geraetSpeicher.ts');
const HELFER_PFAD = /(^|\/)geraetSpeicher(\.[cm]?[jt]sx?)?$/;
const SCHREIBEN = ['setItem', 'setItemAsync'];
const ZUGRIFF = ['getItem', 'getItemAsync', 'setItem', 'setItemAsync', 'deleteItemAsync'];
const UEBER_HELFER = ['geraetLesen', 'geraetSchreiben', 'geraetLoeschen'];
const ARTEN: Record<string, ts.ScriptKind> = {
  '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX, '.mts': ts.ScriptKind.TS, '.cts': ts.ScriptKind.TS,
  '.js': ts.ScriptKind.JS, '.jsx': ts.ScriptKind.JSX, '.mjs': ts.ScriptKind.JS, '.cjs': ts.ScriptKind.JS,
};

/** Die Quelldateien in den Ordnern ORDNER unter `basis`; ein symbolischer Link bricht ab. */
function quellen(basis = wurzel): string[] {
  const dateien: string[] = [];
  const gehe = (ordner: string) => {
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, e.name);
      if (e.name === '__tests__' || e.name === 'node_modules') continue;
      if (e.isSymbolicLink()) throw new Error(`symbolischer Link: ${p}`);
      if (e.isDirectory()) gehe(p);
      else if (Object.keys(ARTEN).includes(path.extname(e.name)) && !/\.test\./.test(e.name)) dateien.push(p);
    }
  };
  for (const o of ORDNER) if (fs.existsSync(path.join(basis, o))) gehe(path.join(basis, o));
  return dateien;
}

/** Klammern, `as`, `satisfies`, `!` und `<T>` aendern den Wert nicht. */
function kern(k: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(k) || ts.isAsExpression(k) || ts.isSatisfiesExpression(k) ||
    ts.isNonNullExpression(k) || ts.isTypeAssertionExpression(k)) k = k.expression;
  return k;
}

/** `SecureStore.<name>` */
function istSecureStore(k: ts.Node, name?: string): k is ts.PropertyAccessExpression {
  return ts.isPropertyAccessExpression(k) && ts.isIdentifier(k.expression) && k.expression.text === 'SecureStore' &&
    (name === undefined || k.name.text === name);
}

/** Deklariert der umgebende Knoten den Bezeichner (Variable, Parameter, Funktion, Klasse, Import, Enum)? */
function deklariert(k: ts.Identifier): boolean {
  const p = k.parent as ts.Node & { name?: ts.Node };
  return p.name === k && (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) ||
    ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) ||
    ts.isClassExpression(p) || ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) ||
    ts.isImportEqualsDeclaration(p) || ts.isEnumDeclaration(p));
}

/** Jede Stelle, an der die Datei den Bezeichner `name` deklariert. */
function deklarationen(datei: ts.SourceFile, name: string): ts.Node[] {
  const aus: ts.Node[] = [];
  const besuche = (k: ts.Node): void => {
    if (ts.isIdentifier(k) && k.text === name && deklariert(k)) aus.push(k.parent);
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  return aus;
}

/** Eine const mit Wert, die die Datei nicht exportiert. */
function festeKonstante(p: ts.Node): p is ts.VariableDeclaration & { initializer: ts.Expression } {
  return ts.isVariableDeclaration(p) && (p.parent.flags & ts.NodeFlags.Const) !== 0 && p.initializer !== undefined &&
    (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Export) === 0;
}

/**
 * Kommt der Name sonst nur so vor, dass nichts das Objekt veraendern kann?
 * Erlaubt ist er als Argument eines direkten Aufrufs `SecureStore.<Name>(...)`
 * und als Wert einer festen Konstante, deren Name ebenso nur so vorkommt, auch
 * als Zweig eines Ternaers und in den Huellen aus kern(). Nicht gezaehlt wird
 * er als deklarierter Name und als Name eines Eintrags `{ OPT: 1 }`, eines
 * Feldes `x.OPT` oder in `A.OPT` in einem Typ. Jede andere Stelle (etwa
 * `Object.assign(OPT, ...)`, `OPT.x = ...`, `f(OPT)`, `{ OPT }` oder
 * `export { OPT }`) macht das Ergebnis falsch.
 */
function nurGelesen(datei: ts.SourceFile, name: string, aufDemWeg: ReadonlySet<string> = new Set()): boolean {
  if (aufDemWeg.has(name)) return false;
  const weiter = new Set(aufDemWeg).add(name);
  let ok = true;
  const besuche = (k: ts.Node): void => {
    if (!ok) return;
    const p0 = k.parent;
    if (ts.isIdentifier(k) && k.text === name && !deklariert(k) &&
      !((ts.isPropertyAccessExpression(p0) || ts.isPropertyAssignment(p0)) && p0.name === k) &&
      !(ts.isQualifiedName(p0) && p0.right === k)) {
      let n: ts.Node = k;
      while (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isSatisfiesExpression(n.parent) ||
        ts.isNonNullExpression(n.parent) || ts.isTypeAssertionExpression(n.parent) ||
        (ts.isConditionalExpression(n.parent) && n.parent.condition !== n)) n = n.parent;
      const p = n.parent;
      ok = (ts.isCallExpression(p) && istSecureStore(p.expression) && p.arguments.some((a) => a === n)) ||
        (festeKonstante(p) && p.initializer === n && ts.isIdentifier(p.name) && nurGelesen(datei, p.name.text, weiter));
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  return ok;
}

/**
 * Steht der Ausdruck irgendwo im Ziel einer Zuweisung (auch in einer
 * Zerlegung wie `[a, b] = ...`), von ++, -- oder delete, oder links in
 * `for (... in/of ...)`? Gesucht wird bis zur umgebenden Funktion. Auch ein
 * blosses Lesen dort zaehlt, etwa `a[SecureStore.X] = 1`.
 */
function beschrieben(k: ts.Node): boolean {
  for (let n = k; !ts.isSourceFile(n) && !ts.isFunctionLike(n); n = n.parent) {
    const p = n.parent;
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
    if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
      (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)) return true;
    if (ts.isDeleteExpression(p) || ((ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === n)) return true;
  }
  return false;
}

/** Traegt der Ausdruck die Option in jedem Zweig? */
function traegt(k: ts.Expression, datei: ts.SourceFile, aufDemWeg: ReadonlySet<string> = new Set()): boolean {
  k = kern(k);
  if (ts.isConditionalExpression(k)) return traegt(k.whenTrue, datei, aufDemWeg) && traegt(k.whenFalse, datei, aufDemWeg);
  if (ts.isObjectLiteralExpression(k)) {
    let ok = false;
    for (const e of k.properties) {
      if (ts.isSpreadAssignment(e) || ts.isComputedPropertyName(e.name)) ok = false;
      else if ((e.name as ts.Identifier | ts.StringLiteral).text === 'keychainAccessible') {
        ok = ts.isPropertyAssignment(e) && istSecureStore(kern(e.initializer), OPTION);
      }
    }
    return ok;
  }
  if (ts.isIdentifier(k) && !aufDemWeg.has(k.text)) {
    const weiter = new Set(aufDemWeg).add(k.text);
    const d = deklarationen(datei, k.text);
    return d.length > 0 && d.every((p) => festeKonstante(p) && traegt(p.initializer, datei, weiter)) &&
      nurGelesen(datei, k.text);
  }
  return false;
}

/** Der erste Bezeichner im Ausdruck, bei einer Zeichenkette ihr Text. */
function schluessel(k: ts.Expression | undefined): string | undefined {
  if (k === undefined) return undefined;
  k = kern(k);
  if (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) return `'${k.text}'`;
  let erster: string | undefined;
  const suche = (n: ts.Node): void => {
    if (erster !== undefined) return;
    if (ts.isIdentifier(n)) erster = n.text;
    else ts.forEachChild(n, suche);
  };
  suche(k);
  return erster;
}

/**
 * Verstoesse eines Quelltexts und die Zahl seiner Schreibaufrufe. Fuer den
 * Helfer selbst (istHelfer) entfaellt der Vergleich mit den Namen, die ueber
 * den Helfer gehen.
 */
function pruefe(quelle: string, name = 'probe.ts', istHelfer = false): { funde: string[]; schreiben: number } {
  const datei = ts.createSourceFile(name, quelle, ts.ScriptTarget.Latest, true, ARTEN[path.extname(name)] ?? ts.ScriptKind.TS);
  const funde: string[] = [];
  const text = (k: ts.Node) => k.getText(datei).replace(/\s+/g, ' ');
  const ueberHelfer = new Set<string>();
  const direkt: { name: string; text: string }[] = [];
  let schreiben = 0;
  const besuche = (k: ts.Node): void => {
    const zeichen = ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k) || ts.isTemplateHead(k) ||
      ts.isTemplateMiddle(k) || ts.isTemplateTail(k);
    if (zeichen) {
      const p = k.parent;
      const b = ts.isImportDeclaration(p) && p.moduleSpecifier === k ? p.importClause : undefined;
      if (MODUL_PFAD.test(k.text)) {
        const erlaubt = k.text === MODUL && b !== undefined && !b.isTypeOnly && b.name === undefined &&
          b.namedBindings !== undefined && ts.isNamespaceImport(b.namedBindings) && b.namedBindings.name.text === 'SecureStore';
        if (!erlaubt) funde.push(`Einbindung: ${text(p)}`);
      }
      if (HELFER_PFAD.test(k.text)) {
        const erlaubt = b !== undefined && b.name === undefined && b.namedBindings !== undefined &&
          ts.isNamedImports(b.namedBindings);
        if (!erlaubt) funde.push(`Einbindung des Helfers: ${text(p)}`);
      }
    }
    if ((zeichen || ts.isIdentifier(k)) && k.text === NATIV) {
      funde.push(`natives Modul: ${text(k.parent)}`);
    }
    if (ts.isIdentifier(k) && k.text === 'SecureStore') {
      const p = k.parent;
      const ok = (ts.isPropertyAccessExpression(p) && (p.expression === k || p.name === k)) ||
        (ts.isPropertyAssignment(p) && p.name === k) || (ts.isQualifiedName(p) && p.left === k) ||
        ts.isNamespaceImport(p) || ts.isImportClause(p) || ts.isImportSpecifier(p);
      if (!ok) funde.push(`SecureStore ohne Punkt: ${text(p)}`);
      else if (ts.isPropertyAccessExpression(p) && p.expression === k && beschrieben(p)) {
        funde.push(`SecureStore veraendert: ${text(p.parent)}`);
      }
    }
    if (istSecureStore(k) && ZUGRIFF.includes(k.name.text)) {
      const p = k.parent;
      if (!ts.isCallExpression(p) || p.expression !== k) {
        funde.push(`nicht direkt aufgerufen: ${text(p)}`);
      } else {
        if (SCHREIBEN.includes(k.name.text)) {
          schreiben++;
          const opt = p.arguments[2];
          if (p.arguments.some(ts.isSpreadElement) || opt === undefined || !traegt(opt, datei)) funde.push(`ohne Option: ${text(p)}`);
        }
        const s = schluessel(p.arguments[0]);
        if (s !== undefined) direkt.push({ name: s, text: text(p) });
      }
    }
    if (ts.isIdentifier(k) && UEBER_HELFER.includes(k.text)) {
      const p = k.parent;
      const ok = (ts.isCallExpression(p) && p.expression === k) ||
        (ts.isImportSpecifier(p) && p.name === k && p.propertyName === undefined) ||
        (istHelfer && ts.isFunctionDeclaration(p) && p.name === k);
      if (!ok) {
        funde.push(`Helfer umbenannt oder nicht direkt aufgerufen: ${text(p)}`);
      } else if (ts.isCallExpression(p)) {
        const s = schluessel(p.arguments[0]);
        if (s !== undefined) ueberHelfer.add(s);
      }
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (!istHelfer) for (const d of direkt) if (ueberHelfer.has(d.name)) funde.push(`direkt neben dem Helfer: ${d.text}`);
  return { funde, schreiben };
}

const f = (quelle: string, istHelfer = false) => pruefe(quelle, 'probe.ts', istHelfer).funde;
const MIT = `{ keychainAccessible: SecureStore.${OPTION} }`;

describe('die Pruefung selbst', () => {
  it('meldet ein Schreiben, das die Option nicht in jedem Zweig traegt', () => {
    expect(f('await SecureStore.setItemAsync(K, wert);')).toHaveLength(1);
    expect(f('SecureStore.setItem(K, JSON.stringify(x), { requireAuthentication: true });')).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync(K, w /* ${OPTION} */);`)).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync(K, w, g ? ${MIT} : undefined);`)).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync(K, w, { keychainAccessible: SecureStore.${OPTION}, ...rest });`)).toHaveLength(1);
    expect(f('SecureStore.setItemAsync(K, w, { keychainAccessible: SecureStore.WHEN_UNLOCKED });')).toHaveLength(1);
    expect(f('SecureStore.setItemAsync(K, w, { keychainAccessible });')).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync(K, w, { ...${MIT}, [n]: x });`)).toHaveLength(1);
    expect(f(`let OPT = ${MIT};\nSecureStore.setItemAsync(K, w, OPT);`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\nfunction s(OPT) { return SecureStore.setItemAsync(K, w, OPT); }`)).toHaveLength(1);
    expect(f('const A = B;\nconst B = A;\nSecureStore.setItemAsync(K, w, A);')).toHaveLength(1);
    expect(f('SecureStore.setItemAsync(K, w, optionen());')).toHaveLength(1);
    expect(f('SecureStore.setItemAsync(...args);')).toHaveLength(1);
  });

  it('laesst ein Schreiben mit der Option in jedem Zweig durch', () => {
    expect(f(`await SecureStore.setItemAsync(K, w, ${MIT});`)).toEqual([]);
    expect(f(`const OPT: SecureStore.SecureStoreOptions = ${MIT};\nSecureStore.setItemAsync(k, w, OPT);`)).toEqual([]);
    expect(f(`const A = ${MIT};\nconst B = A;\nSecureStore.setItem(k, w, (B as SecureStore.SecureStoreOptions));`)).toEqual([]);
    expect(f(`SecureStore.setItemAsync(K, w, g ? { requireAuthentication: b, keychainAccessible: SecureStore.${OPTION} } : ${MIT});`)).toEqual([]);
    expect(f(`SecureStore.setItemAsync(K, w, { ...opts, keychainAccessible: SecureStore.${OPTION} });`)).toEqual([]);
  });

  it('meldet eine Option, die die Datei veraendern oder weitergeben kann', () => {
    const SCHREIBT = 'SecureStore.setItemAsync(K, w, OPT);';
    expect(f(`const OPT = ${MIT};\nObject.assign(OPT, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK });\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\nOPT.keychainAccessible = SecureStore.ALWAYS;\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\ndelete OPT['keychainAccessible'];\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\naendern(OPT);\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\nconst o = { OPT };\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`export const OPT = ${MIT};\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\nexport { OPT };\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const OPT = ${MIT};\nexport default OPT;\n${SCHREIBT}`)).toHaveLength(1);
    expect(f(`const A = ${MIT};\nconst B = A;\nB.keychainAccessible = SecureStore.ALWAYS;\nSecureStore.setItemAsync(K, w, A);`)).toHaveLength(1);
    expect(f(`const A = ${MIT};\nexport const B = A;\nSecureStore.setItemAsync(K, w, A);`)).toHaveLength(1);
    // Name eines Eintrags oder Feldes zaehlt nicht; Lesen, Loeschen, Ternaer und Huellen sind erlaubt.
    expect(f(`const OPT = ${MIT};\nconst o = { OPT: 1 };\no.OPT = 2;\nSecureStore.getItemAsync(K, OPT);\n` +
      `SecureStore.deleteItemAsync(K, (OPT as SecureStore.SecureStoreOptions));\nSecureStore.setItemAsync(K, w, g ? OPT! : ${MIT});`)).toEqual([]);
  });

  it('meldet jede andere Einbindung von expo-secure-store', () => {
    expect(f("import { setItemAsync } from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import SecureStore from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import type * as SecureStore from 'expo-secure-store';")).toHaveLength(1);
    expect(f("const S = require('expo-secure-store');")).toHaveLength(1);
    expect(f("async function l() { return import('expo-secure-store'); }")).toHaveLength(1);
    expect(f("export * from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import * as SecureStore from 'expo-secure-store/build/SecureStore';")).toHaveLength(1);
    expect(f("import * as S2 from 'expo-secure-store/build/SecureStore';\nS2.setItemAsync('k', 'x');")).toHaveLength(1);
    expect(f("const S = require('../node_modules/expo-secure-store');")).toHaveLength(1);
    expect(f('const S = require(`expo-secure-store/${datei}`);')).toHaveLength(1);
    expect(f("import * as SecureStore from 'expo-secure-store';\n// require('expo-secure-store')")).toEqual([]);
    expect(f("import * as Z from 'expo-secure-store-zusatz';")).toEqual([]);
  });

  it('meldet das native Modul ExpoSecureStore', () => {
    expect(f("requireNativeModule('ExpoSecureStore').setValueWithKeyAsync('x', 'k', {});")).toHaveLength(1);
    expect(f('NativeModules.ExpoSecureStore.setValueWithKeyAsync(w, K, {});')).toHaveLength(1);
    expect(f('requireNativeModule(`ExpoSecureStore${""}`);')).toHaveLength(1);
  });

  it('meldet ein Schreiben in SecureStore selbst', () => {
    expect(f(`SecureStore.${OPTION} = SecureStore.ALWAYS;`)).toHaveLength(1);
    expect(f(`[SecureStore.${OPTION}] = [SecureStore.ALWAYS];`)).toHaveLength(1);
    expect(f(`({ x: SecureStore.${OPTION} } = neu);`)).toHaveLength(1);
    expect(f(`delete SecureStore.${OPTION};`)).toHaveLength(1);
    expect(f('SecureStore.zaehler++;')).toHaveLength(1);
    expect(f(`const a = SecureStore.${OPTION};\nconst o = { [SecureStore.ALWAYS]: 1 };\nx = () => SecureStore.ALWAYS;`)).toEqual([]);
  });

  it('meldet Umwege um den direkten Aufruf', () => {
    expect(f('const SS = SecureStore;\nSS.setItemAsync(K, w);')).toHaveLength(1);
    expect(f('const { setItemAsync } = SecureStore;\nsetItemAsync(K, w);')).toHaveLength(1);
    expect(f('const s = SecureStore.setItemAsync;\ns(K, w);')).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync.call(null, K, w, ${MIT});`)).toHaveLength(1);
    expect(f("SecureStore['setItemAsync'](K, w);")).toHaveLength(1);
    expect(f('const bio = SecureStore.canUseBiometricAuthentication();')).toEqual([]);
  });

  it('meldet den Helfer umbenannt, als Ganzes eingebunden oder nicht direkt aufgerufen', () => {
    expect(f("import { geraetLesen as lesen } from './geraetSpeicher';")).toHaveLength(1);
    expect(f("import { geraetLesen as lesen } from './geraetSpeicher';\nawait lesen(K);\nawait SecureStore.getItemAsync(K);")).toHaveLength(1);
    expect(f("import * as G from '@/lib/geraetSpeicher';\nawait G.geraetLesen(K);")).toHaveLength(2);
    expect(f("const G = require('../lib/geraetSpeicher');")).toHaveLength(1);
    expect(f("export { geraetSchreiben } from './geraetSpeicher';")).toHaveLength(2);
    expect(f('const f = geraetLesen;')).toHaveLength(1);
    expect(f('function geraetLoeschen(n) {}')).toHaveLength(1);
    expect(f("import { geraetLesen, NEU_ENDUNG as E } from '@/lib/geraetSpeicher';\nawait geraetLesen(K + E);")).toEqual([]);
    expect(f('export function geraetLesen(n) {}\nawait geraetLesen(K);', true)).toEqual([]);
  });

  it('meldet einen direkten Zugriff auf einen Namen, der ueber den Helfer geht', () => {
    expect(f('await geraetSchreiben(K, w);\nconst a = await SecureStore.getItemAsync(K);')).toHaveLength(1);
    expect(f('await geraetLesen(MERK + w);\nawait SecureStore.deleteItemAsync(MERK + w);')).toHaveLength(1);
    expect(f("await geraetLoeschen('k');\nawait SecureStore.getItemAsync('k');")).toHaveLength(1);
    expect(f('await geraetLesen(K);\nawait SecureStore.getItemAsync(L, OPT);')).toEqual([]);
    expect(f('await geraetLesen(name);\nawait SecureStore.deleteItemAsync(name);', true)).toEqual([]);
  });

  it('liest jede Quelldatei in ORDNER, auch in Ordnern ios und android und mit .mjs oder .cjs', () => {
    const basis = fs.mkdtempSync(path.join(os.tmpdir(), 'nurAmGeraet-'));
    try {
      for (const n of ['lib/a.ts', 'lib/ios/b.tsx', 'modules/m/android/c.js', 'lib/d.mjs', 'lib/e.cjs', 'lib/f.mts',
        'lib/g.cts', 'lib/h.jsx', 'lib/__tests__/x.ts', 'lib/y.test.ts', 'lib/node_modules/z.js', 'lib/z.json', 'anders/w.ts']) {
        fs.mkdirSync(path.dirname(path.join(basis, n)), { recursive: true });
        fs.writeFileSync(path.join(basis, n), '');
      }
      expect(quellen(basis).map((d) => path.relative(basis, d)).sort()).toEqual([
        'lib/a.ts', 'lib/d.mjs', 'lib/e.cjs', 'lib/f.mts', 'lib/g.cts', 'lib/h.jsx', 'lib/ios/b.tsx', 'modules/m/android/c.js',
      ]);
      fs.symlinkSync(path.join(basis, 'lib'), path.join(basis, 'lib', 'verweis'));
      expect(() => quellen(basis)).toThrow('symbolischer Link');
    } finally {
      fs.rmSync(basis, { recursive: true, force: true });
    }
  });
});

it('kein Schreiben der App ohne WHEN_UNLOCKED_THIS_DEVICE_ONLY, kein Umweg, kein direkter Zugriff neben dem Helfer', () => {
  const funde: string[] = [];
  const mitSchreiben: string[] = [];
  for (const datei of quellen()) {
    const name = path.relative(wurzel, datei);
    const p = pruefe(fs.readFileSync(datei, 'utf8'), name, name === HELFER);
    for (const fund of p.funde) funde.push(`${name}: ${fund}`);
    if (p.schreiben > 0) mitSchreiben.push(name);
  }
  expect(funde).toEqual([]);
  // Der Parser findet die bekannten Stellen (sonst prueft er nichts).
  expect(mitSchreiben).toEqual(expect.arrayContaining([
    'lib/geraetSpeicher.ts', 'lib/identity.ts', 'lib/quantenSInhaberin.ts', 'lib/quantenSPraepGeraet.ts',
    'lib/tresor.ts', 'lib/unternehmen.ts', 'lib/wallet.ts',
  ]));
});
