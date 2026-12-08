// Eintraege am Geraet (lib/geraetSpeicher.ts): auf iOS unter neuem Namen mit
// WHEN_UNLOCKED_THIS_DEVICE_ONLY; alte Eintraege ziehen um, ohne dass ein
// Abbruch oder ein gleichzeitiger Zugriff einen Wert verliert. Auf Android
// bleibt der alte Name.
//
// Die Ablage verhaelt sich wie expo-secure-store auf iOS: Ein vorhandener
// Eintrag behaelt beim Schreiben seine Zugriffsklasse, nur der Wert aendert
// sich. Darum der neue Name.
jest.mock('expo-secure-store', () => {
  const ablage = new Map<string, { wert: string; opt: unknown }>();
  return {
    __ablage: ablage,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'nur-dieses-geraet',
    getItemAsync: jest.fn(async (k: string) => ablage.get(k)?.wert ?? null),
    setItemAsync: jest.fn(async (k: string, wert: string, opt?: unknown) => {
      const da = ablage.get(k);
      ablage.set(k, { wert, opt: da ? da.opt : opt });
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      ablage.delete(k);
    }),
  };
});

import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { NEU_ENDUNG, geraetLesen, geraetLoeschen, geraetSchreiben, geraetUmziehen } from '../geraetSpeicher';

const ablage = (SecureStore as unknown as { __ablage: Map<string, { wert: string; opt: unknown }> }).__ablage;
const NUR = { keychainAccessible: 'nur-dieses-geraet' };
const N = 'aequitas_probe_v1';
const NEU = N + NEU_ENDUNG;
const alt = (wert: string) => ({ wert, opt: undefined });

beforeEach(() => {
  ablage.clear();
  jest.clearAllMocks();
});

describe('iOS', () => {
  it('laeuft in Jest als iOS', () => {
    expect(Platform.OS).toBe('ios');
  });

  it('schreibt nur unter dem neuen Namen, nur am Geraet, und loescht den alten', async () => {
    ablage.set(N, alt('frueher'));
    await geraetSchreiben(N, 'jetzt');
    expect([...ablage]).toEqual([[NEU, { wert: 'jetzt', opt: NUR }]]);
    expect(await geraetLesen(N)).toBe('jetzt');
  });

  it('zieht einen alten Eintrag beim Lesen um', async () => {
    ablage.set(N, alt('0xabc'));
    expect(await geraetLesen(N)).toBe('0xabc');
    expect([...ablage]).toEqual([[NEU, { wert: '0xabc', opt: NUR }]]);
    expect(await geraetLesen(N)).toBe('0xabc');
  });

  it('ohne Eintrag: null, und nichts wird angelegt', async () => {
    expect(await geraetLesen(N)).toBeNull();
    expect(ablage.size).toBe(0);
  });

  it('scheitert der Umzug, bleibt der Wert lesbar; das naechste Lesen zieht um', async () => {
    ablage.set(N, alt('w'));
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund'));
    expect(await geraetLesen(N)).toBe('w');
    expect([...ablage]).toEqual([[N, alt('w')]]);
    expect(await geraetLesen(N)).toBe('w');
    expect([...ablage]).toEqual([[NEU, { wert: 'w', opt: NUR }]]);
  });

  it('Abbruch zwischen den Schritten: der Wert unter dem alten Namen gilt und zieht um', async () => {
    ablage.set(N, alt('frueher'));
    ablage.set(NEU, { wert: 'halb', opt: NUR });
    expect(await geraetLesen(N)).toBe('frueher');
    expect([...ablage]).toEqual([[NEU, { wert: 'frueher', opt: NUR }]]);
  });

  it('scheitert beim Schreiben das Loeschen des alten Namens, meldet es den Fehler, und der fruehere Wert gilt', async () => {
    ablage.set(N, alt('frueher'));
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund'));
    await expect(geraetSchreiben(N, 'jetzt')).rejects.toThrow('Schluesselbund');
    expect(await geraetLesen(N)).toBe('frueher');
  });

  it('ein gleichzeitiges Schreiben geht beim Umzug nicht verloren', async () => {
    ablage.set(N, alt('frueher'));
    const lesen = geraetLesen(N);
    const schreiben = geraetSchreiben(N, 'neu');
    expect(await lesen).toBe('frueher');
    await schreiben;
    expect([...ablage]).toEqual([[NEU, { wert: 'neu', opt: NUR }]]);
  });

  it('ein Fehler haelt spaetere Zugriffe auf denselben Namen nicht auf', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('gesperrt'));
    await expect(geraetLesen(N)).rejects.toThrow('gesperrt');
    await geraetSchreiben(N, 'x');
    expect(await geraetLesen(N)).toBe('x');
  });

  it('loescht beide Namen', async () => {
    ablage.set(N, alt('a'));
    ablage.set(NEU, { wert: 'b', opt: NUR });
    await geraetLoeschen(N);
    expect(ablage.size).toBe(0);
  });

  it('geraetUmziehen zieht um, wirft nie und laesst einen gescheiterten Eintrag fuer das naechste Mal stehen', async () => {
    ablage.set('a', alt('1'));
    ablage.set('b', alt('2'));
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('gesperrt'));
    await expect(geraetUmziehen(['a', 'b', 'c'])).resolves.toBeUndefined();
    expect([...ablage]).toEqual([
      ['a', alt('1')],
      ['b' + NEU_ENDUNG, { wert: '2', opt: NUR }],
    ]);
    await geraetUmziehen(['a']);
    expect(ablage.get('a' + NEU_ENDUNG)).toEqual({ wert: '1', opt: NUR });
    expect(ablage.has('a')).toBe(false);
  });
});

describe('Android', () => {
  let os: { restore: () => void } | undefined;
  beforeEach(() => {
    os = jest.replaceProperty(Platform, 'OS', 'android');
  });
  afterEach(() => os?.restore());

  it('behaelt den alten Namen, ohne Umzug und ohne zweiten Eintrag', async () => {
    ablage.set(N, alt('frueher'));
    expect(await geraetLesen(N)).toBe('frueher');
    await geraetUmziehen([N]);
    await geraetSchreiben(N, 'jetzt');
    expect([...ablage]).toEqual([[N, alt('jetzt')]]);
    await geraetLoeschen(N);
    expect(ablage.size).toBe(0);
    const namen = [
      ...(SecureStore.getItemAsync as jest.Mock).mock.calls,
      ...(SecureStore.setItemAsync as jest.Mock).mock.calls,
      ...(SecureStore.deleteItemAsync as jest.Mock).mock.calls,
    ].map((c) => c[0]);
    expect(namen.every((n) => n === N)).toBe(true);
  });
});
