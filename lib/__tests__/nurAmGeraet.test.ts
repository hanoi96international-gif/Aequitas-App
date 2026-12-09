// Jeder Eintrag, den die App in den sicheren Speicher schreibt, traegt
// WHEN_UNLOCKED_THIS_DEVICE_ONLY: direkt als Option oder ueber
// lib/geraetSpeicher.ts. Ohne die Option legt expo-secure-store den Eintrag auf
// iOS so an, dass er mit einer Sicherung auf ein anderes Geraet wandern kann.
// Der Test liest die Quellen der App mit dem TypeScript-Parser; ein Kommentar
// ist dort kein Code. Er meldet:
// - ein Schreiben (setItemAsync, setItem), dessen drittes Argument die Option
//   nicht in jedem Zweig traegt. Sie traegt ein Objekt, dessen letzter Eintrag
//   fuer keychainAccessible SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ist und
//   nach dem nichts mehr ausgebreitet wird (...); ein Bezeichner, den die Datei
//   nur als const mit einem solchen Wert deklariert; ein Ternaer, dessen beide
//   Zweige sie tragen. Alles andere gilt als ohne Option, etwa ein
//   Funktionsaufruf, let oder ein Parameter gleichen Namens;
// - jede Einbindung von expo-secure-store ausser
//   `import * as SecureStore from 'expo-secure-store'`;
// - SecureStore ohne Punkt dahinter (etwa `const S = SecureStore` oder
//   `SecureStore['setItemAsync']`) und eine Funktion zum Lesen, Schreiben oder
//   Loeschen, die nicht direkt aufgerufen wird (etwa `const f =
//   SecureStore.setItemAsync`);
// - einen direkten Zugriff auf einen Namen, den dieselbe Datei ueber den Helfer
//   liest, schreibt oder loescht: Auf iOS steht der Wert nach dem Umzug unter
//   einem anderen Namen, ein direkter Zugriff faende ihn nicht oder legte den
//   alten Namen wieder an. Verglichen wird der erste Bezeichner im ersten
//   Argument, bei einer Zeichenkette ihr Text.
// Grenzen: Er sieht nur die Ordner in ORDNER, vergleicht die Namen nur je
// Datei und nur als Bezeichner, nicht als Werte, und sieht keinen Modulnamen,
// den das Programm erst zur Laufzeit zusammensetzt.
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const wurzel = path.resolve(__dirname, '..', '..');
const ORDNER = ['app', 'components', 'constants', 'contexts', 'hooks', 'lib', 'modules', 'src', 'store'];
const OPTION = 'WHEN_UNLOCKED_THIS_DEVICE_ONLY';
const MODUL = 'expo-secure-store';
const HELFER = path.join('lib', 'geraetSpeicher.ts');
const SCHREIBEN = ['setItem', 'setItemAsync'];
const ZUGRIFF = ['getItem', 'getItemAsync', 'setItem', 'setItemAsync', 'deleteItemAsync'];
const UEBER_HELFER = ['geraetLesen', 'geraetSchreiben', 'geraetLoeschen'];
const ARTEN: Record<string, ts.ScriptKind> = {
  '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX, '.js': ts.ScriptKind.JS, '.jsx': ts.ScriptKind.JSX,
};

function quellen(): string[] {
  const dateien: string[] = [];
  const gehe = (ordner: string) => {
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, e.name);
      if (e.isDirectory()) {
        if (!['__tests__', 'node_modules', 'android', 'ios'].includes(e.name)) gehe(p);
      } else if (/\.(ts|tsx|js|jsx)$/.test(e.name) && !/\.test\./.test(e.name)) {
        dateien.push(p);
      }
    }
  };
  for (const o of ORDNER) if (fs.existsSync(path.join(wurzel, o))) gehe(path.join(wurzel, o));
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

