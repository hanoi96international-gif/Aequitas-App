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
// Kommentar ist dort kein Code. Sie verlangt fuer jeden Aufruf von anfrageFuer
// eine von zwei Formen und von jeder genau einen:
// - Karte: anfrageFuer(...).then(...).catch(f), und f ruft setFehler(true).
//   Die Karte zeigt bei `fehler` t('common.failedTryAgain') und einen Knopf,
//   dessen onPress setVersuch ruft, und der Effekt mit dem Aufruf haengt von
//   `versuch` ab.
// - Einwilligung: `await anfrageFuer(...)` im try-Block eines try, dessen
//   catch setConsentError(t('common.failedTryAgain')) ruft und mit return
//   endet.
// Sie faengt den naheliegenden Rueckfall, nicht jede Umgehung: Was f, der
// catch-Zweig und der Knopf sonst tun und ob die Meldung zu sehen ist, prueft
// sie nicht.
function anfrageVerstoesse(quelle: string): string[] {
  const datei = ts.createSourceFile('biometric-capture.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const funde: string[] = [];
  const aufruf = (k: ts.Node, name: string): k is ts.CallExpression =>
    ts.isCallExpression(k) && ts.isIdentifier(k.expression) && k.expression.text === name;
  // Ruft k oder ein Knoten darin `name`, mit einem Argument, das `arg` erfuellt?
  const ruft = (k: ts.Node, name: string, arg?: (a: ts.Expression) => boolean): boolean =>
    (aufruf(k, name) && (arg === undefined || (k.arguments.length === 1 && arg(k.arguments[0])))) ||
    ts.forEachChild(k, (c) => ruft(c, name, arg) || undefined) === true;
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
        return z !== undefined && z.length > 0 && z.some((s) => ruft(s, 'setConsentError', meldung)) &&
          ts.isReturnStatement(z[z.length - 1]);
      }
    }
    return false;
  };
  let karte = 0;
  let einwilligung = 0;
  let anzeige = 0;
  let abhaengig = 0;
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
      k.arguments[1].elements.some((e) => ts.isIdentifier(e) && e.text === 'versuch')) abhaengig++;
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (karte !== 1) funde.push(`Karte: ${karte}-mal anfrageFuer mit catch und setFehler(true) statt einmal`);
  if (einwilligung !== 1) funde.push(`Einwilligung: ${einwilligung}-mal anfrageFuer im try statt einmal`);
  if (anzeige !== 1) funde.push(`Karte: ${anzeige}-mal Meldung und Knopf bei fehler statt einmal`);
  if (abhaengig !== 1) funde.push(`Karte: ${abhaengig}-mal ein Effekt mit anfrageFuer, der von versuch abhaengt, statt einmal`);
  return funde;
}

describe('Fehler von anfrageFuer in der Registrierung', () => {
  const KARTE =
    'function Karte() {\n' +
    '  useEffect(() => {\n' +
    '    let aus = false;\n' +
    '    anfrageFuer(wallet).then((a) => setAnfrage(a)).catch(() => { if (!aus) setFehler(true); });\n' +
    '    return () => { aus = true; };\n' +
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
  const GUT = KARTE + WEITER;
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
