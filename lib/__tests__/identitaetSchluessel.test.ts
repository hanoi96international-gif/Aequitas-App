/**
 * Das Geraetegeheimnis (getDeviceIdentity in lib/identity.ts) im sicheren
 * Speicher: Merker der Biometrie-Pflicht, Abfrage der Geraetesperre vor einem
 * Eintrag ohne Merker, Anlegen erst nach Loeschen mit Nachlesen.
 *
 * expo-secure-store 15.0.8 wertet requireAuthentication beim Lesen nicht aus.
 * Der Ersatz unten bildet das nach, wie unter iOS (wie in
 * quantenSSchluessel.test.ts): je Name ein Eintrag mit und einer ohne
 * Biometrie-Pflicht. getItemAsync sucht zuerst den ohne Pflicht und gibt ihn
 * ohne Frage heraus, dann den mit Pflicht (mit Frage), gleich mit welchen
 * Optionen. Kann das Geraet gerade keine Biometrie, scheitert die Frage.
 * setItemAsync legt unter dem Ziel an und loescht dann den anderen; gibt es
 * das Ziel schon, aendert es nur das Ziel. deleteItemAsync loescht beide und
 * meldet keinen Fehler (unter iOS auch dann nicht, wenn es scheitert:
 * mockKlemmt). Ein Eintrag in mockUngueltig ist ungueltig geworden (etwa
 * nach einer Aenderung der Biometrie): Er bleibt liegen, das Lesen gibt ohne
 * Frage null zurueck wie unter Android; Schreiben und Loeschen entfernen ihn.
 */
const mockMit = new Map<string, string>();
const mockOhne = new Map<string, string>();
// Was geschah, in der Reihenfolge: 'sperre' (Abfrage der Geraetesperre),
// 'frage:<Name>' (das Lesen fragte nach der Biometrie), 'lesen:<Name>',
// 'setzen:<Name>', 'loeschen:<Name>'.
const mockLog: string[] = [];
const mockKlemmt = new Set<string>();
const mockUngueltig = new Set<string>();
const mockZustand = { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false };

jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => mockZustand.kannBio),
  getItemAsync: jest.fn(async (k: string) => {
    mockLog.push('lesen:' + k);
    if (mockUngueltig.has(k)) return null;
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
    mockUngueltig.delete(k);
    const [ziel, anderer] = o?.requireAuthentication ? [mockMit, mockOhne] : [mockOhne, mockMit];
    const neu = !ziel.has(k);
    ziel.set(k, v);
    if (neu) anderer.delete(k);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockLog.push('loeschen:' + k);
    if (mockKlemmt.has(k)) return;
    mockUngueltig.delete(k);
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
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async (n: number) => new Uint8Array(n).fill(0x5a)) }));
jest.mock('../wallet', () => ({ signMessage: jest.fn(), signTypedData: jest.fn(), sendAEQ: jest.fn() }));

import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { GEHEIMNIS_WEG, GeheimnisWegFehler, getDeviceIdentity, identityFromBioHash } from '../identity';

const NAME = 'aequitas_device_identity_v1';
// Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const MERK = 'aequitas_device_identity_bio_v1.geraet';
const GEHEIM = '11'.repeat(32);
const ANDERS = '22'.repeat(32);
const NEU = '5a'.repeat(32);
const FELD = BigInt('21888242871839275222246405745257275088548364400416034343698204186575808495617');

/** Die Identitaet zu einem Geheimnis: dieselbe Rechnung wie deriveBioHash in lib/identity.ts. */
function identitaet(geheim: string) {
  let h = 0n;
  for (let i = 0; i < Math.min(geheim.length, 512); i++) h = (h * 256n + BigInt(geheim.charCodeAt(i))) % FELD;
  return identityFromBioHash(h.toString());
}

/** Nur die Schritte am Geheimnis und die Abfragen der Geraetesperre. */
function schritte(): string[] {
  return mockLog.filter((e) => e === 'sperre' || e.endsWith(':' + NAME));
}

/** Nichts geschrieben und nichts geloescht, weder Geheimnis noch Merker. */
function nichtsVeraendert() {
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
}

