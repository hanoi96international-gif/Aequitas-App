/**
 * Die geheimen Schluessel des Quantengelds im sicheren Speicher
 * (sicherSpeicher in lib/quantenSInhaberin.ts): der der Inhaberin und der der
 * Annahmestelle (OFFEN Nr. 134). Sie liegen ohne Biometrie-Pflicht unter dem
 * neuen Namen (Name + OHNE_PFLICHT), gelesen nur nach der Geraetesperre.
 * Schluessel unter dem alten Namen (mit Pflicht) ziehen beim Lesen um.
 *
 * expo-secure-store 15.0.8 wertet requireAuthentication beim Lesen nicht aus.
 * Der Ersatz unten bildet beide Plattformen nach (mockZustand.plattform):
 * - iOS: je Name ein Eintrag mit und einer ohne Pflicht. getItemAsync sucht
 *   zuerst den ohne Pflicht und gibt ihn ohne Frage heraus, dann den mit
 *   Pflicht (mit Frage). setItemAsync legt unter dem Ziel an und loescht dann
 *   den anderen; gibt es das Ziel schon, aendert es nur das Ziel.
 *   deleteItemAsync loescht beide und meldet keinen Fehler, auch dann nicht,
 *   wenn es scheitert (mockKlemmt).
 * - Android: je Name ein Eintrag; die Pflicht steht im Eintrag. setItemAsync
 *   ersetzt ihn, deleteItemAsync loescht ihn.
 * Kann das Geraet gerade keine Biometrie, scheitert die Frage. Ein Name in
 * mockUngueltig steht fuer Eintraege mit Pflicht, die das Geraet nach einer
 * Aenderung der Biometrie ungueltig gemacht hat: Das Lesen gibt ohne Frage
 * null, der Eintrag bleibt liegen.
 */
type Plattform = 'ios' | 'android';
const mockMit = new Map<string, string>();
const mockOhne = new Map<string, string>();
const mockAndroid = new Map<string, { wert: string; pflicht: boolean }>();
// Was geschah, in der Reihenfolge: 'sperre' (Abfrage der Geraetesperre),
// 'frage:<Name>' (das Lesen fragte nach der Biometrie), 'lesen:<Name>',
// 'setzen:<Name>', 'loeschen:<Name>'.
const mockLog: string[] = [];
const mockKlemmt = new Set<string>();
const mockUngueltig = new Set<string>();
// Namen, deren Lesen mit einem Fehler des Speichers scheitert.
const mockLeseFehler = new Set<string>();
// Namen, unter denen setItemAsync wirft, und solche, unter denen es still nichts ablegt.
const mockSetzenWirft = new Set<string>();
const mockSetzenVerliert = new Set<string>();
const mockZustand = { plattform: 'ios' as Plattform, kannBio: false, sperreOk: true, abbruchBeiFrage: false };
// Haltepunkt: Das naechste Lesen dieses Namens haelt an, nachdem es den Wert
// gelesen hat, bis warten erfuellt ist (einmalig). So liest ein Umzug den
// alten Eintrag, und ein anderer Zugriff kann dazwischen laufen.
const mockHalt: { name: string; warten: Promise<void> | null } = { name: '', warten: null };

function mockFrage(k: string): void {
  mockLog.push('frage:' + k);
  if (!mockZustand.kannBio) throw new Error('Biometrie nicht verfuegbar');
  if (mockZustand.abbruchBeiFrage) throw new Error('User canceled the authentication');
}

jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => mockZustand.kannBio),
  getItemAsync: jest.fn(async (k: string) => {
    mockLog.push('lesen:' + k);
    if (mockLeseFehler.has(k)) throw new Error('Schluesselbund nicht lesbar');
    const wert = ((): string | null | undefined => {
      if (mockZustand.plattform === 'android') {
        const e = mockAndroid.get(k);
        if (!e) return null;
        if (!e.pflicht) return e.wert;
        if (mockUngueltig.has(k)) return null;
        mockFrage(k);
        return e.wert;
      }
      if (mockOhne.has(k)) return mockOhne.get(k);
      if (!mockMit.has(k) || mockUngueltig.has(k)) return null;
      mockFrage(k);
      return mockMit.get(k);
    })();
    if (mockHalt.warten && mockHalt.name === k) {
      const warten = mockHalt.warten;
      mockHalt.warten = null;
      mockLog.push('halt:' + k);
      await warten;
    }
    return wert;
  }),
  setItemAsync: jest.fn(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
    if (mockSetzenWirft.has(k)) throw new Error('Schluesselbund voll');
    mockLog.push('setzen:' + k);
    if (mockSetzenVerliert.has(k)) return;
    const pflicht = o?.requireAuthentication === true;
    if (mockZustand.plattform === 'android') {
      mockAndroid.set(k, { wert: v, pflicht });
      return;
    }
    const [ziel, anderer] = pflicht ? [mockMit, mockOhne] : [mockOhne, mockMit];
    const neu = !ziel.has(k);
    ziel.set(k, v);
    if (neu) anderer.delete(k);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockLog.push('loeschen:' + k);
    if (mockKlemmt.has(k)) return;
    mockAndroid.delete(k);
    mockMit.delete(k);
    mockOhne.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));

jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => {
    mockLog.push('sperre');
    return { success: mockZustand.sperreOk };
  }),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
  removeItem: jest.fn(async () => {}),
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(n).fill(0x42) }));
jest.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api', API_FALLBACKS: [] }));

import * as SecureStore from 'expo-secure-store';
import { BIO_MERK, OHNE_PFLICHT, SCHLUESSEL_WEG, schluesselLesen, sicherSpeicher, STELLE_SCHLUESSEL } from '../quantenSInhaberin';
import { stelleSchluesselHolen } from '../quantenSStelle';

const INHABERIN = 'aequitas.quantenS.inhaberin.schluessel';
const NAMEN = [INHABERIN, STELLE_SCHLUESSEL];
const FAELLE: [Plattform, string][] = (['ios', 'android'] as Plattform[]).flatMap((p) => NAMEN.map((n) => [p, n] as [Plattform, string]));
// Merker ueber geraetSpeicher: unter iOS (Platform.OS im Test) mit der Endung ".geraet".
const merk = (name: string) => name + BIO_MERK + '.geraet';
const neu = (name: string) => name + OHNE_PFLICHT;
const GEHEIM = '11'.repeat(32);
const ANDERS = '22'.repeat(32);

/** Einen Eintrag ablegen wie die Plattform (fuer den Ausgangszustand). */
function ablegen(name: string, wert: string, pflicht: boolean) {
  if (mockZustand.plattform === 'android') mockAndroid.set(name, { wert, pflicht });
  else (pflicht ? mockMit : mockOhne).set(name, wert);
}

/** Was unter dem Namen liegt, gleich ob lesbar: Wert und Pflicht, oder null. */
function liegt(name: string): { wert: string; pflicht: boolean } | null {
  if (mockZustand.plattform === 'android') return mockAndroid.get(name) ?? null;
  if (mockOhne.has(name)) return { wert: mockOhne.get(name)!, pflicht: false };
  if (mockMit.has(name)) return { wert: mockMit.get(name)!, pflicht: true };
  return null;
}

/** Ein Schluessel aus der Zeit mit Pflicht: unter dem alten Namen mit Pflicht, Merker "1" (ohne Pflicht, wie geraetSpeicher ihn ablegt). */
function alterSchluessel(name: string) {
  mockZustand.kannBio = true;
  ablegen(name, GEHEIM, true);
  ablegen(merk(name), '1', false);
}

/** Nur die Schritte an den beiden Namen des Schluessels und seinem Merker, und die Abfragen der Geraetesperre. */
function schritte(name: string): string[] {
  return mockLog.filter((e) => e === 'sperre' || [name, neu(name), merk(name)].some((n) => e.endsWith(':' + n)));
}

function nichtsVeraendert() {
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
}

beforeEach(() => {
  Object.assign(mockHalt, { name: '', warten: null });
  mockMit.clear();
  mockOhne.clear();
  mockAndroid.clear();
  mockLog.length = 0;
  mockKlemmt.clear();
  mockUngueltig.clear();
  mockLeseFehler.clear();
  mockSetzenWirft.clear();
  mockSetzenVerliert.clear();
  Object.assign(mockZustand, { plattform: 'ios', kannBio: false, sperreOk: true, abbruchBeiFrage: false });
  jest.clearAllMocks();
});

