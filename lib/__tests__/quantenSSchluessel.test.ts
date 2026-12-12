/**
 * Die geheimen Schluessel des Quantengelds im sicheren Speicher
 * (sicherSpeicher in lib/quantenSInhaberin.ts): der der Inhaberin und der der
 * Annahmestelle. Merker der Biometrie-Pflicht, Abfrage der Geraetesperre vor
 * einem Eintrag ohne Merker, Loeschen mit Nachlesen.
 *
 * expo-secure-store 15.0.8 wertet requireAuthentication beim Lesen nicht aus.
 * Der Ersatz unten bildet das nach, wie unter iOS (wie in
 * walletSchluessel.test.ts): je Name ein Eintrag mit und einer ohne
 * Biometrie-Pflicht. getItemAsync sucht zuerst den ohne Pflicht und gibt ihn
 * ohne Frage heraus, dann den mit Pflicht (mit Frage), gleich mit welchen
 * Optionen. Kann das Geraet gerade keine Biometrie, scheitert die Frage.
 * setItemAsync legt unter dem Ziel an und loescht dann den anderen; gibt es
 * das Ziel schon, aendert es nur das Ziel. deleteItemAsync loescht beide und
 * meldet keinen Fehler (unter iOS auch dann nicht, wenn es scheitert:
 * mockKlemmt).
 */
const mockMit = new Map<string, string>();
const mockOhne = new Map<string, string>();
// Was geschah, in der Reihenfolge: 'sperre' (Abfrage der Geraetesperre),
// 'frage:<Name>' (das Lesen fragte nach der Biometrie), 'lesen:<Name>',
// 'setzen:<Name>', 'loeschen:<Name>'.
const mockLog: string[] = [];
const mockKlemmt = new Set<string>();
const mockZustand = { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false };

jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => mockZustand.kannBio),
  getItemAsync: jest.fn(async (k: string) => {
    mockLog.push('lesen:' + k);
    if (mockOhne.has(k)) return mockOhne.get(k);
    if (!mockMit.has(k)) return null;
    mockLog.push('frage:' + k);
    if (!mockZustand.kannBio) throw new Error('Biometrie nicht verfuegbar');
    if (mockZustand.abbruchBeiFrage) throw new Error('User canceled the authentication');
    return mockMit.get(k);
  }),
  setItemAsync: jest.fn(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
    // Unter Android fragt das Schreiben mit Pflicht nach der Biometrie.
    if (o?.requireAuthentication && mockZustand.schreibenMitPflichtWirft) {
      throw new Error('User canceled the authentication');
    }
    mockLog.push('setzen:' + k);
    const [ziel, anderer] = o?.requireAuthentication ? [mockMit, mockOhne] : [mockOhne, mockMit];
    const neu = !ziel.has(k);
    ziel.set(k, v);
    if (neu) anderer.delete(k);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockLog.push('loeschen:' + k);
    if (mockKlemmt.has(k)) return;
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
import { BIO_MERK, sicherSpeicher, STELLE_SCHLUESSEL } from '../quantenSInhaberin';
import { stelleSchluesselHolen } from '../quantenSStelle';

const INHABERIN = 'aequitas.quantenS.inhaberin.schluessel';
const NAMEN = [INHABERIN, STELLE_SCHLUESSEL];
// Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const merk = (name: string) => name + BIO_MERK + '.geraet';
const GEHEIM = '11'.repeat(32);
const ANDERS = '22'.repeat(32);

/** Nur die Schritte, die den Schluessel unter name betreffen, und die Abfragen der Geraetesperre. */
function schritte(name: string): string[] {
  return mockLog.filter((e) => e === 'sperre' || e.endsWith(':' + name));
}

beforeEach(() => {
  mockMit.clear();
  mockOhne.clear();
  mockLog.length = 0;
  mockKlemmt.clear();
  Object.assign(mockZustand, { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false });
  jest.clearAllMocks();
});

describe.each(NAMEN)('Lesen von %s', (name) => {
  it('Missbrauch: ohne Pflicht abgelegt, danach Biometrie eingerichtet: Geraetesperre abgelehnt, der Eintrag wird nicht gelesen', async () => {
    mockOhne.set(name, GEHEIM);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
  });

  it('ohne Pflicht abgelegt, danach Biometrie eingerichtet: erst die Geraetesperre, dann der Eintrag', async () => {
    mockOhne.set(name, GEHEIM);
    mockZustand.kannBio = true;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + name]);
  });

  it('Missbrauch: ohne Biometrie fragt es immer die Geraetesperre, auch mit Merker', async () => {
    mockOhne.set(name, GEHEIM);
    mockOhne.set(merk(name), '1');
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
  });

  it('mit Biometrie und Merker: keine Geraetesperre, der sichere Speicher fragt selbst', async () => {
    mockMit.set(name, GEHEIM);
    mockOhne.set(merk(name), '1');
    mockZustand.kannBio = true;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['lesen:' + name, 'frage:' + name]);
  });

  it.each(['0', 'ja', '11', ''])('Missbrauch: Merker mit dem Wert "%s" gilt nicht: erst die Geraetesperre', async (wert) => {
    mockOhne.set(name, GEHEIM);
    mockOhne.set(merk(name), wert);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
  });

  it('Missbrauch: laesst sich der Merker nicht lesen, gilt er nicht: erst die Geraetesperre', async () => {
    mockOhne.set(name, GEHEIM);
    mockOhne.set(merk(name), '1');
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    const echt = (SecureStore.getItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => {
      if (k.startsWith(name + BIO_MERK)) throw new Error('Lesefehler');
      return echt(k);
    });
    try {
      await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    } finally {
      (SecureStore.getItemAsync as jest.Mock).mockImplementation(echt);
    }
    expect(schritte(name)).toEqual(['sperre']);
  });

  it('Missbrauch: Version vor dem Merker, unter iOS Eintraege mit und ohne Pflicht: erst die Geraetesperre', async () => {
    mockMit.set(name, GEHEIM);
    mockOhne.set(name, GEHEIM);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte(name)).toEqual(['sperre']);
  });

  it('bricht die Person die Frage des Eintrags mit Pflicht ab, wirft es', async () => {
    mockMit.set(name, GEHEIM);
    mockOhne.set(merk(name), '1');
    mockZustand.kannBio = true;
    mockZustand.abbruchBeiFrage = true;
    await expect(sicherSpeicher().lesen(name)).rejects.toThrow('canceled');
  });

  it('kein Eintrag: null, erst nach der Geraetesperre', async () => {
    await expect(sicherSpeicher().lesen(name)).resolves.toBeNull();
    expect(schritte(name)).toEqual(['sperre', 'lesen:' + name]);
  });
});

