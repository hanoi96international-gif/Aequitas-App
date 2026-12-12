/**
 * app/biometric-capture.tsx im Tresor (&ziel=tresor): Es unterschreibt der
 * Unterzeichner, den tresorUnterzeichnerFuer fuer die Wallet der Seite gibt
 * (lib/tresor.ts; dort ist getestet, dass er nur zu ihrem Tresor gehoert).
 * Die Seite laesst sich unter Jest nicht laden (Kamera, Sensoren). Die
 * Pruefung liest die Quelle mit dem TypeScript-Parser; ein Kommentar ist dort
 * kein Code. Sie verlangt:
 *   - Aus lib/tresor bindet die Datei nur tresorUnterzeichnerFuer ein, mit
 *     Namen, nicht als Ganzes und nicht mit require.
 *   - Sie ruft es genau einmal, mit `address` als einzigem Argument, und
 *     `address` kommt aus useWallet().
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';

const TRESOR_MODUL = /(^|\/)lib\/tresor$/;
const trifft = (x: ts.Node | undefined) => !!x && ts.isStringLiteralLike(x) && TRESOR_MODUL.test(x.text);

function tresorVerstoesse(quelle: string): string[] {
  const datei = ts.createSourceFile('biometric-capture.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const funde: string[] = [];
  const namen = new Set<string>();
  let ausWallet = false;
  const aufrufe: ts.CallExpression[] = [];
  const besuche = (k: ts.Node) => {
    if (ts.isImportDeclaration(k) && ts.isStringLiteral(k.moduleSpecifier) && TRESOR_MODUL.test(k.moduleSpecifier.text)) {
      const b = k.importClause?.namedBindings;
      if (k.importClause?.name || !b || !ts.isNamedImports(b)) funde.push('lib/tresor nicht mit Namen eingebunden');
      for (const e of b && ts.isNamedImports(b) ? b.elements : []) {
        if ((e.propertyName ?? e.name).text === 'tresorUnterzeichnerFuer') namen.add(e.name.text);
        else funde.push(`aus lib/tresor: ${(e.propertyName ?? e.name).text}`);
      }
    }
    if (ts.isImportEqualsDeclaration(k) && ts.isExternalModuleReference(k.moduleReference) && trifft(k.moduleReference.expression)) funde.push('import = require');
    if (ts.isCallExpression(k) && (k.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(k.expression) && k.expression.text === 'require')) && trifft(k.arguments[0])) {
      funde.push('lib/tresor zur Laufzeit geladen');
    }
    if (ts.isCallExpression(k) && ts.isIdentifier(k.expression) && namen.has(k.expression.text)) aufrufe.push(k);
    if (
      ts.isVariableDeclaration(k) && ts.isObjectBindingPattern(k.name) && k.initializer && ts.isCallExpression(k.initializer) &&
      ts.isIdentifier(k.initializer.expression) && k.initializer.expression.text === 'useWallet' &&
      k.name.elements.some((e) => !e.propertyName && ts.isIdentifier(e.name) && e.name.text === 'address')
    ) ausWallet = true;
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (aufrufe.length !== 1) funde.push(`${aufrufe.length} Aufrufe von tresorUnterzeichnerFuer`);
  for (const a of aufrufe) {
    if (a.arguments.length !== 1 || !ts.isIdentifier(a.arguments[0]) || a.arguments[0].text !== 'address') funde.push(`Argument: ${a.getText(datei)}`);
  }
  if (!ausWallet) funde.push('address kommt nicht aus useWallet()');
  return funde;
}

const GUT = [
  "import { tresorUnterzeichnerFuer } from '@/lib/tresor';",
  'export default function A() {',
  '  const { address, signer } = useWallet();',
  '  async function los() { const t = await tresorUnterzeichnerFuer(address); }',
  '}',
].join('\n');

describe('Aufnahme im Tresor: Unterzeichner nur fuer die Wallet der Seite', () => {
  it('app/biometric-capture.tsx haelt sich daran', () => {
    const quelle = readFileSync(join(__dirname, '..', '..', 'app', 'biometric-capture.tsx'), 'utf8');
    expect(tresorVerstoesse(quelle)).toEqual([]);
    expect(tresorVerstoesse(GUT)).toEqual([]);
  });

  it('Missbrauch: andere Funktion, anderes Argument, anderer Weg zum Modul', () => {
    const mit = (alt: string, neu: string) => GUT.replace(alt, neu);
    const gemeldet = (q: string) => expect(tresorVerstoesse(q).length).toBeGreaterThan(0);
    // Die Wallet-Adresse als erwartete Tresor-Adresse (Gegenprobe R5 der Pruefung).
    gemeldet(mit('{ tresorUnterzeichnerFuer }', '{ tresorUnterzeichner }').replace('tresorUnterzeichnerFuer(address)', 'tresorUnterzeichner(address)'));
    gemeldet(mit('tresorUnterzeichnerFuer(address)', 'tresorUnterzeichnerFuer(deviceId)'));
    gemeldet(mit('tresorUnterzeichnerFuer(address)', 'tresorUnterzeichnerFuer(address, 1)'));
    gemeldet(mit('const t = await', 'const s = await tresorUnterzeichnerFuer(address); const t = await'));
    gemeldet(mit('const t = await tresorUnterzeichnerFuer(address);', ''));
    gemeldet(mit('const { address, signer } = useWallet();', 'const { signer } = useWallet(); const address = signer.address;'));
    gemeldet(mit("import { tresorUnterzeichnerFuer } from '@/lib/tresor';", "import * as T from '@/lib/tresor';"));
    gemeldet(mit("import { tresorUnterzeichnerFuer } from '@/lib/tresor';", "import { tresorUnterzeichnerFuer, seedLaden } from '@/lib/tresor';"));
    gemeldet(mit('export default', "const T = require('@/lib/tresor');\nexport default"));
    gemeldet(mit('export default', "import T = require('../lib/tresor');\nexport default"));
    gemeldet(mit('const t = await', "const T = await import('@/lib/tresor'); const t = await"));
  });
});