describe.each(FAELLE)('Lesen (%s) von %s', (plattform, name) => {
  beforeEach(() => {
    mockZustand.plattform = plattform;
  });

  it('Missbrauch: Geraetesperre abgelehnt: wirft und liest nichts, weder unter dem neuen noch unter dem alten Namen', async () => {
    ablegen(neu(name), GEHEIM, false);
    ablegen(name, ANDERS, true);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('Missbrauch: auch mit Biometrie und Merker fragt es zuerst die Geraetesperre', async () => {
    alterSchluessel(name);
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('neuer Name: nach der Geraetesperre, ohne Frage nach der Biometrie; nichts geaendert', async () => {
    ablegen(neu(name), GEHEIM, false);
    mockZustand.kannBio = true;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + neu(name)]);
    nichtsVeraendert();
  });

  it('kein Eintrag: null nach der Geraetesperre; nichts geaendert', async () => {
    await expect(sicherSpeicher().lesen(name)).resolves.toBeNull();
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + neu(name), 'lesen:' + name, 'lesen:' + merk(name)]);
    nichtsVeraendert();
  });

  it('Umzug: alter Eintrag mit Pflicht unter den neuen Namen ohne Pflicht, nachgelesen, dann alter Eintrag und Merker weg', async () => {
    alterSchluessel(name);
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual([
      'sperre',
      'lesen:' + neu(name),
      'lesen:' + name,
      'frage:' + name,
      'setzen:' + neu(name),
      'lesen:' + neu(name),
      'loeschen:' + merk(name),
      'lesen:' + merk(name),
      'loeschen:' + name,
    ]);
    // Das Loeschen des alten Namens laesst den neuen Eintrag stehen.
    expect(liegt(neu(name))).toEqual({ wert: GEHEIM, pflicht: false });
    expect(liegt(name)).toBeNull();
    expect(liegt(merk(name))).toBeNull();
    const [, , o] = (SecureStore.setItemAsync as jest.Mock).mock.calls.find(([k]) => k === neu(name))!;
    expect(o).toEqual({ keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
  });

  it('nach dem Umzug uebersteht der Schluessel eine Aenderung der Biometrie; ohne Umzug waere er weg', async () => {
    alterSchluessel(name);
    await sicherSpeicher().lesen(name);
    mockUngueltig.add(name);
    mockUngueltig.add(neu(name));
    mockLog.length = 0;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + neu(name)]);

    // Gegenprobe: derselbe Schluessel mit Pflicht, nicht umgezogen.
    const anderer = name === INHABERIN ? STELLE_SCHLUESSEL : INHABERIN;
    ablegen(anderer, GEHEIM, true);
    mockUngueltig.add(anderer);
    await expect(sicherSpeicher().lesen(anderer)).resolves.toBeNull();
  });

  it('Umzug ohne Biometrie: ein alter Eintrag ohne Pflicht zieht ebenso um, ohne Frage', async () => {
    ablegen(name, GEHEIM, false);
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).not.toContain('frage:' + name);
    expect(liegt(neu(name))).toEqual({ wert: GEHEIM, pflicht: false });
    expect(liegt(name)).toBeNull();
  });

  it('Missbrauch: bricht die Person die Frage des alten Eintrags ab, wirft es; nichts geschrieben oder geloescht', async () => {
    alterSchluessel(name);
    mockZustand.abbruchBeiFrage = true;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('canceled');
    nichtsVeraendert();
    expect(liegt(name)).toEqual({ wert: GEHEIM, pflicht: true });
    expect(liegt(merk(name))?.wert).toBe('1');
  });

  it('Missbrauch: scheitert das Ablegen unter dem neuen Namen, geht kein Schluessel verloren; das naechste Lesen zieht um', async () => {
    alterSchluessel(name);
    mockSetzenWirft.add(neu(name));
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(liegt(name)).toEqual({ wert: GEHEIM, pflicht: true });
    expect(liegt(merk(name))?.wert).toBe('1');
    expect(liegt(neu(name))).toBeNull();

    mockSetzenWirft.clear();
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(liegt(neu(name))).toEqual({ wert: GEHEIM, pflicht: false });
    expect(liegt(name)).toBeNull();
  });

  it('Missbrauch: legt das Geraet unter dem neuen Namen still nichts ab, bleibt der alte Eintrag (Nachlesen)', async () => {
    alterSchluessel(name);
    mockSetzenVerliert.add(neu(name));
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(liegt(name)).toEqual({ wert: GEHEIM, pflicht: true });
    expect(liegt(merk(name))?.wert).toBe('1');
  });

  it('Missbrauch: Abbruch zwischen Ablegen und Loeschen verliert keinen Schluessel; danach gilt der neue Eintrag', async () => {
    alterSchluessel(name);
    const echt = (SecureStore.deleteItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(async (k: string) => {
      if (k === merk(name)) throw new Error('App beendet');
      return echt(k);
    });
    try {
      await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    } finally {
      (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(echt);
    }
    expect(liegt(neu(name))).toEqual({ wert: GEHEIM, pflicht: false });
    expect(liegt(name)).toEqual({ wert: GEHEIM, pflicht: true });
    mockLog.length = 0;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + neu(name)]);
    // Loeschen entfernt beide.
    await sicherSpeicher().loeschen(name);
    expect(liegt(neu(name))).toBeNull();
    expect(liegt(name)).toBeNull();
  });
});

