// Jeder Eintrag, den die App in den sicheren Speicher schreibt, traegt
// WHEN_UNLOCKED_THIS_DEVICE_ONLY: direkt als Option oder ueber
// lib/geraetSpeicher.ts. Ohne die Option legt expo-secure-store den Eintrag auf
// iOS so an, dass er mit einer Sicherung auf ein anderes Geraet wandern kann.
// Dieser Test liest die Quellen und schlaegt an, sobald ein Schreiben die
// Option nicht traegt oder expo-secure-store anders eingebunden wird.
import * as fs from 'fs';
import * as path from 'path';

const wurzel = path.resolve(__dirname, '..', '..');
const ORDNER = ['app', 'components', 'contexts', 'hooks', 'lib', 'store', 'src'];
const OPTION = 'WHEN_UNLOCKED_THIS_DEVICE_ONLY';
const EINBINDUNG = "import * as SecureStore from 'expo-secure-store';";

function quellen(): string[] {
  const dateien: string[] = [];
  const gehe = (ordner: string) => {
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, e.name);
      if (e.isDirectory()) {
        if (e.name !== '__tests__' && e.name !== 'node_modules') gehe(p);
      } else if (/\.(ts|tsx|js|jsx)$/.test(e.name) && !/\.test\./.test(e.name)) {
        dateien.push(p);
      }
    }
  };
  for (const o of ORDNER) if (fs.existsSync(path.join(wurzel, o))) gehe(path.join(wurzel, o));
  return dateien;
}

/** Der Aufruf ab seiner oeffnenden Klammer bis zur passenden schliessenden. */
function aufruf(text: string, klammer: number): string {
  let tiefe = 0;
  for (let i = klammer; i < text.length; i++) {
    if (text[i] === '(') tiefe++;
    else if (text[i] === ')' && --tiefe === 0) return text.slice(klammer, i + 1);
  }
  return text.slice(klammer);
}

/** Schreiben ohne die Option und fremde Einbindungen in einem Quelltext. */
function verstoesse(text: string): string[] {
  const funde: string[] = [];
  // Konstanten, deren Wert die Option enthaelt (etwa `const OPT = {...}`).
  const mitOption = [...text.matchAll(new RegExp(`const (\\w+)\\b[^;]*${OPTION}`, 'g'))].map((m) => m[1]);
  for (const m of text.matchAll(/SecureStore\.setItem(?:Async)?\s*\(/g)) {
    const a = aufruf(text, m.index! + m[0].length - 1);
    const ok = a.includes(OPTION) || mitOption.some((n) => new RegExp(`\\b${n}\\b`).test(a));
    if (!ok) funde.push(`ohne Option: ${m[0].slice(0, -1)}${a}`);
  }
  for (const zeile of text.split('\n')) {
    if (/['"]expo-secure-store['"]/.test(zeile) && zeile.trim() !== EINBINDUNG) funde.push(`Einbindung: ${zeile.trim()}`);
  }
  return funde;
}

it('erkennt ein Schreiben ohne die Option und eine fremde Einbindung', () => {
  expect(verstoesse('await SecureStore.setItemAsync(K, wert);')).toHaveLength(1);
  expect(verstoesse('SecureStore.setItem(K, JSON.stringify(x), { requireAuthentication: true });')).toHaveLength(1);
  expect(verstoesse("import { setItemAsync } from 'expo-secure-store';")).toHaveLength(1);
  expect(verstoesse("const S = require('expo-secure-store');")).toHaveLength(1);
  expect(verstoesse(`await SecureStore.setItemAsync(K, w, { keychainAccessible: SecureStore.${OPTION} });`)).toEqual([]);
  expect(verstoesse(`const OPT = { keychainAccessible: SecureStore.${OPTION} };\nSecureStore.setItemAsync(k, w, OPT);`)).toEqual([]);
});

it('kein Schreiben der App ohne WHEN_UNLOCKED_THIS_DEVICE_ONLY', () => {
  const funde: string[] = [];
  const mitSchreiben: string[] = [];
  for (const datei of quellen()) {
    const text = fs.readFileSync(datei, 'utf8');
    const name = path.relative(wurzel, datei);
    for (const f of verstoesse(text)) funde.push(`${name}: ${f}`);
    if (/SecureStore\.setItem/.test(text)) mitSchreiben.push(name);
  }
  expect(funde).toEqual([]);
  // Die Suche findet die bekannten Stellen (sonst prueft sie nichts).
  expect(mitSchreiben).toEqual(expect.arrayContaining(['lib/geraetSpeicher.ts', 'lib/wallet.ts', 'lib/tresor.ts']));
});
