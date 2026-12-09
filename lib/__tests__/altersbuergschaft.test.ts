const mockLesen = jest.fn();
const mockSchreiben = jest.fn();
jest.mock('../geraetSpeicher', () => ({
  geraetLesen: (...a: unknown[]) => mockLesen(...a),
  geraetSchreiben: (...a: unknown[]) => mockSchreiben(...a),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: async (n: number) => new Uint8Array(n).fill(0xab) }));

import { readFileSync } from 'fs';
import { join } from 'path';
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

  // app/biometric-capture.tsx laesst sich unter Jest nicht laden (Kamera,
  // Sensoren); geprueft wird an der Quelle, dass beide Aufrufer den Fehler
  // fangen und eine Meldung zeigen statt eines ewigen Ladekreises oder einer
  // Einwilligung ohne Anfrage.
  it('beide Aufrufer in der Registrierung fangen den Fehler und melden ihn', () => {
    const quelle = readFileSync(join(__dirname, '..', '..', 'app', 'biometric-capture.tsx'), 'utf8');
    const stellen = [...quelle.matchAll(/anfrageFuer\(/g)].map((m) => m.index as number);
    expect(stellen).toHaveLength(2);
    const karte = quelle.slice(stellen[0], quelle.indexOf('return () => {', stellen[0]));
    expect(karte).toMatch(/\.catch\(\(\) => \{[^}]*if \(!aus\) setFehler\(true\);/);
    expect(quelle).toContain(": fehler ? (\n        <>\n          <Text style={S.body}>{t('common.failedTryAgain')}</Text>");
    const vor = quelle.slice(quelle.lastIndexOf('try {', stellen[1]), stellen[1]);
    expect(vor).toMatch(/^try \{\s*alterAnfrage = address \? await $/);
    const nach = quelle.slice(stellen[1], quelle.indexOf('setConsent({', stellen[1]));
    expect(nach).toMatch(/\} catch \{\s*setConsentError\(t\('common\.failedTryAgain'\)\);\s*return;\s*\}/);
  });
});