describe.each(NAMEN)('Schreiben von %s', (name) => {
  it('mit Biometrie: erst Merker und alter Eintrag weg (nachgelesen), dann mit Pflicht abgelegt, dann der Merker', async () => {
    mockOhne.set(name, ANDERS);
    mockOhne.set(merk(name), '1');
    mockZustand.kannBio = true;
    await sicherSpeicher().schreiben(name, GEHEIM, true);
    expect(mockMit.get(name)).toBe(GEHEIM);
    expect(mockOhne.has(name)).toBe(false);
    expect(mockOhne.get(merk(name))).toBe('1');
    const log = mockLog.filter((e) => e.includes(name));
    const merkerWeg = log.lastIndexOf('loeschen:' + merk(name), log.indexOf('loeschen:' + name));
    expect(merkerWeg).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('loeschen:' + name)).toBeLessThan(log.indexOf('setzen:' + name));
    expect(log.indexOf('lesen:' + name)).toBeLessThan(log.indexOf('setzen:' + name));
    expect(log.indexOf('setzen:' + name)).toBeLessThan(log.indexOf('setzen:' + merk(name)));
    const [, , o] = (SecureStore.setItemAsync as jest.Mock).mock.calls.find(([k]) => k === name)!;
    expect(o).toMatchObject({ requireAuthentication: true, keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
  });

  it('Missbrauch: ein Rest ohne Pflicht (iOS) ist danach weg und kaeme beim Lesen nicht zuerst', async () => {
    mockOhne.set(name, ANDERS);
    mockMit.set(name, ANDERS);
    mockZustand.kannBio = true;
    await sicherSpeicher().schreiben(name, GEHEIM, true);
    expect(mockOhne.has(name)).toBe(false);
    mockLog.length = 0;
    await expect(sicherSpeicher().lesen(name)).resolves.toBe(GEHEIM);
    expect(schritte(name)).toEqual(['lesen:' + name, 'frage:' + name]);
  });

  it('ohne Biometrie: ohne Pflicht abgelegt, kein Merker; ein alter Merker ist weg', async () => {
    mockOhne.set(merk(name), '1');
    await sicherSpeicher().schreiben(name, GEHEIM, true);
    expect(mockOhne.get(name)).toBe(GEHEIM);
    expect(mockMit.has(name)).toBe(false);
    expect(mockOhne.has(merk(name))).toBe(false);
    expect(mockMit.has(merk(name))).toBe(false);
  });

  it('Missbrauch: scheitert das Loeschen des alten Eintrags still (iOS), wirft es; nichts geschrieben, kein Merker', async () => {
    mockOhne.set(name, ANDERS);
    mockKlemmt.add(name);
    mockZustand.kannBio = true;
    const fehler = await sicherSpeicher().schreiben(name, GEHEIM, true).then(() => null, (e: unknown) => e);
    expect(String(fehler)).toContain('nicht geloescht');
    expect(String(fehler)).not.toContain(ANDERS);
    expect(mockOhne.get(name)).toBe(ANDERS);
    expect(mockMit.has(name)).toBe(false);
    expect(mockOhne.has(merk(name))).toBe(false);
  });

  it('Missbrauch: bricht die Person das Schreiben mit Pflicht ab (Android), wirft es; kein Merker', async () => {
    mockZustand.kannBio = true;
    mockZustand.schreibenMitPflichtWirft = true;
    await expect(sicherSpeicher().schreiben(name, GEHEIM, true)).rejects.toThrow('canceled');
    expect(mockMit.has(name)).toBe(false);
    expect(mockOhne.has(name)).toBe(false);
    expect(mockOhne.has(merk(name))).toBe(false);
  });

  it('Missbrauch: nicht geheim unter dem Namen eines Schluessels: wirft, schreibt nichts', async () => {
    await expect(sicherSpeicher().schreiben(name, GEHEIM, false)).rejects.toThrow('geheim nur unter den Namen');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });
});

describe.each(NAMEN)('Loeschen von %s', (name) => {
  it('loescht Merker und Eintrag', async () => {
    mockMit.set(name, GEHEIM);
    mockOhne.set(merk(name), '1');
    mockZustand.kannBio = true;
    await sicherSpeicher().loeschen(name);
    expect(mockMit.has(name)).toBe(false);
    expect(mockOhne.has(merk(name))).toBe(false);
  });

  it('Missbrauch: scheitert das Loeschen still (iOS), wirft es; die Meldung nennt den Schluessel nicht', async () => {
    mockOhne.set(name, GEHEIM);
    mockKlemmt.add(name);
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
    mockOhne.set(STELLE_SCHLUESSEL, GEHEIM);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).rejects.toThrow('Authentifizierung erforderlich');
    expect(mockOhne.get(STELLE_SCHLUESSEL)).toBe(GEHEIM);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('vorhandener Schluessel nach der Geraetesperre', async () => {
    mockOhne.set(STELLE_SCHLUESSEL, GEHEIM);
    await expect(stelleSchluesselHolen(umgebung(), keineWallet)).resolves.toEqual({ schluessel: GEHEIM, quelle: 'geraet' });
  });

  it('ohne Schluessel: legt einen an, mit Biometrie mit Pflicht und Merker', async () => {
    mockZustand.kannBio = true;
    const r = await stelleSchluesselHolen(umgebung(), keineWallet);
    expect(r).toEqual({ schluessel: '33'.repeat(32), quelle: 'geraet' });
    expect(mockMit.get(STELLE_SCHLUESSEL)).toBe('33'.repeat(32));
    expect(mockOhne.get(merk(STELLE_SCHLUESSEL))).toBe('1');
  });
});
