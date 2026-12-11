const mockLesen = jest.fn();
const mockSchreiben = jest.fn();
jest.mock('../geraetSpeicher', () => ({
  geraetLesen: (...a: unknown[]) => mockLesen(...a),
  geraetSchreiben: (...a: unknown[]) => mockSchreiben(...a),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: async (n: number) => new Uint8Array(n).fill(0xab) }));

import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
import { ethers } from 'ethers';
import { anfrageFuer, buergen, leseQr, nachricht, qrInhalt, stand } from '../altersbuergschaft';
import { _setCoordinatorCandidatesForTest } from '../biometricIdentity';

const W = '0x' + '11'.repeat(20);
const A = 'a'.repeat(32);

describe('Altersbuergschaft', () => {
  it('Nachricht wie Coordinator und Vergleichsdienst', () => {
    expect(nachricht(A, 1800000000)).toBe(
      'Aequitas: Altersbuergschaft\nIch kenne diese Person persoenlich. Sie ist mindestens 18 Jahre alt und in ihrem Land volljaehrig.\n' +
        `Anfrage: ${A}\nZeit: 1800000000`,
    );
  });

  it('QR hin und zurueck, alles andere nicht', () => {
    expect(leseQr(qrInhalt(W.toUpperCase().replace('0X', '0x'), A))).toEqual({ wallet: W, anfrage: A });
    for (const roh of ['', 'ethereum:' + W, 'aequitas-alter:' + W, 'aequitas-alter:0x123:' + A, `aequitas-alter:${W}:${A}x`]) {
      expect(leseQr(roh)).toBeNull();
    }
  });

  it('buergt bei allen Coordinatoren und meldet die hoechste Zahl', async () => {
    _setCoordinatorCandidatesForTest(['https://c1', 'https://c2']);
    const gesehen: string[] = [];
    (global as any).fetch = jest.fn(async (url: string, init: any) => {
      gesehen.push(url);
      const body = JSON.parse(init.body);
      const wallet = ethers.verifyMessage(nachricht(body.anfrage, body.zeit), body.sig).toLowerCase();
      expect(wallet).toBe(body.buerge);
      return { ok: true, json: async () => ({ ok: true, buergen: url.includes('c2') ? 2 : 1 }) };
    });
    const k = ethers.Wallet.createRandom();
    const r = await buergen(k, k.address, W, A, 1800000000);
    expect(r).toEqual({ ok: true, buergen: 2 });
    expect(gesehen).toEqual(['https://c1/alter/buergschaft', 'https://c2/alter/buergschaft']);
    _setCoordinatorCandidatesForTest(null);
  });

  it('Ablehnung kommt mit Grund zurueck', async () => {
    _setCoordinatorCandidatesForTest(['https://c1']);
    (global as any).fetch = jest.fn(async () => ({ ok: false, json: async () => ({ detail: 'zu_oft' }) }));
    const k = ethers.Wallet.createRandom();
    expect(await buergen(k, k.address, W, A)).toEqual({ ok: false, buergen: 0, grund: 'zu_oft' });
    _setCoordinatorCandidatesForTest(null);
  });

  it('Stand: hoechster Wert, Netzfehler zaehlen nicht', async () => {
    _setCoordinatorCandidatesForTest(['https://c1', 'https://c2']);
    (global as any).fetch = jest.fn(async (url: string) => {
      if (url.startsWith('https://c1')) throw new Error('weg');
      return { ok: true, json: async () => ({ buergen: 1 }) };
    });
    expect(await stand(A)).toBe(1);
    _setCoordinatorCandidatesForTest(null);
  });
});

// Die Anfrage gilt, bis die Person eingeschrieben ist. Eine Anfrage, die nicht
// gespeichert ist, gaebe es beim naechsten Oeffnen nicht mehr, und die
// Bestaetigungen der Buergen liefen ins Leere.
describe('anfrageFuer', () => {
  const KEY = 'aequitas_altersbuergschaft_' + '11'.repeat(20);
  beforeEach(() => {
    mockLesen.mockReset();
    mockSchreiben.mockReset();
  });

  it('behaelt eine gespeicherte Anfrage', async () => {
    mockLesen.mockResolvedValueOnce(A);
    expect(await anfrageFuer(W)).toBe(A);
    expect(mockLesen).toHaveBeenCalledWith(KEY);
    expect(mockSchreiben).not.toHaveBeenCalled();
  });

  it('legt eine neue an und gibt sie erst nach dem Speichern zurueck', async () => {
    mockLesen.mockResolvedValueOnce(null);
    mockSchreiben.mockResolvedValueOnce(undefined);
    expect(await anfrageFuer(W)).toBe('ab'.repeat(16));
    expect(mockSchreiben).toHaveBeenCalledWith(KEY, 'ab'.repeat(16));
  });

  it('wirft, wenn das Speichern scheitert, statt eine ungespeicherte Anfrage zu liefern', async () => {
    mockLesen.mockResolvedValueOnce('kaputt');
    mockSchreiben.mockRejectedValueOnce(new Error(`Schluesselbund: ${KEY} nicht geloescht`));
    await expect(anfrageFuer(W)).rejects.toThrow('nicht geloescht');
  });
});

