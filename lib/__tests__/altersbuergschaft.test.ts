const mockLesen = jest.fn();
const mockSchreiben = jest.fn();
jest.mock('../geraetSpeicher', () => ({
  geraetLesen: (...a: unknown[]) => mockLesen(...a),
  geraetSchreiben: (...a: unknown[]) => mockSchreiben(...a),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: async (n: number) => new Uint8Array(n).fill(0xab) }));

import { existsSync, readdirSync, readFileSync } from 'fs';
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
// Kommentar ist dort kein Code.
//
// Einbindung (einbindungVerstoesse): Die Datei bindet anfrageFuer nur benannt
// und unter eigenem Namen ein. Gemeldet werden `anfrageFuer as x`, eine
// Standard- oder Namensraum-Einbindung von lib/altersbuergschaft, `export *`
// daraus, require() und import() des Moduls und jede Verwendung des Namens
// anfrageFuer, die kein Aufruf ist (etwa `const g = anfrageFuer`). Sonst
// liefen Aufrufe unter anderem Namen an der Pruefung vorbei. In jeder anderen
// Quelldatei der App ist jede Einbindung von anfrageFuer ein Fund (eigener
// Test unten); eine Datei ausserhalb der Ordner dort liest sie nicht.
//
// Aufrufe: Fuer jeden Aufruf von anfrageFuer verlangt sie eine von zwei
// Formen und von jeder genau einen:
// - Karte: anfrageFuer(...).then(...).catch(f), und f ruft setFehler(true).
//   Die Karte zeigt bei `fehler` t('common.failedTryAgain') und einen Knopf,
//   dessen onPress setVersuch ruft, und der Effekt mit dem Aufruf haengt von
//   `versuch` ab. Vor der Anweisung mit dem Aufruf ruft der Effekt, je als
//   eigene Anweisung, setAnfrage(null) und setN(0). Den Stand fragt er mit
//   starteTakt ab, ohne setInterval, und die Funktion, die er zuletzt
//   zurueckgibt, ruft eine Methode beenden.
// - Einwilligung: `await anfrageFuer(...)` im try-Block eines try ohne
//   finally, dessen catch setConsentError(t('common.failedTryAgain')) ruft
//   und mit return endet. Ein finally liefe nach dem return weiter.
// Sie faengt den naheliegenden Rueckfall, nicht jede Umgehung: Was f, der
// catch-Zweig, der Knopf und der Takt sonst tun, ob die Meldung zu sehen ist
// und auf welchen Takt beenden zielt, prueft sie nicht.
const MODUL_ALTERSBUERGSCHAFT = /(^|\/)altersbuergschaft(\.[cm]?[jt]sx?)?$/;

/** Einbindungen von lib/altersbuergschaft und Verwendungen von anfrageFuer
 *  (Kommentar oben). eigenerName: anfrageFuer darf benannt unter eigenem
 *  Namen eingebunden und gerufen werden; sonst ist jede Verwendung ein Fund. */
