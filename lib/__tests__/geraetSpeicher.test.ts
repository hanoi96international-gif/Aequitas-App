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

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { NEU_ENDUNG, geraetLesen, geraetLoeschen, geraetSchreiben, geraetSolange, geraetUmziehen, SCHRITT_FRIST_MS } from '../geraetSpeicher';
import { starteTakt } from '../abfrageTakt';

const ablage = (SecureStore as unknown as { __ablage: Map<string, { wert: string; opt: unknown }> }).__ablage;
const NUR = { keychainAccessible: 'nur-dieses-geraet' };
const N = 'aequitas_probe_v1';
const NEU = N + NEU_ENDUNG;
const alt = (wert: string) => ({ wert, opt: undefined });
// Wie iOS, wenn SecItemDelete scheitert: kein Fehler, der Eintrag bleibt.
const loeschtStill = () => (SecureStore.deleteItemAsync as jest.Mock).mockImplementationOnce(async () => undefined);
const loeschtWirklich = () =>
  (SecureStore.deleteItemAsync as jest.Mock).mockImplementationOnce(async (k: string) => {
    ablage.delete(k);
  });

beforeEach(() => {
  ablage.clear();
  jest.clearAllMocks();
});

describe.each(['ios', 'android'] as const)('geraetSolange (%s)', (os) => {
  const vorher = Platform.OS;
  beforeAll(() => {
    (Platform as { OS: string }).OS = os;
  });
  afterAll(() => {
    (Platform as { OS: string }).OS = vorher;
  });

  it('fuehrt den Schritt nur aus, wenn der Eintrag genau den Wert hat', async () => {
    const schritt = jest.fn(async () => {});
    await geraetSolange(N, 'a', schritt);
    await geraetSchreiben(N, 'b');
    await geraetSolange(N, 'a', schritt);
    expect(schritt).not.toHaveBeenCalled();
    await geraetSolange(N, 'b', schritt);
    expect(schritt).toHaveBeenCalledTimes(1);
  });

  it('Missbrauch: Loeschen und Schreiben warten, bis der Schritt fertig ist', async () => {
    await geraetSchreiben(N, 'a');
    const folge: string[] = [];
    let weiter = () => {};
    const solange = geraetSolange(N, 'a', async () => {
      folge.push('beginnt');
      await new Promise<void>((f) => (weiter = f));
      folge.push('fertig');
    });
    const weg = geraetLoeschen(N).then(() => folge.push('geloescht'));
    const neu = geraetSchreiben(N, 'c').then(() => folge.push('geschrieben'));
    await new Promise((f) => setTimeout(f, 10));
    expect(folge).toEqual(['beginnt']);
    weiter();
    await Promise.all([solange, weg, neu]);
    expect(folge).toEqual(['beginnt', 'fertig', 'geloescht', 'geschrieben']);
    expect(await geraetLesen(N)).toBe('c');
  });

  it('scheitert der Schritt, kommt der Fehler an und der naechste Zugriff laeuft', async () => {
    await geraetSchreiben(N, 'a');
    await expect(geraetSolange(N, 'a', async () => Promise.reject(new Error('kaputt')))).rejects.toThrow('kaputt');
    expect(await geraetLesen(N)).toBe('a');
  });

  describe('mit Frist', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('Missbrauch: ein Schritt, der nie antwortet, haelt den Eintrag nur bis zur Frist fest', async () => {
      // Eigener Name: Hielte der Schritt den Eintrag doch fest, scheiterte nur dieser Test.
      const name = `${N}_frist_${os}`;
      await geraetSchreiben(name, 'a');
      const folge: string[] = [];
      void geraetSolange(name, 'a', () => new Promise<void>(() => {})).catch((e: Error) => folge.push(e.message));
      void geraetLoeschen(name).then(() => folge.push('geloescht'));
      void geraetLesen(name).then((w) => folge.push(`gelesen ${w}`));
      await jest.advanceTimersByTimeAsync(SCHRITT_FRIST_MS - 1);
      expect(folge).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(folge).toEqual(['Schritt am Geraetespeicher: Frist', 'geloescht', 'gelesen null']);
    });

    it('nach einem fertigen oder gescheiterten Schritt laeuft keine Uhr weiter', async () => {
      await geraetSchreiben(N, 'a');
      await geraetSolange(N, 'a', async () => {});
      expect(jest.getTimerCount()).toBe(0);
      await geraetSolange(N, 'a', async () => Promise.reject(new Error('kaputt'))).catch(() => {});
      expect(jest.getTimerCount()).toBe(0);
    });
  });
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

  it('wirft beim Schreiben das Loeschen des alten Namens, meldet es den Fehler, und der fruehere Wert gilt', async () => {
    ablage.set(N, alt('frueher'));
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund'));
    await expect(geraetSchreiben(N, 'jetzt')).rejects.toThrow('Schluesselbund');
    expect(await geraetLesen(N)).toBe('frueher');
  });

  it('loescht iOS den alten Namen beim Schreiben still nicht, meldet das Schreiben den Fehler, und der fruehere Wert gilt', async () => {
    ablage.set(N, alt('frueher'));
    loeschtStill();
    await expect(geraetSchreiben(N, 'jetzt')).rejects.toThrow(`${N} nicht geloescht`);
    expect(await geraetLesen(N)).toBe('frueher');
    expect([...ablage]).toEqual([[NEU, { wert: 'frueher', opt: NUR }]]);
  });

  it('loescht iOS still nicht, meldet geraetLoeschen den Fehler, unter dem alten wie unter dem neuen Namen', async () => {
    ablage.set(N, alt('a'));
    loeschtStill();
    await expect(geraetLoeschen(N)).rejects.toThrow(`${N} nicht geloescht`);
    expect(await geraetLesen(N)).toBe('a');

    loeschtWirklich();
    loeschtStill();
    await expect(geraetLoeschen(N)).rejects.toThrow(`${NEU} nicht geloescht`);
    expect(await geraetLesen(N)).toBe('a');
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

  it('im Takt der Abfragen (lib/abfrageTakt.ts) staut ein haengender Zugriff keine weiteren', async () => {
    jest.useFakeTimers();
    try {
      // Eigener Name: der haengende Zugriff bleibt in der Kette dieses Namens.
      (SecureStore.getItemAsync as jest.Mock).mockImplementationOnce(() => new Promise(() => undefined));
      const takt = starteTakt(() => geraetLesen('haengt'), 3000);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(1);
      takt.beenden();
    } finally {
      jest.useRealTimers();
    }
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

  it('Loeschen: kein Nachsehen, ein Fehler des Loeschens kommt durch', async () => {
    ablage.set(N, alt('a'));
    await geraetLoeschen(N);
    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Could not delete'));
    await expect(geraetLoeschen(N)).rejects.toThrow('Could not delete');
  });
});

// Der Identitaets-Tab liest seine Eintraege nur im Takt von useAbfrage. Die
// Pruefung liest die Quelle mit dem TypeScript-Parser; ein Kommentar ist dort
// kein Code. Sie meldet: useAbfrage mit merkerLesen nicht genau einmal;
// merkerLesen an einer anderen Stelle als im ersten Argument von useAbfrage;
// einen Zeitgeber (setInterval, setTimeout), der den Schluesselbund liest. Ein
// Zeitgeber ohne Schluesselbund bleibt erlaubt. Sie faengt den naheliegenden
// Rueckfall, nicht jede Umgehung: Ein Zeitgeber unter anderem Namen oder ein
// Leser in einer Hilfsfunktion fallen ihr nicht auf. Den Stau verhindert der
// Takt selbst (lib/abfrageTakt.ts).
const LESER = ['merkerLesen', 'storedBioHash', 'nachgezogenAt', 'geloeschtAt'];

function taktVerstoesse(quelle: string): string[] {
  const datei = ts.createSourceFile('identity.tsx', quelle, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const funde: string[] = [];
  let abfragen = 0;
  const gerufen = (k: ts.Node): string | undefined =>
    !ts.isCallExpression(k) ? undefined
    : ts.isIdentifier(k.expression) ? k.expression.text
    : ts.isPropertyAccessExpression(k.expression) ? k.expression.name.text
    : undefined;
  const nennt = (k: ts.Node, namen: string[]): boolean =>
    (ts.isIdentifier(k) && namen.includes(k.text)) || ts.forEachChild(k, (c) => nennt(c, namen) || undefined) === true;
  const besuche = (k: ts.Node): void => {
    if (ts.isCallExpression(k) && gerufen(k) === 'useAbfrage' && k.arguments.length > 0 && nennt(k.arguments[0], ['merkerLesen'])) {
      abfragen++;
    }
    if (ts.isCallExpression(k) && ['setInterval', 'setTimeout'].includes(gerufen(k) ?? '') && k.arguments.some((a) => nennt(a, LESER))) {
      funde.push(`Zeitgeber liest den Schluesselbund: ${k.getText()}`);
    }
    if (ts.isIdentifier(k) && k.text === 'merkerLesen' && !(ts.isVariableDeclaration(k.parent) && k.parent.name === k)) {
      let p: ts.Node = k;
      while (p.parent && !(gerufen(p.parent) === 'useAbfrage' && (p.parent as ts.CallExpression).arguments[0] === p)) p = p.parent;
      if (!p.parent) funde.push(`merkerLesen ausserhalb von useAbfrage: ${k.parent.getText()}`);
    }
    ts.forEachChild(k, besuche);
  };
  besuche(datei);
  if (abfragen !== 1) funde.push(`useAbfrage mit merkerLesen: ${abfragen}-mal statt einmal`);
  return funde;
}

describe('Takt im Identitaets-Tab', () => {
  const GUT = 'const merkerLesen = useCallback(async () => { await storedBioHash(); }, []);\n' +
    "useAbfrage(status === 'da' ? merkerLesen : null, 3000);\n";

  it('die Pruefung zaehlt nur Code, keinen Kommentar', () => {
    expect(taktVerstoesse(GUT)).toEqual([]);
    expect(taktVerstoesse(GUT.replace('useAbfrage(', '// useAbfrage('))).toHaveLength(1);
    expect(taktVerstoesse(GUT.replace('useAbfrage(', '/* useAbfrage(').replace('3000);', '3000); */'))).toHaveLength(1);
    expect(taktVerstoesse(GUT.replace('merkerLesen :', 'null :'))).toHaveLength(1);
  });

  it('die Pruefung meldet Zeitgeber und andere Aufrufe, die den Schluesselbund lesen', () => {
    expect(taktVerstoesse(GUT + 'setInterval(() => { void merkerLesen(); }, 3000);')).toHaveLength(2);
    expect(taktVerstoesse(GUT + 'setTimeout(function los() { storedBioHash().then(setB); }, 3000);')).toHaveLength(1);
    expect(taktVerstoesse(GUT + 'globalThis.setInterval(() => geloeschtAt(), 3000);')).toHaveLength(1);
    expect(taktVerstoesse(GUT + 'useEffect(() => { void merkerLesen(); }, [merkerLesen]);')).toHaveLength(2);
    expect(taktVerstoesse(GUT + 'useAbfrage(merkerLesen, 1000);')).toHaveLength(1);
  });

  it('die Pruefung laesst einen Zeitgeber ohne Schluesselbund zu', () => {
    expect(taktVerstoesse(GUT + 'const u = setInterval(() => setUhr(Date.now()), 1000);')).toEqual([]);
  });

  it('der Bildschirm liest seine Eintraege nur ueber useAbfrage', () => {
    const quelle = fs.readFileSync(path.join(__dirname, '..', '..', 'app', '(tabs)', 'identity.tsx'), 'utf8');
    expect(taktVerstoesse(quelle)).toEqual([]);
  });
});
