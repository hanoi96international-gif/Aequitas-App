/**
 * Startseite: Kann der Knoten einen Topf oder den Auszahlungstermin gerade
 * nicht lesen, schickt er null (Nr. 161 im Haupt-Repo). Die Seite zeigt dann
 * "—", nie 0 und nie eine Summe, in der ein Topf fehlt.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockStatus: any = null;

jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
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
import { topfSumme } from '../format';

const GUT = {
  height: 7, total_humans: 2, total_supply: '2000.0000', index: 90, gini: 0.1, phase: 0,
  pool_ubi: '10.0000', pool_treasury: '0.0000', pool_validators: '20.5000', pool_lp: '3.0000',
  ubi_next_payout_secs: 3600,
};

const offen: any[] = [];
const gezeigt = (r: any): string[] => r.root.findAllByType('Text').map((x: any) => [x.props.children].flat(5).join(''));
/** Zeichnet die Seite mit diesem Status und laesst die Uhr zwei Sekunden laufen. */
async function texte(status: any): Promise<string[]> {
  mockStatus = status;
  let r: any;
  await act(async () => { r = TestRenderer.create(<Home />); });
  offen.push(r);
  await act(async () => { jest.advanceTimersByTime(2000); });
  return gezeigt(r);
}
/** Der Text direkt nach der Beschriftung, bei um = -1 der direkt davor. */
const neben = (alle: string[], beschriftung: string, um = 1) => {
  const i = alle.indexOf(beschriftung);
  expect(i).toBeGreaterThanOrEqual(0);
  return alle[i + um];
};
const summe = (alle: string[]) => neben(alle, 'home.metricCommunityPools', -1);
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  while (offen.length) act(() => offen.pop().unmount());
  jest.useRealTimers();
});

describe('Startseite: Toepfe und Termin', () => {
  it('alles lesbar: Betraege, Summe und Termin', async () => {
    const alle = await texte(GUT);
    expect(neben(alle, 'home.ubiPoolBalance')).toBe('10.0000 AEQ');
    expect(neben(alle, 'home.ubiNextPayout')).toBe('00:59:58');
    expect(summe(alle)).toBe('33.5000');
    expect(alle).toContain('20.5000 AEQ');
  });

  it.each(['pool_ubi', 'pool_treasury', 'pool_validators', 'pool_lp'])('%s nicht lesbar: keine Summe, kein 0', async (topf) => {
    const alle = await texte({ ...GUT, [topf]: null });
    expect(summe(alle)).toBe('—');
    expect(alle).not.toContain('null AEQ');
  });

  it('Topf des Grundeinkommens nicht lesbar: "—"', async () => {
    expect(neben(await texte({ ...GUT, pool_ubi: null }), 'home.ubiPoolBalance')).toBe('—');
  });

  it.each([[null], [undefined]])('Termin %s: "—" statt 00:00:00', async (termin) => {
    const alle = await texte({ ...GUT, ubi_next_payout_secs: termin });
    expect(neben(alle, 'home.ubiNextPayout')).toBe('—');
    expect(alle).not.toContain('00:00:00');
  });

  it('noch kein Status: nirgends eine 0', async () => {
    const alle = await texte(null);
    expect(neben(alle, 'home.ubiNextPayout')).toBe('—');
    expect(summe(alle)).toBe('—');
    expect(alle).not.toContain('0.0000');
  });

  it('der Termin faellt aus: die Uhr laeuft vom letzten bekannten weiter', async () => {
    await texte(GUT);
    const r = offen[0];
    mockStatus = { ...GUT, ubi_next_payout_secs: null };
    await act(async () => { r.update(<Home />); });
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(neben(gezeigt(r), 'home.ubiNextPayout')).toBe('00:59:56');
  });
});

describe('topfSumme', () => {
  it('zaehlt nur vollstaendige, endliche Angaben', () => {
    expect(topfSumme(['1.5', 2, '0.0000'])).toBe(3.5);
    for (const kaputt of [null, undefined, '', ' ', 'abc', '1,5', '1.5x', NaN, Infinity, 'Infinity', {}, [], true]) {
      expect(topfSumme(['1.5', kaputt])).toBeNull();
    }
  });
});
