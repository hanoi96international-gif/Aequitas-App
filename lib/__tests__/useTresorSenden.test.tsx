/**
 * hooks/use-tresor-senden.ts: Das offene Senden wird erst freigegeben
 * (erledigt()), nachdem zeigen das Ergebnis bekommen hat, nie vorher. Wirft
 * zeigen, ruft senden es noch einmal mit 'unklar' und gibt nichts frei; wirft
 * es auch dann, endet senden trotzdem ohne Fehler. Die Tresor-Seite und der
 * Wallet-Tab verlassen sich darauf.
 */
import React from 'react';
import { AppState } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockSenden = jest.fn();
jest.mock('expo-router', () => ({
  useFocusEffect: (cb: () => void | (() => void)) => require('react').useEffect(() => cb(), [cb]),
}));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/tresor', () => ({ ausTresorSenden: (...a: unknown[]) => mockSenden(...a) }));

import { useTresorSenden, type TresorSendenErgebnis } from '../../hooks/use-tresor-senden';

Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'active' });
(AppState as any).addEventListener = () => ({ remove: () => undefined });

const AN = '0x' + 'ab'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);

// Rendert eine Seite mit dem Hook und gibt sein senden zurueck.
async function hook() {
  let senden!: ReturnType<typeof useTresorSenden>['senden'];
  function Seite() {
    senden = useTresorSenden().senden;
    return null;
  }
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Seite />);
  });
  return { senden, r };
}

const art = (e: TresorSendenErgebnis) => (e === 'unklar' ? 'unklar' : e.ok ? 'ok' : String(e.meldung));

describe('useTresorSenden', () => {
  afterEach(() => mockSenden.mockReset());

  it.each([
    [{ ok: true, txHash: '0x' + '33'.repeat(32) }, 'ok'],
    [{ ok: false, meldung: 'offen_gebucht' }, 'offen_gebucht'],
    [{ ok: false, meldung: 'offen_unklar' }, 'offen_unklar'],
  ])('erst zeigen, dann erledigt(): %j', async (ergebnis, name) => {
    const reihe: string[] = [];
    mockSenden.mockResolvedValue({ ...ergebnis, erledigt: jest.fn(async () => void reihe.push('erledigt')) });
    const { senden, r } = await hook();
    await act(async () => {
      await senden(AN, 1n, TRESOR, (e) => void reihe.push('zeigen:' + art(e)));
    });
    expect(reihe).toEqual(['zeigen:' + name, 'erledigt']);
    expect(mockSenden.mock.calls[0][2].von).toBe(TRESOR);
    act(() => r.unmount());
  });

  it('Missbrauch: wirft zeigen, kommt "unklar" und erledigt() nie', async () => {
    const erledigt = jest.fn(async () => undefined);
    mockSenden.mockResolvedValue({ ok: true, txHash: '0x' + '33'.repeat(32), erledigt });
    const { senden, r } = await hook();
    const gezeigt: string[] = [];
    await act(async () => {
      await senden(AN, 1n, TRESOR, (e) => {
        gezeigt.push(art(e));
        if (e !== 'unklar') throw new Error('Anzeige kaputt');
      });
    });
    expect(gezeigt).toEqual(['ok', 'unklar']);
    expect(erledigt).not.toHaveBeenCalled();
    act(() => r.unmount());
  });

  it('wirft zeigen auch mit "unklar", endet senden ohne Fehler und gibt nichts frei', async () => {
    const erledigt = jest.fn(async () => undefined);
    mockSenden.mockResolvedValue({ ok: true, txHash: '0x' + '33'.repeat(32), erledigt });
    const { senden, r } = await hook();
    const zeigen = jest.fn(() => {
      throw new Error('Anzeige kaputt');
    });
    let fehler: unknown = 'keiner';
    await act(async () => {
      await senden(AN, 1n, TRESOR, zeigen).catch((e) => (fehler = e));
    });
    expect(fehler).toBe('keiner');
    expect(zeigen).toHaveBeenCalledTimes(2);
    expect(erledigt).not.toHaveBeenCalled();
    act(() => r.unmount());
  });
});