/** Jede Stelle, an der die Datei den Bezeichner `name` deklariert. */
function deklarationen(datei: ts.SourceFile, name: string): ts.Node[] {
  const aus: ts.Node[] = [];
  const besuche = (k: ts.Node): void => {
    if (ts.isIdentifier(k) && k.text === name) {
      const p = k.parent as ts.Node & { name?: ts.Node };
      if (p.name === k && (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) ||
        ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) ||
        ts.isClassExpression(p) || ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) ||
        ts.isImportEqualsDeclaration(p) || ts.isEnumDeclaration(p))) aus.push(p);
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  return aus;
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
    return d.length > 0 && d.every((p) => ts.isVariableDeclaration(p) && (p.parent.flags & ts.NodeFlags.Const) !== 0 &&
      p.initializer !== undefined && traegt(p.initializer, datei, weiter));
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
    if ((ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) && k.text === MODUL) {
      const p = k.parent;
      const b = ts.isImportDeclaration(p) && p.moduleSpecifier === k ? p.importClause : undefined;
      const erlaubt = b !== undefined && !b.isTypeOnly && b.name === undefined && b.namedBindings !== undefined &&
        ts.isNamespaceImport(b.namedBindings) && b.namedBindings.name.text === 'SecureStore';
      if (!erlaubt) funde.push(`Einbindung: ${text(p)}`);
    }
    if (ts.isIdentifier(k) && k.text === 'SecureStore') {
      const p = k.parent;
      const ok = (ts.isPropertyAccessExpression(p) && (p.expression === k || p.name === k)) ||
        (ts.isPropertyAssignment(p) && p.name === k) || (ts.isQualifiedName(p) && p.left === k) ||
        ts.isNamespaceImport(p) || ts.isImportClause(p) || ts.isImportSpecifier(p);
      if (!ok) funde.push(`SecureStore ohne Punkt: ${text(p)}`);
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
    if (ts.isCallExpression(k) && ts.isIdentifier(k.expression) && UEBER_HELFER.includes(k.expression.text)) {
      const s = schluessel(k.arguments[0]);
      if (s !== undefined) ueberHelfer.add(s);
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

  it('meldet jede andere Einbindung von expo-secure-store', () => {
    expect(f("import { setItemAsync } from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import SecureStore from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import type * as SecureStore from 'expo-secure-store';")).toHaveLength(1);
    expect(f("const S = require('expo-secure-store');")).toHaveLength(1);
    expect(f("async function l() { return import('expo-secure-store'); }")).toHaveLength(1);
    expect(f("export * from 'expo-secure-store';")).toHaveLength(1);
    expect(f("import * as SecureStore from 'expo-secure-store';\n// require('expo-secure-store')")).toEqual([]);
  });

  it('meldet Umwege um den direkten Aufruf', () => {
    expect(f('const SS = SecureStore;\nSS.setItemAsync(K, w);')).toHaveLength(1);
    expect(f('const { setItemAsync } = SecureStore;\nsetItemAsync(K, w);')).toHaveLength(1);
    expect(f('const s = SecureStore.setItemAsync;\ns(K, w);')).toHaveLength(1);
    expect(f(`SecureStore.setItemAsync.call(null, K, w, ${MIT});`)).toHaveLength(1);
    expect(f("SecureStore['setItemAsync'](K, w);")).toHaveLength(1);
    expect(f('const bio = SecureStore.canUseBiometricAuthentication();')).toEqual([]);
  });

  it('meldet einen direkten Zugriff auf einen Namen, der ueber den Helfer geht', () => {
    expect(f('await geraetSchreiben(K, w);\nconst a = await SecureStore.getItemAsync(K);')).toHaveLength(1);
    expect(f('await geraetLesen(MERK + w);\nawait SecureStore.deleteItemAsync(MERK + w);')).toHaveLength(1);
    expect(f("await geraetLoeschen('k');\nawait SecureStore.getItemAsync('k');")).toHaveLength(1);
    expect(f('await geraetLesen(K);\nawait SecureStore.getItemAsync(L, OPT);')).toEqual([]);
    expect(f('await geraetLesen(name);\nawait SecureStore.deleteItemAsync(name);', true)).toEqual([]);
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