// app/biometric-capture.tsx laesst sich unter Jest nicht laden (Kamera,
// Sensoren). Die Pruefung liest die Quelle mit dem TypeScript-Parser; ein
// Kommentar ist dort kein Code. Sie verlangt fuer jeden Aufruf von
// anfrageFuer eine von zwei Formen und von jeder genau einen:
// - Karte: anfrageFuer(...).then(g).catch(f) allein als Anweisung, then mit
//   nur einem Argument, und f ruft setFehler(true). Die Karte zeigt bei
//   `fehler` t('common.failedTryAgain') und einen Knopf, dessen onPress
//   setVersuch ruft. Der Effekt mit dem Aufruf haengt von `versuch` ab, ruft
//   vor dem Aufruf setAnfrage(null) und setN(0), ruft starteTakt
//   (lib/abfrageTakt.ts) und setInterval weder als Name noch als Methode
//   (x.setInterval), und seine Aufraeumfunktion ruft eine Methode beenden.
// - Einwilligung: `await anfrageFuer(...)` im try-Block eines try, dessen
//   catch setConsentError(t('common.failedTryAgain')) ruft und mit return
//   endet. Kein try zwischen dem Aufruf und der umgebenden Funktion hat ein
//   finally: Es liefe nach dem return weiter.
// Zum Stand der Buergen: Die Datei ruft starteTakt genau einmal und stand
// aus diesem Modul (unter seinem Namen im import) nur als Rueckgabe einer
// Pfeilfunktion, die das erste Argument von starteTakt ist, auch mit .then,
// .catch oder .finally dahinter; auf diesen Abruf wartet der Takt. Jedes
// andere Vorkommen dieses Namens ist ein Fund. AltersbuergschaftKarte bindet
// die Datei genau einmal ein, mit key gleich dem Ausdruck von wallet und
// ohne {...x}.
// Dazu darf die Datei anfrageFuer nur unter diesem Namen einbinden und nur
// direkt aufrufen. Ein Fund ist: ein anderer Name fuer anfrageFuer oder
// anfrageFuer fuer einen anderen Namen in einem import, eine Einbindung als
// Namensraum oder Standard, require, import() und import = require eines
// Moduls, dessen Name auf altersbuergschaft endet, und jedes andere
// Vorkommen des Namens anfrageFuer (etwa const f = anfrageFuer,
// A.anfrageFuer(...) oder eine eigene Funktion dieses Namens).
// Ebenso starteTakt: Die Datei bindet es genau einmal unter diesem Namen aus
// einem Modul ein, dessen Name auf abfrageTakt endet, und ruft es nur direkt
// auf. Ein Fund ist: ein anderer Name fuer starteTakt oder starteTakt fuer
// einen anderen Namen in einem import aus diesem Modul, eine Einbindung als
// Namensraum oder Standard, require, import() und import = require dieses
// Moduls, und jedes andere Vorkommen des Namens starteTakt (etwa eine eigene
// Funktion oder ein const dieses Namens).
// Die Pause, das zweite Argument von starteTakt, ist ein Zahlliteral von 5000
// bis 120000 (ms, MAX_PAUSE_MS in lib/abfrageTakt.ts). Alles andere ist ein
// Fund: ein fehlendes Argument, ein Name, ein Ausdruck, eine kleinere oder
// eine groessere Zahl. Mit 0 folgte jeder Abruf sofort auf den vorigen, auch
// nach Fehlern, denn pauseNach verlaengert eine Pause von 0 nicht.
// Sie faengt den naheliegenden Rueckfall, nicht jede Umgehung: Was g, f, der
// catch-Zweig, der Knopf und der Takt sonst tun und ob die Meldung zu sehen
// ist, prueft sie nicht, ebenso wenig ein anderes Modul, das anfrageFuer,
// stand oder starteTakt unter anderem Namen weitergibt oder dessen Name nur
// so endet wie altersbuergschaft oder abfrageTakt, und Modulnamen, die erst
// zur Laufzeit entstehen.
const MODUL = /(^|\/)altersbuergschaft(\.[jt]sx?)?$/;
const TAKT_MODUL = /(^|\/)abfrageTakt(\.[jt]sx?)?$/;
const EIN_MODUL = (name: string) => MODUL.test(name) || TAKT_MODUL.test(name);