beforeEach(() => {
  mockMit.clear();
  mockOhne.clear();
  mockLog.length = 0;
  mockKlemmt.clear();
  mockUngueltig.clear();
  Object.assign(mockZustand, { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false });
  jest.clearAllMocks();
});

describe('Lesen des Geraetegeheimnisses', () => {
  it('Missbrauch: ohne Pflicht abgelegt, danach Biometrie eingerichtet: Geraetesperre abgelehnt, nichts gelesen, kein neues Geheimnis', async () => {
    mockOhne.set(NAME, GEHEIM);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('ohne Pflicht abgelegt, danach Biometrie eingerichtet: erst die Geraetesperre, dann das Geheimnis', async () => {
    mockOhne.set(NAME, GEHEIM);
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(GEHEIM));
    expect(schritte()).toEqual(['sperre', 'lesen:' + NAME]);
    nichtsVeraendert();
  });

  it('Missbrauch: ohne Biometrie fragt es immer die Geraetesperre, auch mit Merker', async () => {
    mockOhne.set(NAME, GEHEIM);
    mockOhne.set(MERK, '1');
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('Missbrauch: ohne Biometrie und ohne Geheimnis: Geraetesperre abgelehnt, kein neues Geheimnis', async () => {
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['sperre']);
    expect(SecureStore.getItemAsync).not.toHaveBeenCalledWith(NAME, expect.anything());
    nichtsVeraendert();
  });

  it('mit Biometrie und Merker: keine Geraetesperre, der sichere Speicher fragt selbst', async () => {
    mockMit.set(NAME, GEHEIM);
    mockOhne.set(MERK, '1');
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(GEHEIM));
    expect(schritte()).toEqual(['lesen:' + NAME, 'frage:' + NAME]);
    nichtsVeraendert();
  });

  it.each(['0', 'ja', '11', ''])('Missbrauch: Merker mit dem Wert "%s" gilt nicht: erst die Geraetesperre', async (wert) => {
    mockOhne.set(NAME, GEHEIM);
    mockOhne.set(MERK, wert);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('Missbrauch: laesst sich der Merker nicht lesen, gilt er nicht: erst die Geraetesperre', async () => {
    mockOhne.set(NAME, GEHEIM);
    mockOhne.set(MERK, '1');
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    const echt = (SecureStore.getItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => {
      if (k.startsWith('aequitas_device_identity_bio_v1')) throw new Error('Lesefehler');
      return echt(k);
    });
    try {
      await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    } finally {
      (SecureStore.getItemAsync as jest.Mock).mockImplementation(echt);
    }
    expect(schritte()).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('Missbrauch: Version vor dem Merker, unter iOS Eintraege mit und ohne Pflicht: erst die Geraetesperre', async () => {
    mockMit.set(NAME, GEHEIM);
    mockOhne.set(NAME, GEHEIM);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['sperre']);
    nichtsVeraendert();
  });

  it('Version vor dem Merker, mit Pflicht abgelegt: Geraetesperre und danach die Biometrie; das Geheimnis bleibt', async () => {
    mockMit.set(NAME, GEHEIM);
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(GEHEIM));
    expect(schritte()).toEqual(['sperre', 'lesen:' + NAME, 'frage:' + NAME]);
    nichtsVeraendert();
  });

  it('bricht die Person die Frage des Eintrags mit Pflicht ab, wirft es und legt kein neues Geheimnis an', async () => {
    mockMit.set(NAME, GEHEIM);
    mockOhne.set(MERK, '1');
    mockZustand.kannBio = true;
    mockZustand.abbruchBeiFrage = true;
    await expect(getDeviceIdentity()).rejects.toThrow('canceled');
    nichtsVeraendert();
    expect(mockMit.get(NAME)).toBe(GEHEIM);
  });
});

describe('Anlegen des Geraetegeheimnisses', () => {
  it('mit Biometrie: nach der Geraetesperre erst Merker und Rest weg (nachgelesen), dann mit Pflicht abgelegt, dann der Merker', async () => {
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(NEU));
    expect(mockMit.get(NAME)).toBe(NEU);
    expect(mockOhne.has(NAME)).toBe(false);
    expect(mockOhne.get(MERK)).toBe('1');
    expect(schritte()[0]).toBe('sperre');
    const log = mockLog.filter((e) => e.endsWith(':' + NAME) || e.endsWith(':' + MERK));
    const geheimWeg = log.indexOf('loeschen:' + NAME);
    expect(log.lastIndexOf('loeschen:' + MERK, geheimWeg)).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('lesen:' + NAME)).toBeLessThan(log.lastIndexOf('loeschen:' + MERK, geheimWeg));
    expect(log.lastIndexOf('lesen:' + NAME)).toBeGreaterThan(geheimWeg);
    expect(log.lastIndexOf('lesen:' + NAME)).toBeLessThan(log.indexOf('setzen:' + NAME));
    expect(log.indexOf('setzen:' + NAME)).toBeLessThan(log.indexOf('setzen:' + MERK));
    const [, , o] = (SecureStore.setItemAsync as jest.Mock).mock.calls.find(([k]) => k === NAME)!;
    expect(o).toMatchObject({ requireAuthentication: true, keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
  });

  it('danach liest es das neue Geheimnis ohne Geraetesperre (Merker), die Identitaet bleibt dieselbe', async () => {
    mockZustand.kannBio = true;
    const erst = await getDeviceIdentity();
    mockLog.length = 0;
    jest.clearAllMocks();
    await expect(getDeviceIdentity()).resolves.toEqual(erst);
    expect(schritte()).toEqual(['lesen:' + NAME, 'frage:' + NAME]);
    nichtsVeraendert();
  });

  it('ohne Biometrie, alter Merker ohne Geheimnis: erst GEHEIMNIS_WEG; mit Rueckfrage ohne Pflicht abgelegt, kein Merker mehr', async () => {
    mockOhne.set(MERK, '1');
    await expect(getDeviceIdentity()).rejects.toThrow(new Error(GEHEIMNIS_WEG));
    nichtsVeraendert();
    await expect(getDeviceIdentity({ neuAnlegen: true })).resolves.toEqual(identitaet(NEU));
    expect(mockOhne.get(NAME)).toBe(NEU);
    expect(mockMit.has(NAME)).toBe(false);
    expect(mockOhne.has(MERK)).toBe(false);
    expect(mockMit.has(MERK)).toBe(false);
    const [, , o] = (SecureStore.setItemAsync as jest.Mock).mock.calls.find(([k]) => k === NAME)!;
    expect(o).toMatchObject({ requireAuthentication: false, keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
  });

  it('Missbrauch: ein Rest, den das Lesen nicht sah, laesst sich nicht loeschen (iOS still): wirft; nichts geschrieben, kein Merker', async () => {
    mockOhne.set(NAME, ANDERS);
    mockKlemmt.add(NAME);
    mockZustand.kannBio = true;
    // Das erste Lesen des Geheimnisses sieht den Rest nicht (wie ein Eintrag,
    // den das Geraet nicht mehr lesen kann); das Nachlesen nach dem Loeschen
    // sieht ihn.
    const echt = (SecureStore.getItemAsync as jest.Mock).getMockImplementation()!;
    let erstes = true;
    (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => {
      if (k === NAME && erstes) {
        erstes = false;
        mockLog.push('lesen:' + k);
        return null;
      }
      return echt(k);
    });
    let fehler: unknown;
    try {
      fehler = await getDeviceIdentity().then(() => null, (e: unknown) => e);
    } finally {
      (SecureStore.getItemAsync as jest.Mock).mockImplementation(echt);
    }
    expect(erstes).toBe(false);
    expect(String(fehler)).toContain('nicht geloescht');
    expect(String(fehler)).not.toContain(ANDERS);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockOhne.get(NAME)).toBe(ANDERS);
    expect(mockMit.has(NAME)).toBe(false);
    expect(mockOhne.has(MERK)).toBe(false);
  });

  it('Missbrauch: bricht die Person das Schreiben mit Pflicht ab (Android), wirft es; kein Geheimnis, kein Merker', async () => {
    mockZustand.kannBio = true;
    mockZustand.schreibenMitPflichtWirft = true;
    await expect(getDeviceIdentity()).rejects.toThrow('canceled');
    expect(mockMit.has(NAME)).toBe(false);
    expect(mockOhne.has(NAME)).toBe(false);
    expect(mockOhne.has(MERK)).toBe(false);
    // Der naechste Aufruf fragt wieder die Geraetesperre ab und legt ein neues an.
    mockZustand.schreibenMitPflichtWirft = false;
    mockLog.length = 0;
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(NEU));
    expect(mockMit.get(NAME)).toBe(NEU);
    expect(mockOhne.get(MERK)).toBe('1');
    expect(schritte()).toEqual(['sperre', 'lesen:' + NAME, 'loeschen:' + NAME, 'lesen:' + NAME, 'setzen:' + NAME]);
  });
});

describe('Geheimnis mit Biometrie-Pflicht ungueltig geworden (Nr. 111, Teil 2)', () => {
  /** Mit Biometrie und Merker abgelegt, danach vom Geraet ungueltig gemacht. */
  function ungueltig() {
    mockMit.set(NAME, GEHEIM);
    mockUngueltig.add(NAME);
    mockOhne.set(MERK, '1');
    mockZustand.kannBio = true;
  }

  it('Missbrauch: kein stilles neues Geheimnis: GEHEIMNIS_WEG, nichts geschrieben oder geloescht, der Merker bleibt', async () => {
    ungueltig();
    await expect(getDeviceIdentity()).rejects.toBeInstanceOf(GeheimnisWegFehler);
    expect(schritte()).toEqual(['lesen:' + NAME]);
    nichtsVeraendert();
    expect(Crypto.getRandomBytesAsync).not.toHaveBeenCalled();
    expect(mockOhne.get(MERK)).toBe('1');
    // Ein zweiter Versuch ohne Rueckfrage aendert ebenso nichts.
    await expect(getDeviceIdentity()).rejects.toThrow(new Error(GEHEIMNIS_WEG));
    nichtsVeraendert();
  });

  it.each([
    ['ein Ereignis', { nativeEvent: {} }],
    ['neuAnlegen "ja"', { neuAnlegen: 'ja' }],
    ['neuAnlegen 1', { neuAnlegen: 1 }],
    ['ein leeres Objekt', {}],
  ])('Missbrauch: %s statt { neuAnlegen: true } legt nichts an', async (_name, optionen) => {
    ungueltig();
    await expect(getDeviceIdentity(optionen as any)).rejects.toThrow(new Error(GEHEIMNIS_WEG));
    nichtsVeraendert();
  });

  it.each(['0', 'ja', ''])('Missbrauch: Merker mit dem Wert "%s" und kein Geheimnis: GEHEIMNIS_WEG nach der Geraetesperre', async (wert) => {
    mockOhne.set(MERK, wert);
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity()).rejects.toThrow(new Error(GEHEIMNIS_WEG));
    expect(schritte()).toEqual(['sperre', 'lesen:' + NAME]);
    nichtsVeraendert();
  });

  it('Missbrauch: laesst sich der Merker nach dem leeren Lesen nicht lesen, wirft es und legt nichts an', async () => {
    ungueltig();
    const echt = (SecureStore.getItemAsync as jest.Mock).getMockImplementation()!;
    let merkerGelesen = 0;
    (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => {
      // Das erste Lesen des Merkers (vor dem Geheimnis) gelingt, das zweite nicht.
      if (k === MERK && ++merkerGelesen > 1) throw new Error('Lesefehler');
      return echt(k);
    });
    try {
      await expect(getDeviceIdentity()).rejects.toThrow('Lesefehler');
    } finally {
      (SecureStore.getItemAsync as jest.Mock).mockImplementation(echt);
    }
    expect(merkerGelesen).toBe(2);
    nichtsVeraendert();
  });

  it('mit Rueckfrage: erst die Geraetesperre, dann der Rest weg, dann ein neues Geheimnis mit Pflicht und der Merker', async () => {
    ungueltig();
    await expect(getDeviceIdentity({ neuAnlegen: true })).resolves.toEqual(identitaet(NEU));
    expect(schritte()).toEqual(['lesen:' + NAME, 'sperre', 'loeschen:' + NAME, 'lesen:' + NAME, 'setzen:' + NAME]);
    expect(mockMit.get(NAME)).toBe(NEU);
    expect(mockUngueltig.has(NAME)).toBe(false);
    expect(mockOhne.get(MERK)).toBe('1');
    // Danach gilt das neue Geheimnis ohne Rueckfrage.
    await expect(getDeviceIdentity()).resolves.toEqual(identitaet(NEU));
  });

  it('Missbrauch: mit Rueckfrage, aber Geraetesperre abgelehnt: wirft, nichts geschrieben oder geloescht', async () => {
    ungueltig();
    mockZustand.sperreOk = false;
    await expect(getDeviceIdentity({ neuAnlegen: true })).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['lesen:' + NAME, 'sperre']);
    nichtsVeraendert();
    expect(mockOhne.get(MERK)).toBe('1');
  });

  it('mit Rueckfrage, aber das Geheimnis ist lesbar: es bleibt, nichts neu', async () => {
    mockMit.set(NAME, GEHEIM);
    mockOhne.set(MERK, '1');
    mockZustand.kannBio = true;
    await expect(getDeviceIdentity({ neuAnlegen: true })).resolves.toEqual(identitaet(GEHEIM));
    nichtsVeraendert();
  });
});

describe('Zwei Aufrufe zugleich', () => {
  it('Missbrauch: zwei Aufrufe ohne Geheimnis legen nur eines an; beide geben dieselbe Identitaet, die des abgelegten Geheimnisses', async () => {
    mockZustand.kannBio = true;
    // Jeder Aufruf von getRandomBytesAsync gibt andere Bytes: 01.., dann 02..
    const echt = (Crypto.getRandomBytesAsync as jest.Mock).getMockImplementation()!;
    let n = 0;
    (Crypto.getRandomBytesAsync as jest.Mock).mockImplementation(async (len: number) => new Uint8Array(len).fill(++n));
    let a: unknown;
    let b: unknown;
    try {
      [a, b] = await Promise.all([getDeviceIdentity(), getDeviceIdentity()]);
    } finally {
      (Crypto.getRandomBytesAsync as jest.Mock).mockImplementation(echt);
    }
    expect(n).toBe(1);
    expect(a).toEqual(identitaet('01'.repeat(32)));
    expect(b).toEqual(a);
    expect(mockMit.get(NAME)).toBe('01'.repeat(32));
    expect((SecureStore.setItemAsync as jest.Mock).mock.calls.filter(([k]) => k === NAME)).toHaveLength(1);
    // Der zweite Aufruf fragt selbst: der sichere Speicher beim Lesen (Merker).
    expect(schritte()).toEqual(['sperre', 'lesen:' + NAME, 'loeschen:' + NAME, 'lesen:' + NAME, 'setzen:' + NAME, 'lesen:' + NAME, 'frage:' + NAME]);
  });

  it('wirft der erste Aufruf (Geraetesperre abgelehnt), laeuft der zweite trotzdem', async () => {
    mockOhne.set(NAME, GEHEIM);
    const authenticateAsync = require('expo-local-authentication').authenticateAsync as jest.Mock;
    authenticateAsync.mockImplementationOnce(async () => {
      mockLog.push('sperre');
      return { success: false };
    });
    const [erst, zweit] = await Promise.allSettled([getDeviceIdentity(), getDeviceIdentity()]);
    expect(erst.status).toBe('rejected');
    expect(String((erst as PromiseRejectedResult).reason)).toContain('Authentifizierung erforderlich');
    expect(zweit).toEqual({ status: 'fulfilled', value: identitaet(GEHEIM) });
    expect(schritte()).toEqual(['sperre', 'sperre', 'lesen:' + NAME]);
    nichtsVeraendert();
  });
});
