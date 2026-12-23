/**
 * Startseite: Kann der Knoten einen Topf oder den Auszahlungstermin gerade
 * nicht lesen, schickt er null (Nr. 161 im Haupt-Repo). Die Seite zeigt dann
 * "—", nie 0 und nie eine Summe, in der ein Topf fehlt; ebenso bei Unsinn.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockStatus: any = null;

let mockBild: ((breite: string) => void) | null = null;

/** Meldet mockBild die Breite des Balkens nach jedem fertigen Bild (Commit). */
jest.mock('expo-linear-gradient', () => {
  const { createElement, useLayoutEffect } = require('react');
  return {
    LinearGradient: (props: any) => {
      const breite = [props.style].flat()[1]?.width;
      useLayoutEffect(() => { if (breite !== undefined) mockBild?.(breite); });
      return createElement('Verlauf', props);
    },
  };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({
  useWallet: () => ({ status: mockStatus, refreshBalance: async () => {} }),
}));
jest.mock('@/lib/api', () => ({ getCanonicalBlocks: async () => [], getValidatorLabels: async () => ({}) }));
jest.mock('@/hooks/use-abfrage', () => ({ useAbfrage: () => false }));
jest.mock('@/components/LanguagePicker', () => () => null);
jest.mock('@/components/OfflineHinweis', () => () => null);
jest.mock('@/components/BindungsHinweis', () => () => null);
jest.mock('@/components/UpdateHinweis', () => () => null);
jest.mock('@/components/UmzugKarten', () => ({ UmzugHinweis: () => null }));
jest.mock('@/components/Lebensnachweis', () => ({ LebensnachweisHinweis: () => null }));
jest.mock('@/components/FaelschungssicherKarte', () => () => null);

import Home from '../../app/(tabs)/index';
import { terminSekunden, topfSumme, topfText } from '../format';

const GUT = {
  height: 7, total_humans: 2, total_supply: '2000.0000', index: 90, gini: 0.1, phase: 0,
  pool_ubi: '10.0000', pool_treasury: '0.0000', pool_validators: '20.5000', pool_lp: '3.0000',
  ubi_next_payout_secs: 3600,
};

const offen: any[] = [];
const laufen = (sekunden: number) => act(async () => { jest.advanceTimersByTime(sekunden * 1000); });
/** Zeichnet die Seite mit diesem Status und laesst die Uhr laufen. */
async function zeichne(status: any, sekunden = 2) {
  mockStatus = status;
  let r: any;
  await act(async () => { r = TestRenderer.create(<Home />); });
  offen.push(r);
  await laufen(sekunden);
  return r;
}
async function neuerStatus(r: any, status: any) {
  mockStatus = status;
  await act(async () => { r.update(<Home />); });
}
const texte = (r: any): string[] => r.root.findAllByType('Text').map((x: any) => [x.props.children].flat(5).join(''));
/** Der Text direkt nach der Beschriftung, bei um = -1 der direkt davor. */
const neben = (r: any, beschriftung: string, um = 1) => {
  const alle = texte(r);
  const i = alle.indexOf(beschriftung);
  expect(i).toBeGreaterThanOrEqual(0);
  return alle[i + um];
};
const uhr = (r: any) => neben(r, 'home.ubiNextPayout');
const summe = (r: any) => neben(r, 'home.metricCommunityPools', -1);
const balken = (r: any) => {
  const breiten = r.root.findAllByType('Verlauf').map((x: any) => [x.props.style].flat()[1]?.width).filter((b: any) => b !== undefined);
  expect(breiten).toHaveLength(1);
  return breiten[0];
};
/** Name der Karte je Topf; davor steht der Anteil, dahinter der Betrag. */
const KARTEN = {
  pool_ubi: 'home.poolUbiName', pool_treasury: 'home.poolTreasuryName',
  pool_validators: 'home.poolValidatorsName', pool_lp: 'home.poolLiquidityName',
} as const;
const TOEPFE = Object.keys(KARTEN) as (keyof typeof KARTEN)[];
const karte = (r: any, topf: keyof typeof KARTEN) => neben(r, KARTEN[topf], 2);

beforeEach(() => { jest.useFakeTimers(); mockBild = null; });
afterEach(() => {
  while (offen.length) act(() => offen.pop().unmount());
  jest.useRealTimers();
});

describe('Startseite: Toepfe', () => {
  it('alles lesbar: Betraege und Summe, auch 0', async () => {
    const r = await zeichne(GUT);
    for (const topf of TOEPFE) expect(karte(r, topf)).toBe(`${GUT[topf]} AEQ`);
    expect(neben(r, 'home.ubiPoolBalance')).toBe('10.0000 AEQ');
    expect(summe(r)).toBe('33.5000');
  });

  const unsinn: [string, unknown][] = [['null', null], ['undefined', undefined], ['Text', 'abc'], ['leer', ''], ['Objekt', {}], ['negativ', '-5.0000']];
  it.each(TOEPFE.flatMap((topf) => unsinn.map(([name, wert]) => [topf, name, wert] as const)))('%s ist %s: "—" bei ihm und bei der Summe', async (topf, _name, wert) => {
    const r = await zeichne({ ...GUT, [topf]: wert });
    for (const t of TOEPFE) expect(karte(r, t)).toBe(t === topf ? '—' : `${GUT[t]} AEQ`);
    expect(neben(r, 'home.ubiPoolBalance')).toBe(topf === 'pool_ubi' ? '—' : '10.0000 AEQ');
    expect(summe(r)).toBe('—');
  });

  it.each([0, 2])('noch kein Status, nach %d s: ueberall "—"', async (sekunden) => {
    const r = await zeichne(null, sekunden);
    for (const topf of TOEPFE) expect(karte(r, topf)).toBe('—');
    expect(neben(r, 'home.ubiPoolBalance')).toBe('—');
    expect([summe(r), uhr(r), balken(r)]).toEqual(['—', '—', '0.0%']);
  });
});

describe('Startseite: Auszahlungstermin', () => {
  it('lesbar: Uhr und Balken', async () => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: 43202 });
    expect([uhr(r), balken(r)]).toEqual(['12:00:00', '50.0%']);
  });

  it.each([null, undefined, 'abc', '', '60', {}, NaN, Infinity, -1, 1e9])('Termin %p: "—" und leerer Balken', async (termin) => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: termin });
    expect([uhr(r), balken(r)]).toEqual(['—', '0.0%']);
  });

  it('faellt der Termin aus, laeuft die Uhr weiter, aber nicht ueber ihn hinaus', async () => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: 10 });
    await neuerStatus(r, { ...GUT, ubi_next_payout_secs: null });
    await laufen(2);
    expect(uhr(r)).toBe('00:00:06');
    await laufen(60);
    expect([uhr(r), balken(r)]).toEqual(['—', '0.0%']);
    await neuerStatus(r, { ...GUT, ubi_next_payout_secs: 86400 });
    expect([uhr(r), balken(r)]).toEqual(['24:00:00', '0.0%']);
  });

  it('der Knoten nennt 0: die Auszahlung ist faellig, solange er antwortet', async () => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: 0 });
    for (let i = 0; i < 9; i++) {
      expect([uhr(r), balken(r)]).toEqual(['00:00:00', '100.0%']);
      await laufen(10);
      await neuerStatus(r, { ...GUT, ubi_next_payout_secs: 0 });
    }
    expect([uhr(r), balken(r)]).toEqual(['00:00:00', '100.0%']);
  });

  it('antwortet der Knoten nicht mehr, steht nach Ablauf und 60 s "—"', async () => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: 5 }, 5);
    expect([uhr(r), balken(r)]).toEqual(['00:00:00', '100.0%']);
    await laufen(59);
    expect([uhr(r), balken(r)]).toEqual(['00:00:00', '100.0%']);
    await laufen(1);
    expect([uhr(r), balken(r)]).toEqual(['—', '0.0%']);
    await laufen(600);
    expect([uhr(r), balken(r)]).toEqual(['—', '0.0%']);
  });

  it('nach "—" kommt ein Termin: kein Bild mit vollem Balken dazwischen', async () => {
    const r = await zeichne({ ...GUT, ubi_next_payout_secs: 1 });
    await neuerStatus(r, { ...GUT, ubi_next_payout_secs: null });
    expect([uhr(r), balken(r)]).toEqual(['—', '0.0%']);
    const bilder: string[] = [];
    mockBild = (breite) => bilder.push(breite);
    await neuerStatus(r, { ...GUT, ubi_next_payout_secs: 86400 });
    expect(uhr(r)).toBe('24:00:00');
    expect(bilder.length).toBeGreaterThan(0);
    expect(new Set(bilder)).toEqual(new Set(['0.0%']));
  });
});

describe('Werte aus /api/status', () => {
  it('topfSumme und topfText nehmen nur Betraege', () => {
    expect(topfSumme(['1.5', '2', '0.0000'])).toBe(3.5);
    const grenze = `${'9'.repeat(15)}.${'1'.repeat(18)}`;
    expect(['0.0000', '2', grenze].map(topfText)).toEqual(['0.0000 AEQ', '2 AEQ', `${grenze} AEQ`]);
    for (const kaputt of [null, undefined, '', ' ', 'abc', '1,5', '1.5x', ' 1', '0x10', '1e3', '-1', 2, 1e-7, NaN, 'Infinity', '9'.repeat(16), `1.${'1'.repeat(19)}`, '1.', {}, [], ['1'], true]) {
      expect([kaputt, topfSumme(['1.5', kaputt]), topfText(kaputt)]).toEqual([kaputt, null, '—']);
    }
  });

  it('terminSekunden: 0 bis eine Woche', () => {
    expect([0, 3600, 604800].map(terminSekunden)).toEqual([0, 3600, 604800]);
    expect([-1, 604801, NaN, Infinity, '60', null, undefined, {}].map(terminSekunden)).toEqual(Array(8).fill(null));
  });
});