function anfrageVerstoesse(quelle: string): string[] {
  const datei = ts.createSourceFile('biometric-capture.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const funde: string[] = [];
  const aufruf = (k: ts.Node, name: string): k is ts.CallExpression =>
    ts.isCallExpression(k) && ts.isIdentifier(k.expression) && k.expression.text === name;
  // Die Namen, unter denen die Datei stand aus diesem Modul einbindet.
  const standNamen = new Set<string>();
  for (const s of datei.statements) {
    const b = ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && MODUL.test(s.moduleSpecifier.text)
      ? s.importClause?.namedBindings : undefined;
    for (const e of b && ts.isNamedImports(b) ? b.elements : []) {
      if ((e.propertyName ?? e.name).text === 'stand') standNamen.add(e.name.text);
    }
  }
  // Gibt eine Pfeilfunktion, die das erste Argument von starteTakt ist, den
  // Aufruf k zurueck, auch mit .then, .catch oder .finally dahinter?
  const imTakt = (k: ts.CallExpression): boolean => {
    let n: ts.Expression = k;
    for (let p = n.parent; ts.isPropertyAccessExpression(p) && p.expression === n &&
      ['then', 'catch', 'finally'].includes(p.name.text) && ts.isCallExpression(p.parent) && p.parent.expression === p;
      p = n.parent) n = p.parent;
    const f = n.parent;
    return ts.isArrowFunction(f) && f.body === n && ts.isCallExpression(f.parent) && aufruf(f.parent, 'starteTakt') &&
      f.parent.arguments[0] === f;
  };
  // Ruft k oder ein Knoten darin `name`, mit einem Argument, das `arg` erfuellt?
  const ruft = (k: ts.Node, name: string, arg?: (a: ts.Expression) => boolean): boolean =>
    (aufruf(k, name) && (arg === undefined || (k.arguments.length === 1 && arg(k.arguments[0])))) ||
    ts.forEachChild(k, (c) => ruft(c, name, arg) || undefined) === true;
  // Ruft k oder ein Knoten darin eine Methode `name` (x.name() oder x?.name())?
  const ruftMethode = (k: ts.Node, name: string): boolean =>
    (ts.isCallExpression(k) && ts.isPropertyAccessExpression(k.expression) && k.expression.name.text === name) ||
    ts.forEachChild(k, (c) => ruftMethode(c, name) || undefined) === true;
  const meldung = (a: ts.Expression) =>
    aufruf(a, 't') && a.arguments.length === 1 && ts.isStringLiteral(a.arguments[0]) &&
    a.arguments[0].text === 'common.failedTryAgain';
  // k.name(...), wenn k so weitergerufen wird.
  const methode = (k: ts.Node, name: string): ts.CallExpression | undefined => {
    const p = k.parent;
    return ts.isPropertyAccessExpression(p) && p.expression === k && p.name.text === name &&
      ts.isCallExpression(p.parent) && p.parent.expression === p ? p.parent : undefined;
  };
  const imTry = (k: ts.CallExpression): boolean => {
    if (!ts.isAwaitExpression(k.parent)) return false;
    let gefangen = false;
    for (let n: ts.Node = k; !ts.isSourceFile(n) && !ts.isFunctionLike(n); n = n.parent) {
      const p = n.parent;
      if (!ts.isTryStatement(p)) continue;
      if (p.finallyBlock) return false;
      if (p.tryBlock === n && !gefangen) {
        const z = p.catchClause?.block.statements;
        if (z === undefined || z.length === 0 || !z.some((s) => ruft(s, 'setConsentError', meldung)) ||
          !ts.isReturnStatement(z[z.length - 1])) return false;
        gefangen = true;
      }
    }
    return gefangen;
  };
  // Steht in z eine Anweisung name(x);, deren Argument x `arg` erfuellt?
  const setzt = (z: readonly ts.Statement[], name: string, arg: (a: ts.Expression) => boolean): boolean =>
    z.some((s) => ts.isExpressionStatement(s) && aufruf(s.expression, name) &&
      s.expression.arguments.length === 1 && arg(s.expression.arguments[0]));
  const effekt = (k: ts.CallExpression): string[] => {
    const [cb, deps] = k.arguments;
    const fehlt: string[] = [];
    if (!(ts.isArrayLiteralExpression(deps) && deps.elements.some((e) => ts.isIdentifier(e) && e.text === 'versuch'))) {
      fehlt.push('haengt nicht von versuch ab');
    }
    const z: readonly ts.Statement[] =
      (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && ts.isBlock(cb.body) ? cb.body.statements : [];
    const vorher = z.slice(0, Math.max(0, z.findIndex((s) => ruft(s, 'anfrageFuer'))));
    if (!setzt(vorher, 'setAnfrage', (a) => a.kind === ts.SyntaxKind.NullKeyword) ||
      !setzt(vorher, 'setN', (a) => ts.isNumericLiteral(a) && a.text === '0')) {
      fehlt.push('setzt vor anfrageFuer nicht setAnfrage(null) und setN(0)');
    }
    if (ruft(cb, 'setInterval') || ruftMethode(cb, 'setInterval') || !ruft(cb, 'starteTakt')) {
      fehlt.push('fragt den Stand nicht nur ueber starteTakt ab');
    }
    const weg = z.find((s): s is ts.ReturnStatement => ts.isReturnStatement(s))?.expression;
    if (!weg || !(ts.isArrowFunction(weg) || ts.isFunctionExpression(weg)) || !ruftMethode(weg.body, 'beenden')) {
      fehlt.push('beendet den Takt beim Aufraeumen nicht');
    }
    return fehlt;
  };
  let karte = 0;
  let einwilligung = 0;
  let anzeige = 0;
  let effekte = 0;
  let takte = 0;
  let karten = 0;
  let taktImporte = 0;
  const besuche = (k: ts.Node): void => {
    if (ts.isImportDeclaration(k) && ts.isStringLiteral(k.moduleSpecifier) && MODUL.test(k.moduleSpecifier.text)) {
      const b = k.importClause?.namedBindings;
      if (k.importClause?.name || (b && ts.isNamespaceImport(b))) {
        funde.push(`Einbindung als Namensraum oder Standard: ${k.getText()}`);
      }
      for (const e of b && ts.isNamedImports(b) ? b.elements : []) {
        if (((e.propertyName ?? e.name).text === 'anfrageFuer') !== (e.name.text === 'anfrageFuer')) {
          funde.push(`anfrageFuer unter anderem Namen eingebunden: ${e.getText()}`);
        }
      }
    }
    if (ts.isImportDeclaration(k) && ts.isStringLiteral(k.moduleSpecifier) && TAKT_MODUL.test(k.moduleSpecifier.text)) {
      const b = k.importClause?.namedBindings;
      if (k.importClause?.name || (b && ts.isNamespaceImport(b))) {
        funde.push(`Takt als Namensraum oder Standard eingebunden: ${k.getText()}`);
      }
      for (const e of b && ts.isNamedImports(b) ? b.elements : []) {
        if (((e.propertyName ?? e.name).text === 'starteTakt') !== (e.name.text === 'starteTakt')) {
          funde.push(`starteTakt unter anderem Namen eingebunden: ${e.getText()}`);
        } else if (e.name.text === 'starteTakt' && !e.isTypeOnly && !k.importClause?.isTypeOnly) taktImporte++;
      }
    }
    if (ts.isImportEqualsDeclaration(k) && ts.isExternalModuleReference(k.moduleReference) &&
      ts.isStringLiteralLike(k.moduleReference.expression) && EIN_MODUL(k.moduleReference.expression.text)) {
      funde.push(`Einbindung mit import = require: ${k.getText()}`);
    }
    if (ts.isCallExpression(k) && (k.expression.kind === ts.SyntaxKind.ImportKeyword || aufruf(k, 'require')) &&
      k.arguments.some((a) => ts.isStringLiteralLike(a) && EIN_MODUL(a.text))) {
      funde.push(`Einbindung zur Laufzeit: ${k.getText()}`);
    }
    if (ts.isIdentifier(k) && k.text === 'anfrageFuer' && !ts.isImportSpecifier(k.parent) &&
      !(ts.isCallExpression(k.parent) && k.parent.expression === k)) {
      funde.push(`anfrageFuer ohne direkten Aufruf: ${k.parent.getText().slice(0, 80)}`);
    }
    if (aufruf(k, 'anfrageFuer')) {
      const dann = methode(k, 'then');
      const fang = dann?.arguments.length === 1 ? methode(dann, 'catch') : undefined;
      const f = fang?.arguments.length === 1 && ts.isExpressionStatement(fang.parent) ? fang.arguments[0] : undefined;
      if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) &&
        ruft(f.body, 'setFehler', (a) => a.kind === ts.SyntaxKind.TrueKeyword)) karte++;
      else if (imTry(k)) einwilligung++;
      else funde.push(`anfrageFuer ohne Fehlerbehandlung: ${k.getText()}`);
    }
    if (ts.isIdentifier(k) && standNamen.has(k.text) && !ts.isImportSpecifier(k.parent) &&
      !(ts.isCallExpression(k.parent) && k.parent.expression === k && imTakt(k.parent))) {
      funde.push(`Stand nicht als Rueckgabe an starteTakt abgefragt: ${k.parent.getText().slice(0, 80)}`);
    }
    if (ts.isIdentifier(k) && k.text === 'starteTakt' && !ts.isImportSpecifier(k.parent) &&
      !(ts.isCallExpression(k.parent) && k.parent.expression === k)) {
      funde.push(`starteTakt ohne direkten Aufruf: ${k.parent.getText().slice(0, 80)}`);
    }
    if (aufruf(k, 'starteTakt')) {
      takte++;
      const pause = k.arguments[1];
      const ms = pause && ts.isNumericLiteral(pause) ? Number(pause.text) : NaN;
      if (!(ms >= 5000 && ms <= 120000)) {
        funde.push(`Pause des Takts nicht als Zahl von 5000 bis 120000: ${k.getText().slice(0, 80)}`);
      }
    }
    if ((ts.isJsxSelfClosingElement(k) || ts.isJsxOpeningElement(k)) && k.tagName.getText() === 'AltersbuergschaftKarte') {
      const wert = (name: string): string | undefined => {
        const a = k.attributes.properties.find((x): x is ts.JsxAttribute => ts.isJsxAttribute(x) && x.name.getText() === name);
        return a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression?.getText() : undefined;
      };
      if (wert('wallet') !== undefined && wert('key') === wert('wallet') &&
        !k.attributes.properties.some(ts.isJsxSpreadAttribute)) karten++;
      else funde.push(`Karte nicht mit key gleich wallet und ohne {...x} eingebunden: ${k.getText().slice(0, 80)}`);
    }
    if (ts.isConditionalExpression(k) && ts.isIdentifier(k.condition) && k.condition.text === 'fehler') {
      const knopf = (n: ts.Node): boolean =>
        (ts.isJsxAttribute(n) && n.name.getText() === 'onPress' && n.initializer !== undefined && ruft(n.initializer, 'setVersuch')) ||
        ts.forEachChild(n, (c) => knopf(c) || undefined) === true;
      if (ruft(k.whenTrue, 't', (a) => ts.isStringLiteral(a) && a.text === 'common.failedTryAgain') && knopf(k.whenTrue)) anzeige++;
    }
    if (aufruf(k, 'useEffect') && k.arguments.length === 2 && ruft(k.arguments[0], 'anfrageFuer')) {
      const fehlt = effekt(k);
      if (fehlt.length === 0) effekte++;
      for (const x of fehlt) funde.push(`Karte: Effekt mit anfrageFuer ${x}`);
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (karte !== 1) funde.push(`Karte: ${karte}-mal anfrageFuer mit catch und setFehler(true) statt einmal`);
  if (einwilligung !== 1) funde.push(`Einwilligung: ${einwilligung}-mal anfrageFuer im try statt einmal`);
  if (anzeige !== 1) funde.push(`Karte: ${anzeige}-mal Meldung und Knopf bei fehler statt einmal`);
  if (effekte !== 1) funde.push(`Karte: ${effekte}-mal ein Effekt mit anfrageFuer, der alle Regeln erfuellt, statt einmal`);
  if (takte !== 1) funde.push(`Karte: ${takte}-mal starteTakt statt einmal`);
  if (karten !== 1) funde.push(`Karte: ${karten}-mal mit key gleich wallet eingebunden statt einmal`);
  if (taktImporte !== 1) funde.push(`starteTakt ${taktImporte}-mal aus lib/abfrageTakt eingebunden statt einmal`);
  return funde;
}

describe('Fehler von anfrageFuer in der Registrierung', () => {
  const KARTE =
    "import { anfrageFuer, qrInhalt } from '@/lib/altersbuergschaft';\n" +
    "import { stand as holen } from '@/lib/altersbuergschaft';\n" +
    "import { starteTakt, type Takt } from '@/lib/abfrageTakt';\n" +
    'function Karte() {\n' +
    '  useEffect(() => {\n' +
    '    let aus = false;\n' +
    '    let takt: Takt | null = null;\n' +
    '    setAnfrage(null);\n' +
    '    setN(0);\n' +
    '    anfrageFuer(wallet).then((a) => { setAnfrage(a); takt = starteTakt(() => holen(a), 5000); }).catch(() => { if (!aus) setFehler(true); });\n' +
    '    return () => { aus = true; takt?.beenden(); };\n' +
    '  }, [wallet, versuch]);\n' +
    "  return anfrage ? <Qr /> : fehler ? <><Text>{t('common.failedTryAgain')}</Text><Knopf onPress={() => setVersuch((v) => v + 1)} /></> : <Laden />;\n" +
    '}\n' +
    'const anzeige = <AltersbuergschaftKarte key={address} wallet={address} t={t} />;\n';
  const WEITER =
    'async function weiter() {\n' +
    '  let alterAnfrage: string | undefined;\n' +
    '  try {\n' +
    '    alterAnfrage = address ? await anfrageFuer(address) : undefined;\n' +
    '  } catch {\n' +
    "    setConsentError(t('common.failedTryAgain'));\n" +
    '    return;\n' +
    '  }\n' +
    '  setConsent({ alterAnfrage });\n' +
    '}\n';
  const GUT = KARTE + WEITER;
  // GUT mit diesen Ersetzungen, jede Stelle genau einmal da.
  const mit = (...paare: [string, string][]) =>
    paare.reduce((q, [alt, neu]) => {
      expect(q.split(alt)).toHaveLength(2);
      return q.replace(alt, neu);
    }, GUT);
  const ohne = (alt: string, neu: string) => anfrageVerstoesse(mit([alt, neu]));
  // Die Pruefung meldet die Variante mit einem Fund, der `teil` enthaelt.
  const meldet = (variante: string, teil: string) =>
    expect(anfrageVerstoesse(variante)).toEqual(expect.arrayContaining([expect.stringContaining(teil)]));

  it('laesst beide Formen durch', () => {
    expect(anfrageVerstoesse(GUT)).toEqual([]);
  });

  it('meldet die Karte ohne Fehlerbehandlung oder ohne Anzeige', () => {
    expect(ohne('.catch(() => { if (!aus) setFehler(true); })', '')).not.toEqual([]);
    expect(ohne('.catch(() => { if (!aus) setFehler(true); })', '.catch(() => {})')).not.toEqual([]);
    expect(ohne('.catch(() => { if (!aus) setFehler(true); })', '/* .catch(() => setFehler(true)) */')).not.toEqual([]);
    expect(ohne('setFehler(true)', 'setFehler(false)')).not.toEqual([]);
    expect(ohne("fehler ? <><Text>{t('common.failedTryAgain')}</Text><Knopf onPress={() => setVersuch((v) => v + 1)} /></> : ", '')).not.toEqual([]);
    expect(ohne("<Text>{t('common.failedTryAgain')}</Text>", '<Text>{fehlerText}</Text>')).not.toEqual([]);
    expect(ohne('onPress={() => setVersuch((v) => v + 1)}', 'onPress={() => {}}')).not.toEqual([]);
    expect(ohne('[wallet, versuch]', '[wallet]')).not.toEqual([]);
  });

  it('meldet die Einwilligung ohne Fehlerbehandlung', () => {
    expect(ohne('    return;\n  }\n', '  }\n')).not.toEqual([]);
    expect(ohne("    setConsentError(t('common.failedTryAgain'));\n", "    setConsentError('');\n")).not.toEqual([]);
    expect(ohne('await anfrageFuer(address)', 'anfrageFuer(address)')).not.toEqual([]);
    expect(ohne('  setConsent({ alterAnfrage });', '  setConsent({ alterAnfrage: await anfrageFuer(address) });')).not.toEqual([]);
    expect(ohne('    alterAnfrage = address ? await anfrageFuer(address) : undefined;\n', '')).not.toEqual([]);
  });

  // Ein finally liefe nach dem return im catch oder nach f weiter, etwa zur
  // Kamera ohne gespeicherte Anfrage.
  it('meldet ein finally an der Einwilligung und eine Kette, die nach catch weitergeht', () => {
    meldet(mit(['    return;\n  }\n', "    return;\n  } finally {\n    setStep('face_intro');\n  }\n"]), 'Einwilligung: 0-mal');
    meldet(mit(['  try {\n', '  try {\n  try {\n'],
      ['  setConsent({ alterAnfrage });\n', "  } finally {\n    setStep('face_intro');\n  }\n  setConsent({ alterAnfrage });\n"]),
    'Einwilligung: 0-mal');
    meldet(mit(['if (!aus) setFehler(true); })', "if (!aus) setFehler(true); }).finally(() => setAnfrage('x'))"]), 'Karte: 0-mal');
    meldet(mit(['if (!aus) setFehler(true); })', "if (!aus) setFehler(true); }).then(() => setAnfrage('x'))"]), 'Karte: 0-mal');
    meldet(mit(['    anfrageFuer(wallet).then(', '    const p = anfrageFuer(wallet).then(']), 'Karte: 0-mal');
    meldet(mit(['5000); })', "5000); }, () => setAnfrage('x'))"]), 'Karte: 0-mal');
  });

  it('meldet anfrageFuer unter anderem Namen, als Namensraum, zur Laufzeit und ohne Aufruf', () => {
    const IMPORT = "import { anfrageFuer, qrInhalt } from '@/lib/altersbuergschaft';\n";
    meldet(mit(['{ anfrageFuer, qrInhalt }', '{ anfrageFuer as anfrageNeu, qrInhalt }']), 'unter anderem Namen');
    meldet(mit(['{ anfrageFuer, qrInhalt }', '{ anfrageFuer, qrInhalt, stand as anfrageFuer }']), 'unter anderem Namen');
    meldet(mit(['{ anfrageFuer, qrInhalt }', "{ anfrageFuer, qrInhalt, 'anfrageFuer' as neu }"]), 'unter anderem Namen');
    meldet(mit([IMPORT, IMPORT + "import * as A from '@/lib/altersbuergschaft';\n"]), 'Namensraum oder Standard');
    meldet(mit([IMPORT, IMPORT + "import B from '../lib/altersbuergschaft.ts';\n"]), 'Namensraum oder Standard');
    meldet(mit([IMPORT, IMPORT + "import C = require('@/lib/altersbuergschaft');\n"]), 'import = require');
    meldet(mit([IMPORT, IMPORT + "const D = require('@/lib/altersbuergschaft');\n"]), 'zur Laufzeit');
    meldet(mit(['  let alterAnfrage', "  const E = await import('@/lib/altersbuergschaft');\n  let alterAnfrage"]), 'zur Laufzeit');
    meldet(mit(['  let alterAnfrage', '  const neu = anfrageFuer;\n  let alterAnfrage']), 'ohne direkten Aufruf');
    meldet(mit(['  let alterAnfrage', '  const v = address ? await A.anfrageFuer(address) : undefined;\n  let alterAnfrage']),
      'ohne direkten Aufruf');
    meldet(mit(['async function weiter', 'function anfrageFuer() {}\nasync function weiter']), 'ohne direkten Aufruf');
    // Andere Module und andere Namen aus diesem Modul bleiben erlaubt.
    expect(anfrageVerstoesse(mit([IMPORT, IMPORT + "import * as L from '@/lib/laender';\nimport { stand as buergenStand } from '@/lib/altersbuergschaft';\n"])))
      .toEqual([]);
  });

  it('meldet einen Effekt, der Anfrage und Stand nicht zuruecksetzt', () => {
    meldet(mit(['    setAnfrage(null);\n', '']), 'setAnfrage(null) und setN(0)');
    meldet(mit(['    setN(0);\n', '']), 'setAnfrage(null) und setN(0)');
    meldet(mit(['    setAnfrage(null);\n', ''], ['    return () => {', '    setAnfrage(null);\n    return () => {']),
      'setAnfrage(null) und setN(0)');
    meldet(mit(['    setAnfrage(null);\n', "    setAnfrage('');\n"]), 'setAnfrage(null) und setN(0)');
  });

  it('meldet einen Abruf des Stands ohne den Takt oder ohne sein Ende', () => {
    meldet(mit(['takt = starteTakt(() => holen(a), 5000);', 'setInterval(() => holen(a), 5000);']), 'nur ueber starteTakt');
    meldet(mit(['takt = starteTakt(() => holen(a), 5000);', 'takt = starteTakt(() => holen(a), 5000); setInterval(() => holen(a), 5000);']),
      'nur ueber starteTakt');
    meldet(mit(['takt = starteTakt(() => holen(a), 5000);', 'setTimeout(() => holen(a), 5000);']), 'nur ueber starteTakt');
    meldet(mit(['takt = starteTakt(() => holen(a), 5000);', 'void holen(a);']), 'nur ueber starteTakt');
    meldet(mit([' takt?.beenden();', '']), 'beim Aufraeumen nicht');
  });

  // Nachpruefung von #177, Hinweis 1: ein Abruf am Takt vorbei, auch neben ihm.
  it('meldet einen Abruf des Stands am Takt vorbei und setInterval als Methode', () => {
    const TAKT = 'takt = starteTakt(() => holen(a), 5000);';
    const AM_TAKT_VORBEI = 'Stand nicht als Rueckgabe an starteTakt';
    meldet(mit([TAKT, 'takt = starteTakt(async () => {}, 5000); const r = () => { void holen(a).then(() => setTimeout(r, 5000)); }; r();']),
      AM_TAKT_VORBEI);
    meldet(mit([TAKT, TAKT + ' globalThis.setInterval(() => { void holen(a); }, 5000);']), AM_TAKT_VORBEI);
    meldet(mit([TAKT, TAKT + ' window.setInterval(() => setN(1), 5000);']), 'nur ueber starteTakt');
    meldet(mit([TAKT, 'takt = starteTakt(async () => { void holen(a); }, 5000);']), AM_TAKT_VORBEI);
    meldet(mit([TAKT, 'takt = starteTakt(() => { setTimeout(() => holen(a), 0); return Promise.resolve(); }, 5000);']),
      AM_TAKT_VORBEI);
    meldet(mit([TAKT, TAKT + ' starteTakt(() => holen(a), 5000);']), '2-mal starteTakt');
    meldet(mit(['  let alterAnfrage', '  const f = holen;\n  let alterAnfrage']), AM_TAKT_VORBEI);
    // Erlaubt: die Kette mit then, wie in der Karte.
    expect(anfrageVerstoesse(mit([TAKT, 'takt = starteTakt(() => holen(a).then((x) => { if (!aus) setN(x); }), 5000);'])))
      .toEqual([]);
  });

  // Nachpruefung von #177, Hinweis 2: Mit einer anderen Wallet beginnt eine
  // neue Karte, schon beim ersten Rendern ohne Anfrage und Stand von vorher.
  it('meldet die Karte ohne key gleich wallet', () => {
    const EIN = '<AltersbuergschaftKarte key={address} wallet={address} t={t} />';
    meldet(mit([EIN, '<AltersbuergschaftKarte wallet={address} t={t} />']), 'key gleich wallet');
    meldet(mit([EIN, '<AltersbuergschaftKarte key={wallet} wallet={address} t={t} />']), 'key gleich wallet');
    meldet(mit([EIN, '<AltersbuergschaftKarte key="k" wallet={address} t={t} />']), 'key gleich wallet');
    meldet(mit([EIN, '<AltersbuergschaftKarte key={address} wallet={address} {...rest} />']), 'key gleich wallet');
    meldet(mit([EIN, EIN + '; const zwei = ' + EIN]), '2-mal mit key gleich wallet');
    meldet(mit([EIN, '<View />']), '0-mal mit key gleich wallet');
  });

  // Zweite Nachpruefung von #177, Hinweis 1: Der Takt kommt aus
  // lib/abfrageTakt, nicht aus einer eigenen Funktion desselben Namens.
  it('meldet einen Takt, der nicht aus lib/abfrageTakt kommt', () => {
    const IMPORT = "import { starteTakt, type Takt } from '@/lib/abfrageTakt';\n";
    const EIGEN = 'function starteTakt(lade: () => Promise<unknown>, ms: number) { const iv = setInterval(() => { void lade(); }, ms); ' +
      'return { anhalten() {}, fortsetzen() {}, beenden() { clearInterval(iv); } }; }\n';
    const PFEIL = 'const starteTakt = (lade: () => Promise<unknown>, ms: number) => { const iv = setInterval(() => { void lade(); }, ms); ' +
      'return { anhalten() {}, fortsetzen() {}, beenden() { clearInterval(iv); } }; };\n';
    // Q1 und Q2 der zweiten Nachpruefung: nur type Takt aus dem Modul, starteTakt selbst geschrieben.
    meldet(mit([IMPORT, "import { type Takt } from '@/lib/abfrageTakt';\n" + EIGEN]), 'starteTakt ohne direkten Aufruf');
    meldet(mit([IMPORT, "import { type Takt } from '@/lib/abfrageTakt';\n" + EIGEN]), '0-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, "import { type Takt } from '@/lib/abfrageTakt';\n" + PFEIL]), 'starteTakt ohne direkten Aufruf');
    // Jede Regel fuer sich.
    meldet(mit([IMPORT, IMPORT + EIGEN]), 'starteTakt ohne direkten Aufruf');
    meldet(mit(['  let alterAnfrage', '  const f = starteTakt;\n  let alterAnfrage']), 'starteTakt ohne direkten Aufruf');
    meldet(mit([IMPORT, "import { type Takt } from '@/lib/abfrageTakt';\n"]), '0-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, "import { starteTakt, type Takt } from '@/lib/andererTakt';\n"]), '0-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, "import { type starteTakt, type Takt } from '@/lib/abfrageTakt';\n"]), '0-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, "import type { starteTakt, Takt } from '@/lib/abfrageTakt';\n"]), '0-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, IMPORT + IMPORT]), '2-mal aus lib/abfrageTakt');
    meldet(mit([IMPORT, IMPORT + "import { starteTakt as s2 } from '@/lib/abfrageTakt';\n"]), 'starteTakt unter anderem Namen');
    meldet(mit([IMPORT, IMPORT + "import { Takt as starteTakt } from '@/lib/abfrageTakt';\n"]), 'starteTakt unter anderem Namen');
    meldet(mit([IMPORT, IMPORT + "import * as T from '@/lib/abfrageTakt';\n"]), 'Takt als Namensraum oder Standard');
    meldet(mit([IMPORT, IMPORT + "import T from '../lib/abfrageTakt.ts';\n"]), 'Takt als Namensraum oder Standard');
    meldet(mit([IMPORT, IMPORT + "import U = require('@/lib/abfrageTakt');\n"]), 'import = require');
    meldet(mit([IMPORT, IMPORT + "const V = require('@/lib/abfrageTakt');\n"]), 'zur Laufzeit');
    meldet(mit(['  let alterAnfrage', "  const W = await import('@/lib/abfrageTakt');\n  let alterAnfrage"]), 'zur Laufzeit');
  });

  // Dritte Nachpruefung von #177, Hinweis: Die Pause des Takts ist ein
  // Zahlliteral von 5000 bis 120000.
  it('meldet eine Pause des Takts, die keine Zahl von 5000 bis 120000 ist', () => {
    const TAKT = 'takt = starteTakt(() => holen(a), 5000);';
    const PAUSE = 'Pause des Takts nicht als Zahl von 5000 bis 120000';
    // Q3 der dritten Nachpruefung, dann jede Grenze fuer sich.
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), 0);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a));']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), 4999);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), 120001);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), 3000000000);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), PAUSE_MS);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), 5000 * 0);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), -5000);']), PAUSE);
    meldet(mit([TAKT, 'takt = starteTakt(() => holen(a), ...[0]);']), PAUSE);
    // Die Grenzen selbst und eine andere Schreibweise derselben Zahl gehen durch.
    expect(anfrageVerstoesse(mit([TAKT, 'takt = starteTakt(() => holen(a), 120000);']))).toEqual([]);
    expect(anfrageVerstoesse(mit([TAKT, 'takt = starteTakt(() => holen(a), 5_000);']))).toEqual([]);
  });

  it('beide Aufrufer in app/biometric-capture.tsx fangen den Fehler und melden ihn', () => {
    const quelle = readFileSync(join(__dirname, '..', '..', 'app', 'biometric-capture.tsx'), 'utf8');
    expect(anfrageVerstoesse(quelle)).toEqual([]);
  });
});