function einbindungVerstoesse(datei: ts.SourceFile, eigenerName: boolean): string[] {
  const funde: string[] = [];
  const modul = (a: ts.Node | undefined) =>
    a !== undefined && ts.isStringLiteralLike(a) && MODUL_ALTERSBUERGSCHAFT.test(a.text);
  const besuche = (k: ts.Node): void => {
    if (ts.isImportDeclaration(k) && modul(k.moduleSpecifier)) {
      const b = k.importClause;
      const n = b?.namedBindings;
      if (b?.name) funde.push(`Standard-Einbindung: ${k.getText()}`);
      if (n && ts.isNamespaceImport(n)) funde.push(`Namensraum-Einbindung: ${k.getText()}`);
      if (n && ts.isNamedImports(n)) {
        for (const e of n.elements) {
          if ((e.propertyName ?? e.name).text === 'anfrageFuer' && (!eigenerName || e.name.text !== 'anfrageFuer')) {
            funde.push(`anfrageFuer eingebunden als ${e.getText()}`);
          }
        }
      }
    }
    if (ts.isExportDeclaration(k) && modul(k.moduleSpecifier) &&
      (k.exportClause === undefined || ts.isNamespaceExport(k.exportClause))) {
      funde.push(`export aus dem Modul: ${k.getText()}`);
    }
    if (ts.isImportEqualsDeclaration(k) && ts.isExternalModuleReference(k.moduleReference) &&
      modul(k.moduleReference.expression)) {
      funde.push(`import = require: ${k.getText()}`);
    }
    if (ts.isCallExpression(k) && modul(k.arguments[0]) && (k.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(k.expression) && k.expression.text === 'require'))) {
      funde.push(`require oder import(): ${k.getText()}`);
    }
    if (ts.isIdentifier(k) && k.text === 'anfrageFuer' && !ts.isImportSpecifier(k.parent) &&
      !(eigenerName && ts.isCallExpression(k.parent) && k.parent.expression === k)) {
      funde.push(`anfrageFuer nicht als Aufruf: ${k.parent.getText()}`);
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  return funde;
}

function anfrageVerstoesse(quelle: string): string[] {
  const datei = ts.createSourceFile('biometric-capture.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const funde: string[] = einbindungVerstoesse(datei, true);
  const aufruf = (k: ts.Node, name: string): k is ts.CallExpression =>
    ts.isCallExpression(k) && ts.isIdentifier(k.expression) && k.expression.text === name;
  // Ruft k oder ein Knoten darin `name`, mit einem Argument, das `arg` erfuellt?
  const ruft = (k: ts.Node, name: string, arg?: (a: ts.Expression) => boolean): boolean =>
    (aufruf(k, name) && (arg === undefined || (k.arguments.length === 1 && arg(k.arguments[0])))) ||
    ts.forEachChild(k, (c) => ruft(c, name, arg) || undefined) === true;
  // Ruft k oder ein Knoten darin eine Methode `name` (x.name(...), x?.name(...))?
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
    for (let n: ts.Node = k; !ts.isSourceFile(n) && !ts.isFunctionLike(n); n = n.parent) {
      const p = n.parent;
      if (ts.isTryStatement(p) && p.tryBlock === n) {
        const z = p.catchClause?.block.statements;
        return p.finallyBlock === undefined && z !== undefined && z.length > 0 &&
          z.some((s) => ruft(s, 'setConsentError', meldung)) &&
          ts.isReturnStatement(z[z.length - 1]);
      }
    }
    return false;
  };
  let karte = 0;
  let einwilligung = 0;
  let anzeige = 0;
  let abhaengig = 0;
  let zurueck = 0;
  let takt = 0;
  const besuche = (k: ts.Node): void => {
    if (aufruf(k, 'anfrageFuer')) {
      const dann = methode(k, 'then');
      const fang = dann && methode(dann, 'catch');
      const f = fang?.arguments.length === 1 ? fang.arguments[0] : undefined;
      if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) &&
        ruft(f.body, 'setFehler', (a) => a.kind === ts.SyntaxKind.TrueKeyword)) karte++;
      else if (imTry(k)) einwilligung++;
      else funde.push(`anfrageFuer ohne Fehlerbehandlung: ${k.getText()}`);
    }
    if (ts.isConditionalExpression(k) && ts.isIdentifier(k.condition) && k.condition.text === 'fehler') {
      const knopf = (n: ts.Node): boolean =>
        (ts.isJsxAttribute(n) && n.name.getText() === 'onPress' && n.initializer !== undefined && ruft(n.initializer, 'setVersuch')) ||
        ts.forEachChild(n, (c) => knopf(c) || undefined) === true;
      if (ruft(k.whenTrue, 't', (a) => ts.isStringLiteral(a) && a.text === 'common.failedTryAgain') && knopf(k.whenTrue)) anzeige++;
    }
    if (aufruf(k, 'useEffect') && k.arguments.length === 2 && ruft(k.arguments[0], 'anfrageFuer') &&
      ts.isArrayLiteralExpression(k.arguments[1]) &&
      k.arguments[1].elements.some((e) => ts.isIdentifier(e) && e.text === 'versuch')) {
      abhaengig++;
      const f = k.arguments[0];
      const z = (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && ts.isBlock(f.body) ? f.body.statements : undefined;
      const i = z ? z.findIndex((s) => ruft(s, 'anfrageFuer')) : -1;
      const setztVorher = (name: string, wert: (a: ts.Expression) => boolean) =>
        z !== undefined && i > 0 && z.slice(0, i).some((s) => ts.isExpressionStatement(s) &&
          aufruf(s.expression, name) && s.expression.arguments.length === 1 && wert(s.expression.arguments[0]));
      if (setztVorher('setAnfrage', (a) => a.kind === ts.SyntaxKind.NullKeyword) &&
        setztVorher('setN', (a) => ts.isNumericLiteral(a) && a.text === '0')) zurueck++;
      const aufraeumen = z?.filter(ts.isReturnStatement).pop()?.expression;
      if (ruft(f, 'starteTakt') && !ruft(f, 'setInterval') && !ruftMethode(f, 'setInterval') &&
        aufraeumen !== undefined && ruftMethode(aufraeumen, 'beenden')) takt++;
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (karte !== 1) funde.push(`Karte: ${karte}-mal anfrageFuer mit catch und setFehler(true) statt einmal`);
  if (einwilligung !== 1) funde.push(`Einwilligung: ${einwilligung}-mal anfrageFuer im try statt einmal`);
  if (anzeige !== 1) funde.push(`Karte: ${anzeige}-mal Meldung und Knopf bei fehler statt einmal`);
  if (abhaengig !== 1) funde.push(`Karte: ${abhaengig}-mal ein Effekt mit anfrageFuer, der von versuch abhaengt, statt einmal`);
  if (zurueck !== 1) funde.push(`Karte: ${zurueck}-mal setzt der Effekt Anfrage und Stand vor anfrageFuer zurueck statt einmal`);
  if (takt !== 1) funde.push(`Karte: ${takt}-mal fragt der Effekt den Stand mit starteTakt ab und beendet ihn statt einmal`);
  return funde;
}

describe('Fehler von anfrageFuer in der Registrierung', () => {
  const EINBINDUNG = "import { anfrageFuer, qrInhalt, stand as buergenStand } from '@/lib/altersbuergschaft';\n";
  const KARTE =
    'function Karte() {\n' +
    '  useEffect(() => {\n' +
    '    let aus = false;\n' +
    '    let takt = null;\n' +
    '    setFehler(false);\n' +
    '    setAnfrage(null);\n' +
    '    setN(0);\n' +
    '    anfrageFuer(wallet).then((a) => { setAnfrage(a); takt = starteTakt(() => buergenStand(a).then(setN), 5000); })' +
    '.catch(() => { if (!aus) setFehler(true); });\n' +
    '    return () => { aus = true; takt?.beenden(); };\n' +
    '  }, [wallet, versuch]);\n' +
    "  return anfrage ? <Qr /> : fehler ? <><Text>{t('common.failedTryAgain')}</Text><Knopf onPress={() => setVersuch((v) => v + 1)} /></> : <Laden />;\n" +
    '}\n';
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
  const GUT = EINBINDUNG + KARTE + WEITER;
  const ohne = (alt: string, neu: string) => {
    expect(GUT.split(alt)).toHaveLength(2);
    return anfrageVerstoesse(GUT.replace(alt, neu));
  };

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

  it('meldet eine Karte, die Anfrage oder Stand der vorigen Wallet stehen laesst', () => {
    expect(ohne('    setAnfrage(null);\n', '')).not.toEqual([]);
    expect(ohne('    setN(0);\n', '')).not.toEqual([]);
    expect(ohne('    setAnfrage(null);\n', '    setAnfrage(undefined);\n')).not.toEqual([]);
    expect(ohne('    setN(0);\n', '    setN(1);\n')).not.toEqual([]);
    expect(ohne('    setN(0);\n', '    if (aus) setN(0);\n')).not.toEqual([]);
    // Erst nach dem Aufruf zurueckgesetzt: Bis dahin stuende der alte Stand da.
    const spaet = GUT.replace('    setN(0);\n', '').replace('    return () => {', '    setN(0);\n    return () => {');
    expect(spaet).not.toEqual(GUT.replace('    setN(0);\n', ''));
    expect(anfrageVerstoesse(spaet)).not.toEqual([]);
  });

  it('meldet eine Karte, die den Stand mit setInterval abfragt oder den Takt nicht beendet', () => {
    expect(ohne('takt = starteTakt(() => buergenStand(a).then(setN), 5000);',
      'setInterval(() => buergenStand(a).then(setN), 5000);')).not.toEqual([]);
    expect(ohne('takt = starteTakt(', 'globalThis.setInterval(() => {}, 5000); takt = starteTakt(')).not.toEqual([]);
    expect(ohne('takt = starteTakt(() => buergenStand(a).then(setN), 5000);', 'buergenStand(a).then(setN);')).not.toEqual([]);
    expect(ohne(' takt?.beenden();', '')).not.toEqual([]);
    expect(ohne(' takt?.beenden();', ' takt?.anhalten();')).not.toEqual([]);
  });

  it('meldet anfrageFuer unter anderem Namen, ueber einen Namensraum oder ohne Aufruf', () => {
    expect(ohne('{ anfrageFuer, qrInhalt', '{ anfrageFuer as anfrageNeu, qrInhalt')).not.toEqual([]);
    for (const zusatz of [
      "import * as A from '@/lib/altersbuergschaft';\n",
      "import Standard from '../lib/altersbuergschaft';\n",
      "import B = require('@/lib/altersbuergschaft');\n",
      "const C = require('@/lib/altersbuergschaft.ts');\n",
      "const D = () => import('@/lib/altersbuergschaft');\n",
      "export * from '@/lib/altersbuergschaft';\n",
      'const g = anfrageFuer;\n',
      'const h = { anfrageFuer };\n',
    ]) {
      expect(ohne(EINBINDUNG, EINBINDUNG + zusatz)).not.toEqual([]);
    }
  });

  it('meldet ein finally an der Einwilligung', () => {
    expect(ohne('    return;\n  }\n', "    return;\n  } finally {\n    setStep('face_intro');\n  }\n")).not.toEqual([]);
  });

  it('meldet die Einwilligung ohne Fehlerbehandlung', () => {
    expect(ohne('    return;\n  }\n', '  }\n')).not.toEqual([]);
    expect(ohne("    setConsentError(t('common.failedTryAgain'));\n", "    setConsentError('');\n")).not.toEqual([]);
    expect(ohne('await anfrageFuer(address)', 'anfrageFuer(address)')).not.toEqual([]);
    expect(ohne('  setConsent({ alterAnfrage });', '  setConsent({ alterAnfrage: await anfrageFuer(address) });')).not.toEqual([]);
    expect(ohne('    alterAnfrage = address ? await anfrageFuer(address) : undefined;\n', '')).not.toEqual([]);
  });

  it('beide Aufrufer in app/biometric-capture.tsx fangen den Fehler und melden ihn', () => {
    const quelle = readFileSync(join(__dirname, '..', '..', 'app', 'biometric-capture.tsx'), 'utf8');
    expect(anfrageVerstoesse(quelle)).toEqual([]);
  });
});

describe('anfrageFuer in anderen Dateien', () => {
  const wurzel = join(__dirname, '..', '..');
  const pruefe = (quelle: string) =>
    einbindungVerstoesse(ts.createSourceFile('x.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), false);

  it('laesst andere Namen des Moduls durch und meldet jede Einbindung von anfrageFuer', () => {
    expect(pruefe("import { BUERGEN_NOETIG, buergen, leseQr as l } from '@/lib/altersbuergschaft';")).toEqual([]);
    for (const quelle of [
      "import { anfrageFuer } from '@/lib/altersbuergschaft';",
      "import { anfrageFuer as a } from './altersbuergschaft';",
      "import * as A from '@/lib/altersbuergschaft';",
      "export { anfrageFuer } from '@/lib/altersbuergschaft';",
      "export * as E from '@/lib/altersbuergschaft';",
      "const x = require('@/lib/altersbuergschaft');",
    ]) {
      expect(pruefe(quelle)).not.toEqual([]);
    }
  });

  it('keine Quelldatei ausser der Registrierung bindet anfrageFuer ein', () => {
    const dateien: string[] = [];
    const gehe = (ordner: string) => {
      for (const e of readdirSync(ordner, { withFileTypes: true })) {
        const p = join(ordner, e.name);
        if (e.name === '__tests__' || e.name === 'node_modules') continue;
        if (e.isSymbolicLink()) throw new Error(`symbolischer Link: ${p}`);
        if (e.isDirectory()) gehe(p);
        else if (/\.[cm]?[jt]sx?$/.test(e.name) && !/\.test\.[cm]?[jt]sx?$/.test(e.name)) dateien.push(p);
      }
    };
    for (const o of ['app', 'components', 'constants', 'contexts', 'hooks', 'lib', 'modules', 'src', 'store']) {
      if (existsSync(join(wurzel, o))) gehe(join(wurzel, o));
    }
    const eigene = [join(wurzel, 'app', 'biometric-capture.tsx'), join(wurzel, 'lib', 'altersbuergschaft.ts')];
    expect(dateien).toEqual(expect.arrayContaining(eigene));
    const funde = dateien
      .filter((p) => !eigene.includes(p))
      .flatMap((p) => {
        const art = /x$/.test(p) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        const datei = ts.createSourceFile(p, readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, true, art);
        return einbindungVerstoesse(datei, false).map((f) => `${p}: ${f}`);
      });
    expect(funde).toEqual([]);
  });
});