describe.each(FAELLE)('Schreiben (%s) von %s', (plattform, name) => {
  beforeEach(() => {
    mockZustand.plattform = plattform;
  });

  it('auch mit Biometrie: erst Merker und beide Namen weg (nachgelesen), dann unter dem neuen Namen ohne Pflicht', async () => {
    alterSchluessel(name);
    ablegen(neu(name), GEHEIM, false);
    mockLog.length = 0;
    await sicherSpeicher().schreiben(name, ANDERS, true);
    expect(liegt(neu(name))).toEqual({ wert: ANDERS, pflicht: false });
    expect(liegt(name)).toBeNull();
    expect(liegt(merk(name))).toBeNull();
    expect(schritte(name)).toEqual([
      'loeschen:' + merk(name),
      'lesen:' + merk(name),
      'loeschen:' + name,
      'lesen:' + name,
      'loeschen:' + neu(name),
      'lesen:' + neu(name),
      'setzen:' + neu(name),
    ]);
    const aufrufe = (SecureStore.setItemAsync as jest.Mock).mock.calls;
    expect(aufrufe).toEqual([[neu(name), ANDERS, { keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' }]]);
    expect(mockLog).not.toContain('setzen:' + merk(name));
  });

  it.each(['alt', 'neu'])('Missbrauch: scheitert das Loeschen unter dem %sen Namen still (iOS), wirft es und schreibt nichts', async (welcher) => {
    const klemmt = welcher === 'alt' ? name : neu(name);
    ablegen(klemmt, ANDERS, false);
    mockKlemmt.add(klemmt);
    const fehler = await sicherSpeicher().schreiben(name, GEHEIM, true).then(() => null, (e: unknown) => e);
    expect(String(fehler)).toContain('nicht geloescht');
    expect(String(fehler)).not.toContain(ANDERS);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(liegt(klemmt)?.wert).toBe(ANDERS);
  });

  it('Missbrauch: nicht geheim unter dem Namen eines Schluessels: wirft, schreibt nichts', async () => {
    await expect(sicherSpeicher().schreiben(name, GEHEIM, false)).rejects.toThrow('geheim nur unter den Namen');
    nichtsVeraendert();
  });
});

describe.each(FAELLE)('Loeschen (%s) von %s', (plattform, name) => {
  beforeEach(() => {
    mockZustand.plattform = plattform;
  });

  it('loescht Merker und beide Namen', async () => {
    alterSchluessel(name);
    ablegen(neu(name), GEHEIM, false);
    await sicherSpeicher().loeschen(name);
    expect(liegt(name)).toBeNull();
    expect(liegt(neu(name))).toBeNull();
    expect(liegt(merk(name))).toBeNull();
  });

  it('Missbrauch: scheitert das Loeschen still (iOS), wirft es; die Meldung nennt den Schluessel nicht', async () => {
    ablegen(neu(name), GEHEIM, false);
    mockKlemmt.add(neu(name));
    const fehler = await sicherSpeicher().loeschen(name).then(() => null, (e: unknown) => e);
    expect(String(fehler)).toContain('nicht geloescht');
    expect(String(fehler)).not.toContain(GEHEIM);
  });
});

describe('andere Namen', () => {
  const ANKER = 'aequitas.quantenS.inhaberin.anker';

  it('ohne Abfrage und ohne Pflicht, nur dieses Geraet, wie bisher', async () => {
    mockZustand.kannBio = true;
    await sicherSpeicher().schreiben(ANKER, 'wert', false);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(ANKER, 'wert', { keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
    await expect(sicherSpeicher().lesen(ANKER)).resolves.toBe('wert');
    await sicherSpeicher().loeschen(ANKER);
    expect(mockOhne.has(ANKER)).toBe(false);
    expect(mockLog).not.toContain('sperre');
  });

  it('Missbrauch (OFFEN Nr. 71): scheitert das Loeschen still (iOS), wirft es; der Eintrag bleibt, die Meldung nennt weder Namen noch Wert', async () => {
    await sicherSpeicher().schreiben(ANKER, 'wert', false);
    mockKlemmt.add(ANKER);
    const fehler = await sicherSpeicher().loeschen(ANKER).then(() => null, (e: unknown) => e);
    expect(String(fehler)).toContain('nicht geloescht');
    expect(String(fehler)).not.toContain(ANKER);
    expect(String(fehler)).not.toContain('wert');
    expect(mockOhne.get(ANKER)).toBe('wert');
    expect(mockLog).not.toContain('sperre');
  });

  it('Missbrauch: geheim unter einem anderen Namen: wirft, schreibt nichts', async () => {
    mockZustand.kannBio = true;
    await expect(sicherSpeicher().schreiben(ANKER, GEHEIM, true)).rejects.toThrow('geheim nur unter den Namen');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});

describe('Annahmestelle ohne eigene Wallet (stelleSchluesselHolen)', () => {
  const umgebung = () => ({ speicher: sicherSpeicher(), zufall: (n: number) => new Uint8Array(n).fill(0x33) }) as any;
  const keineWallet = { vorhanden: async () => false, entsperren: async () => { throw new Error('keine Wallet'); } };

  it('Missbrauch: Geraetesperre abgelehnt: wirft und legt keinen neuen Schluessel an', async () => {
    ablegen(neu(STELLE_SCHLUESSEL), GEHEIM, false);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).rejects.toThrow('Authentifizierung erforderlich');
    expect(liegt(neu(STELLE_SCHLUESSEL))?.wert).toBe(GEHEIM);
    nichtsVeraendert();
  });

  it('vorhandener Schluessel nach der Geraetesperre', async () => {
    ablegen(neu(STELLE_SCHLUESSEL), GEHEIM, false);
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).resolves.toEqual({ schluessel: GEHEIM, quelle: 'geraet' });
  });

  it('alter Schluessel mit Pflicht: derselbe, umgezogen; kein neuer', async () => {
    alterSchluessel(STELLE_SCHLUESSEL);
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).resolves.toEqual({ schluessel: GEHEIM, quelle: 'geraet' });
    expect(liegt(neu(STELLE_SCHLUESSEL))).toEqual({ wert: GEHEIM, pflicht: false });
  });

  it('ohne Schluessel: legt einen an, auch mit Biometrie ohne Pflicht und ohne Merker', async () => {
    mockZustand.kannBio = true;
    const r = await stelleSchluesselHolen(umgebung(), keineWallet);
    expect(r).toEqual({ schluessel: '33'.repeat(32), quelle: 'geraet' });
    expect(liegt(neu(STELLE_SCHLUESSEL))).toEqual({ wert: '33'.repeat(32), pflicht: false });
    expect(liegt(merk(STELLE_SCHLUESSEL))).toBeNull();
  });
});

describe.each(FAELLE)('Nr. 135: alter Schluessel ungueltig geworden (%s), %s', (plattform, name) => {
  beforeEach(() => {
    mockZustand.plattform = plattform;
    alterSchluessel(name);
    mockUngueltig.add(name);
  });

  it('Missbrauch: kein stilles null: SCHLUESSEL_WEG nach der Geraetesperre, nichts geschrieben oder geloescht', async () => {
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow(SCHLUESSEL_WEG);
    expect(mockLog[0]).toBe('sperre');
    nichtsVeraendert();
    expect(liegt(merk(name))?.wert).toBe('1');
  });

  it.each(['0', 'ja', ''])('Missbrauch: Merker mit dem Wert "%s" zaehlt ebenso', async (wert) => {
    ablegen(merk(name), wert, false);
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow(SCHLUESSEL_WEG);
    nichtsVeraendert();
  });

  it('Missbrauch: laesst sich der Merker nicht lesen, wirft es und gibt kein null', async () => {
    mockLeseFehler.add(merk(name));
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('nicht lesbar');
    nichtsVeraendert();
  });

  it('ohne Merker und ohne Eintrag bleibt es bei null (erste Nutzung)', async () => {
    mockOhne.clear();
    mockMit.clear();
    mockAndroid.clear();
    await expect(sicherSpeicher().lesen(name)).resolves.toBeNull();
  });
});

describe('Nr. 135: Annahmestelle und Inhaberin mit ungueltig gewordenem Schluessel', () => {
  const umgebung = () => ({ speicher: sicherSpeicher(), zufall: (n: number) => new Uint8Array(n).fill(0x33) }) as any;
  const keineWallet = { vorhanden: async () => false, entsperren: async () => { throw new Error('keine Wallet'); } };
  const NEU = '33'.repeat(32);

  beforeEach(() => {
    mockZustand.plattform = 'android';
    alterSchluessel(STELLE_SCHLUESSEL);
    mockUngueltig.add(STELLE_SCHLUESSEL);
  });

  it('Missbrauch: stelleSchluesselHolen legt nicht still einen neuen an: SCHLUESSEL_WEG, nichts geschrieben', async () => {
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).rejects.toThrow(SCHLUESSEL_WEG);
    nichtsVeraendert();
  });

  it.each([undefined, {}, { neuAnlegen: false }, { neuAnlegen: 'ja' }, { neuAnlegen: 1 }])(
    'Missbrauch: nur neuAnlegen genau true legt an (%p)',
    async (optionen) => {
      await expect(stelleSchluesselHolen(umgebung(), keineWallet, optionen as any)).rejects.toThrow(SCHLUESSEL_WEG);
      nichtsVeraendert();
    },
  );

  it('mit Rueckfrage: legt nach der Geraetesperre einen neuen an; Merker und alter Eintrag weg', async () => {
    await expect(stelleSchluesselHolen(umgebung(), keineWallet, { neuAnlegen: true })).resolves.toEqual({ schluessel: NEU, quelle: 'geraet' });
    expect(mockLog[0]).toBe('sperre');
    expect(liegt(neu(STELLE_SCHLUESSEL))).toEqual({ wert: NEU, pflicht: false });
    expect(liegt(STELLE_SCHLUESSEL)).toBeNull();
    expect(liegt(merk(STELLE_SCHLUESSEL))).toBeNull();
    // Danach liest es den neuen ohne Rueckfrage.
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).resolves.toEqual({ schluessel: NEU, quelle: 'geraet' });
  });

  it('Missbrauch: mit Rueckfrage, aber Geraetesperre abgelehnt: wirft, nichts angelegt', async () => {
    mockZustand.sperreOk = false;
    await expect(stelleSchluesselHolen(umgebung(), keineWallet, { neuAnlegen: true })).rejects.toThrow('Authentifizierung erforderlich');
    nichtsVeraendert();
  });

  it('Missbrauch: mit Rueckfrage, aber ein anderer Fehler (Merker unlesbar): wirft, nichts angelegt', async () => {
    mockLeseFehler.add(merk(STELLE_SCHLUESSEL));
    await expect(stelleSchluesselHolen(umgebung(), keineWallet, { neuAnlegen: true })).rejects.toThrow('nicht lesbar');
    nichtsVeraendert();
  });

  it('mit Rueckfrage, aber der Schluessel ist lesbar: er bleibt, nichts neu', async () => {
    mockUngueltig.clear();
    await expect(stelleSchluesselHolen(umgebung(), keineWallet, { neuAnlegen: true })).resolves.toEqual({ schluessel: GEHEIM, quelle: 'geraet' });
    expect(liegt(neu(STELLE_SCHLUESSEL))).toEqual({ wert: GEHEIM, pflicht: false });
  });

  it('Inhaberin: schluesselLesen meldet SCHLUESSEL_WEG statt "kein Schluessel"', async () => {
    alterSchluessel(INHABERIN);
    mockUngueltig.add(INHABERIN);
    await expect(schluesselLesen(umgebung())).rejects.toThrow(SCHLUESSEL_WEG);
  });
});

/** Haelt das naechste Lesen von name an; zurueck kommt die Freigabe. */
function anhalten(name: string): () => void {
  let los!: () => void;
  Object.assign(mockHalt, { name, warten: new Promise<void>((r) => (los = r)) });
  return los;
}

/** Wartet, bis ein Lesen von name am Haltepunkt steht (hoechstens 200 Runden). */
async function bisAngehalten(name: string): Promise<void> {
  for (let i = 0; i < 200 && !mockLog.includes('halt:' + name); i++) await new Promise((r) => setImmediate(r));
  expect(mockLog).toContain('halt:' + name);
}

/** Laesst wartende Zugriffe laufen, soweit sie nicht an etwas anderem haengen. */
async function laufenLassen(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

describe.each(FAELLE)('Zugriffe nacheinander (%s), %s (Pruefung von App #197, B1)', (plattform, name) => {
  beforeEach(() => {
    mockZustand.plattform = plattform;
    alterSchluessel(name);
  });

  it('Missbrauch: loeschen waehrend eines Umzugs wartet; danach steht der Schluessel unter keinem Namen', async () => {
    const los = anhalten(name);
    const gelesen = sicherSpeicher().lesen(name);
    await bisAngehalten(name);
    const weg = sicherSpeicher().loeschen(name);
    await laufenLassen();
    expect(mockLog.filter((e) => e.startsWith('loeschen:'))).toEqual([]);
    los();
    await expect(gelesen).resolves.toBe(GEHEIM);
    await expect(weg).resolves.toBeUndefined();
    expect(liegt(name)).toBeNull();
    expect(liegt(neu(name))).toBeNull();
    expect(mockOhne.has(merk(name)) || mockAndroid.has(merk(name))).toBe(false);
  });

  it('Missbrauch: schreiben waehrend eines Umzugs wartet; der neue Schluessel wird nicht vom alten ueberschrieben', async () => {
    const los = anhalten(name);
    const gelesen = sicherSpeicher().lesen(name);
    await bisAngehalten(name);
    const neuGeschrieben = sicherSpeicher().schreiben(name, ANDERS, true);
    await laufenLassen();
    los();
    await expect(gelesen).resolves.toBe(GEHEIM);
    await expect(neuGeschrieben).resolves.toBeUndefined();
    expect(liegt(neu(name))).toEqual({ wert: ANDERS, pflicht: false });
    expect(liegt(name)).toBeNull();
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(ANDERS);
  });

  it('ein Zugriff, der wirft, haelt den naechsten nicht auf', async () => {
    mockZustand.sperreOk = false;
    const gelesen = sicherSpeicher().lesen(name);
    const weg = sicherSpeicher().loeschen(name);
    await expect(gelesen).rejects.toThrow('Authentifizierung erforderlich');
    await expect(weg).resolves.toBeUndefined();
    expect(liegt(name)).toBeNull();
  });

  it('ein anderer Name wartet nicht', async () => {
    const anderer = name === INHABERIN ? STELLE_SCHLUESSEL : INHABERIN;
    const los = anhalten(name);
    const gelesen = sicherSpeicher().lesen(name);
    await bisAngehalten(name);
    await expect(sicherSpeicher().schreiben(anderer, ANDERS, true)).resolves.toBeUndefined();
    expect(liegt(neu(anderer))).toEqual({ wert: ANDERS, pflicht: false });
    los();
    await expect(gelesen).resolves.toBe(GEHEIM);
  });
});
