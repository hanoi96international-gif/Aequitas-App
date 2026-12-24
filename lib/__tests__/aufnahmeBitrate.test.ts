import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';

import { AUFNAHME_BITRATE, FRIST_AUFNAHME_MS } from '@/lib/frist';

const text = readFileSync(join(__dirname, '../../app/biometric-capture.tsx'), 'utf8');
// Aus dem Syntaxbaum: Auskommentiertes zaehlt nicht.
const aufrufe: ts.CallExpression[] = [];
const konstanten = new Map<string, string>();
const wach: ts.Node[] = [];
let haeltWach = false;
(function lies(k: ts.Node) {
  if (ts.isCallExpression(k) && k.expression.getText().endsWith('useVideoOutput')) aufrufe.push(k);
  if (ts.isVariableDeclaration(k) && k.initializer) konstanten.set(k.name.getText(), k.initializer.getText());
  if (ts.isJsxSelfClosingElement(k) && k.tagName.getText() === 'BildschirmWach') wach.push(k);
  if (ts.isFunctionDeclaration(k) && k.name?.text === 'BildschirmWach') {
    haeltWach = k.body?.statements[0]?.getText().startsWith('useKeepAwake(') ?? false;
  }
  ts.forEachChild(k, lies);
})(ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));

test('jede Videoaufnahme nennt eine Bitrate, und zwar nur diese', () => {
  expect(aufrufe.length).toBeGreaterThan(0);
  for (const a of aufrufe) {
    const angaben = a.arguments[0];
    const felder = angaben && ts.isObjectLiteralExpression(angaben) ? angaben.properties.map((f) => f.getText()) : [];
    // Ein zweites Feld oder ein "..." koennte den Wert ueberschreiben.
    expect(felder.filter((f) => /targetBitRate|^\.\.\.|^\[/.test(f))).toEqual(['targetBitRate: AUFNAHME_BITRATE']);
  }
});

test('die laengste Aufnahme kommt auch ueber eine langsame Verbindung rechtzeitig an', () => {
  const laengsteS = Number(konstanten.get('BURST_MAX_DURATION_S'));
  expect(laengsteS).toBeGreaterThan(0);
  const sendenMs = (videos: number, mbit: number) => (videos * AUFNAHME_BITRATE * laengsteS) / (mbit * 1_000);
  // Rund eine Minute bleibt dem Dienst zum Zerlegen und Vergleichen. Zwillinge
  // senden zwei Videos in einer Anfrage.
  expect(sendenMs(1, 1)).toBeLessThanOrEqual(FRIST_AUFNAHME_MS - 60_000);
  expect(sendenMs(2, 2)).toBeLessThanOrEqual(FRIST_AUFNAHME_MS - 60_000);
  // Weniger als 4 Mbit/s ist nicht gemessen.
  expect(AUFNAHME_BITRATE).toBeGreaterThanOrEqual(4_000_000);
});

test('beim Senden bleibt der Bildschirm an', () => {
  expect(haeltWach).toBe(true);
  expect(wach.length).toBe(1);
  let k = wach[0];
  while (k.parent && !ts.isBinaryExpression(k)) k = k.parent;
  expect(k.getText()).toMatch(/^step === 'submitting' && \(/);
});
