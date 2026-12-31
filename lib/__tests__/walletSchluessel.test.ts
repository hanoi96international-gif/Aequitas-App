/**
 * Schluessel der Wallet im sicheren Speicher (lib/wallet.ts): zwei Namen,
 * Abfrage der Geraetesperre vor dem alten Namen, Umzug, Pruefung der Adresse,
 * Loeschen mit Nachlesen.
 *
 * expo-secure-store 15.0.8 wertet requireAuthentication beim Lesen nicht aus.
 * Der Ersatz unten bildet das nach, wie unter iOS: je Name ein Eintrag mit
 * und einer ohne Biometrie-Pflicht. getItemAsync sucht zuerst den ohne
 * Pflicht und gibt ihn ohne Frage heraus, dann den mit Pflicht (mit Frage),
 * gleich mit welchen Optionen. Kann das Geraet gerade keine Biometrie,
 * scheitert die Frage (wie unter iOS und Android). setItemAsync legt unter dem Ziel an und
 * loescht dann den anderen; gibt es das Ziel schon, aendert es nur das Ziel.
 * deleteItemAsync loescht beide und meldet keinen Fehler (unter iOS auch
 * dann nicht, wenn es scheitert: mockKlemmt).
 *
 * mockUngueltig bildet eine Aenderung der Biometrie nach: Ein Eintrag mit
 * Pflicht bleibt stehen, das Lesen gibt ohne Frage null zurueck (Android:
 * KeyPermanentlyInvalidatedException; iOS: .biometryCurrentSet). Schreiben
 * und Loeschen gehen wieder.
 */
const mockMit = new Map<string, string>();
const mockOhne = new Map<string, string>();
const mockUngueltig = new Set<string>();
// Was geschah, in der Reihenfolge: 'sperre' (Abfrage der Geraetesperre),
// 'frage:<Name>' (das Lesen fragte nach der Biometrie), 'lesen:<Name>'.
const mockLog: string[] = [];
const mockKlemmt = new Set<string>();
const mockZustand = { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false };

jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => mockZustand.kannBio),
  getItemAsync: jest.fn(async (k: string) => {
    mockLog.push('lesen:' + k);
    if (mockOhne.has(k)) return mockOhne.get(k);
    if (!mockMit.has(k)) return null;
    if (mockUngueltig.has(k)) return null;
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
    const [ziel, anderer] = o?.requireAuthentication ? [mockMit, mockOhne] : [mockOhne, mockMit];
    const neu = !ziel.has(k);
    ziel.set(k, v);
    mockUngueltig.delete(k);
    if (neu) anderer.delete(k);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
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

// Wie in wallet.test.ts: pqHashMerken liefe sonst nach dem Test weiter.
jest.mock('../pq', () => ({
  ...jest.requireActual('../pq'),
  pqHashMerken: jest.fn(async () => {}),
}));
afterEach(() => new Promise<void>((fertig) => setTimeout(fertig, 0)));

import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import { pqHashMerken } from '../pq';
import {
  deleteWallet,
  EINGABE_FREMD,
  EINGABE_UNGUELTIG,
  entsperrterSchluessel,
  KEINE_WALLET,
  KONTEN_JE_PHRASE,
  lockWallet,
  persistMnemonic,
  SCHLUESSEL_FREMD,
  SCHLUESSEL_UNLESBAR,
  SCHLUESSEL_WEG,
  schluesselWiederherstellen,
  unlockWallet,
  WALLET_ENTFERNT,
} from '../wallet';
import { RESOURCES, spracheMerken } from '../i18n';

const ALT = 'aequitas_wallet_secret_v1';
const BIO = 'aequitas_wallet_secret_bio_v2';
// Unter iOS schreibt geraetSchreiben unter dem Namen mit der Endung ".geraet".
const ADRESSE = 'aequitas_wallet_address_v1.geraet';
const PHRASE = 'test test test test test test test test test test test junk';
const W = ethers.Wallet.fromPhrase(PHRASE);
const FREMD = ethers.Wallet.fromPhrase('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');

/** Nur die Schritte, die den Schluessel betreffen (ohne die Adresse). */
function schritte(): string[] {
  return mockLog.filter((e) => e === 'sperre' || e.endsWith(':' + ALT) || e.endsWith(':' + BIO));
}
function setzeAufrufe(name: string) {
  return (SecureStore.setItemAsync as jest.Mock).mock.calls.filter(([k]) => k === name);
}
/** Eine Wallet wie aus einer Version vor dem neuen Namen. */
function bestand(mitPflicht: boolean, schluessel = W.privateKey) {
  (mitPflicht ? mockMit : mockOhne).set(ALT, schluessel);
  mockOhne.set(ADRESSE, W.address);
}
function neuStarten() {
  lockWallet();
  mockLog.length = 0;
  jest.clearAllMocks();
}

// Die Ersatzfunktionen von oben; vorDemErsten und sperreOffen aendern sie fuer
// einen Test, beforeEach setzt sie zurueck.
const ECHT = {
  lesen: (SecureStore.getItemAsync as jest.Mock).getMockImplementation()!,
  schreiben: (SecureStore.setItemAsync as jest.Mock).getMockImplementation()!,
  loeschen: (SecureStore.deleteItemAsync as jest.Mock).getMockImplementation()!,
  sperre: (LocalAuthentication.authenticateAsync as jest.Mock).getMockImplementation()!,
};
/** Ruft beim ersten Aufruf von fn fuer den Namen name vorher vorher() auf. */
function vorDemErsten(fn: unknown, name: string, vorher: () => void) {
  const mock = fn as jest.Mock;
  const echt = mock.getMockImplementation()!;
  let getan = false;
  mock.mockImplementation((k: string, ...rest: unknown[]) => {
    if (!getan && k === name) {
      getan = true;
      vorher();
    }
    return echt(k, ...rest);
  });
}
/** Die naechste Abfrage der Geraetesperre bleibt offen, bis der Test antwortet. */
function sperreOffen() {
  let antwort: ((r: { success: boolean }) => void) | undefined;
  (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((r) => {
        mockLog.push('sperre');
        antwort = r;
      }),
  );
  return { offen: () => antwort !== undefined, antworten: (ok: boolean) => antwort?.({ success: ok }) };
}
/** Wartet (hoechstens 100 Runden), bis die Bedingung gilt. */
async function bis(bedingung: () => boolean) {
  for (let i = 0; i < 100 && !bedingung(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(bedingung()).toBe(true);
}

beforeEach(() => {
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(ECHT.lesen);
  (SecureStore.setItemAsync as jest.Mock).mockImplementation(ECHT.schreiben);
  (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(ECHT.loeschen);
  (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementation(ECHT.sperre);
  mockMit.clear();
  mockOhne.clear();
  mockUngueltig.clear();
  mockKlemmt.clear();
  Object.assign(mockZustand, { kannBio: false, sperreOk: true, abbruchBeiFrage: false, schreibenMitPflichtWirft: false });
  neuStarten();
});

describe('Anlegen', () => {
  it('mit Biometrie: nur unter dem neuen Namen, mit Pflicht; Entsperren fragt einmal, ohne Geraetesperre', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.has(BIO) || mockMit.has(ALT) || mockOhne.has(ALT)).toBe(false);
    neuStarten();
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
  });

  it('ohne Biometrie: erst die Geraetesperre, dann unter dem alten Namen ohne Pflicht; Entsperren: neuer Name leer, Geraetesperre, alter Name, kein Umzug', async () => {
    await persistMnemonic(PHRASE);
    expect(schritte()).toEqual(['sperre', 'lesen:' + BIO, 'lesen:' + ALT]);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    expect(mockMit.has(BIO) || mockMit.has(ALT)).toBe(false);
    neuStarten();
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
    // Ohne Biometrie kein Umzug: ein Eintrag mit Pflicht waere nicht lesbar.
    expect(setzeAufrufe(BIO)).toHaveLength(0);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
  });

  it('raeumt Reste unter beiden Namen weg, bevor es schreibt', async () => {
    mockOhne.set(ALT, FREMD.privateKey);
    mockMit.set(BIO, FREMD.privateKey);
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.has(ALT) || mockMit.has(ALT)).toBe(false);
  });

  it('Missbrauch: ohne Biometrie loescht es einen Rest mit Pflicht unter dem neuen Namen; sonst kaeme beim Entsperren der Rest zuerst', async () => {
    mockMit.set(BIO, FREMD.privateKey);
    await persistMnemonic(PHRASE);
    expect(mockMit.has(BIO) || mockOhne.has(BIO)).toBe(false);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    neuStarten();
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
  });

  it('Missbrauch: scheitert das Loeschen eines Rests still (iOS), wirft es und schreibt weder Schluessel noch Adresse', async () => {
    mockOhne.set(ALT, FREMD.privateKey);
    mockKlemmt.add(ALT);
    mockZustand.kannBio = true;
    await expect(persistMnemonic(PHRASE)).rejects.toThrow('Schluessel der Wallet nicht geloescht');
    expect(mockMit.has(BIO)).toBe(false);
    expect(mockOhne.has(ADRESSE)).toBe(false);
  });

  it('Missbrauch: bricht die Person das Schreiben mit Pflicht ab (Android), steht danach weder Adresse noch Schluessel da', async () => {
    mockZustand.kannBio = true;
    mockZustand.schreibenMitPflichtWirft = true;
    await expect(persistMnemonic(PHRASE)).rejects.toThrow('User canceled');
    expect(mockOhne.has(ADRESSE)).toBe(false);
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: scheitert ohne Biometrie das Schreiben des Schluessels, steht danach keine Adresse da', async () => {
    // Nur das Schreiben des Schluessels scheitert, nicht das der Adresse:
    // Schriebe persistWallet die Adresse zuerst, stuende sie danach da.
    (SecureStore.setItemAsync as jest.Mock).mockImplementation((k: string, ...rest: unknown[]) => {
      if (k === ALT) return Promise.reject(new Error('Schluesselbund voll'));
      return ECHT.schreiben(k, ...rest);
    });
    await expect(persistMnemonic(PHRASE)).rejects.toThrow('Schluesselbund voll');
    expect(mockOhne.has(ADRESSE)).toBe(false);
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: wirft das Loeschen eines Rests (Android), schreibt es weder Schluessel noch Adresse', async () => {
    mockMit.set(BIO, FREMD.privateKey);
    mockZustand.kannBio = true;
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Could not delete'));
    await expect(persistMnemonic(PHRASE)).rejects.toThrow('Could not delete');
    expect(setzeAufrufe(BIO)).toHaveLength(0);
    expect(mockOhne.has(ADRESSE)).toBe(false);
  });
});

describe('Entsperren: Schluessel ohne Biometrie-Pflicht, danach Biometrie eingerichtet', () => {
  beforeEach(() => {
    bestand(false);
    mockZustand.kannBio = true;
  });

  it('Missbrauch: Geraetesperre abgelehnt: der alte Eintrag wird nicht gelesen, nichts entsperrt, nichts umgezogen', async () => {
    mockZustand.sperreOk = false;
    await expect(unlockWallet()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre']);
    expect(entsperrterSchluessel()).toBeNull();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
  });

  it('Geraetesperre bestaetigt: erst sie, dann der alte Eintrag; Umzug mit Pflicht, der alte ist weg; danach eine Frage ohne Geraetesperre', async () => {
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte().slice(0, 3)).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
    expect(setzeAufrufe(BIO)).toEqual([[BIO, W.privateKey, expect.objectContaining({ requireAuthentication: true })]]);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.has(ALT) || mockMit.has(ALT)).toBe(false);
    neuStarten();
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
  });

  it('Missbrauch: bricht die Person das Schreiben mit Pflicht ab (Android), ist die Wallet entsperrt, der alte Eintrag bleibt, und das naechste Entsperren fragt wieder erst die Geraetesperre', async () => {
    mockZustand.schreibenMitPflichtWirft = true;
    expect((await unlockWallet()).address).toBe(W.address);
    expect(mockMit.has(BIO)).toBe(false);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    neuStarten();
    mockZustand.sperreOk = false;
    await expect(unlockWallet()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre']);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: scheitert nach dem Umzug das Loeschen des alten Eintrags still (iOS), liest das Entsperren nur den neuen; fehlt der spaeter, den alten erst nach der Geraetesperre', async () => {
    mockKlemmt.add(ALT);
    expect((await unlockWallet()).address).toBe(W.address);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    neuStarten();
    await unlockWallet();
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
    // Biometrie geaendert: der Eintrag mit Pflicht ist nicht mehr lesbar.
    mockMit.delete(BIO);
    neuStarten();
    mockZustand.sperreOk = false;
    await expect(unlockWallet()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre']);
  });
});

describe('Entsperren: Schluessel aus einer Version vor dem neuen Namen, mit Biometrie-Pflicht', () => {
  it('beim ersten Entsperren Geraetesperre und Frage des alten Eintrags, dann Umzug; danach nur noch eine Frage', async () => {
    bestand(true);
    mockZustand.kannBio = true;
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte().slice(0, 4)).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT, 'frage:' + ALT]);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockMit.has(ALT)).toBe(false);
    neuStarten();
    await unlockWallet();
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
  });

  it('Missbrauch: liegt der alte Eintrag mit und ohne Pflicht (App mitten im Schreiben beendet), kommt er nur nach der Geraetesperre, und der Umzug loescht beide', async () => {
    bestand(true);
    mockOhne.set(ALT, W.privateKey);
    mockZustand.kannBio = true;
    mockZustand.sperreOk = false;
    await expect(unlockWallet()).rejects.toThrow('Authentifizierung erforderlich');
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre']);
    neuStarten();
    mockZustand.sperreOk = true;
    await unlockWallet();
    expect(mockOhne.has(ALT) || mockMit.has(ALT)).toBe(false);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
  });
});

describe('Entsperren: Missbrauch und Fehler', () => {
  it('bricht die Person die Frage des neuen Eintrags ab, wirft es; keine Geraetesperre, der alte Eintrag wird nicht gelesen', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    mockOhne.set(ALT, W.privateKey);
    neuStarten();
    mockZustand.abbruchBeiFrage = true;
    await expect(unlockWallet()).rejects.toThrow('User canceled');
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('fremder Schluessel unter dem alten Namen: SCHLUESSEL_FREMD, nichts entsperrt, nichts umgezogen', async () => {
    bestand(false, FREMD.privateKey);
    mockZustand.kannBio = true;
    await expect(unlockWallet()).rejects.toThrow(new Error(SCHLUESSEL_FREMD));
    expect(entsperrterSchluessel()).toBeNull();
    expect(setzeAufrufe(BIO)).toHaveLength(0);
  });

  it('fremder Schluessel unter dem neuen Namen: SCHLUESSEL_FREMD, nichts entsperrt', async () => {
    mockMit.set(BIO, FREMD.privateKey);
    mockOhne.set(ADRESSE, W.address);
    mockZustand.kannBio = true;
    await expect(unlockWallet()).rejects.toThrow(new Error(SCHLUESSEL_FREMD));
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('keine Adresse, aber ein Schluessel: KEINE_WALLET, ohne Abfrage und ohne den Schluessel zu lesen', async () => {
    mockOhne.set(ALT, W.privateKey);
    mockMit.set(BIO, W.privateKey);
    mockZustand.kannBio = true;
    await expect(unlockWallet()).rejects.toThrow(new Error(KEINE_WALLET));
    expect(schritte()).toEqual([]);
  });

  it('Adresse, aber kein Schluessel: SCHLUESSEL_WEG nach der Geraetesperre', async () => {
    mockOhne.set(ADRESSE, W.address);
    await expect(unlockWallet()).rejects.toThrow(new Error(SCHLUESSEL_WEG));
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
  });

  it('kann das Geraet gerade keine Biometrie, der Schluessel liegt aber unter dem neuen Namen: das Lesen scheitert, kein KEINE_WALLET, keine Geraetesperre, der alte Name bleibt ungelesen', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    mockOhne.set(ALT, W.privateKey);
    neuStarten();
    mockZustand.kannBio = false;
    await expect(unlockWallet()).rejects.toThrow('Biometrie nicht verfuegbar');
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
    expect(entsperrterSchluessel()).toBeNull();
    // Die Wallet liegt weiter da.
    expect(mockMit.get(BIO)).toBe(W.privateKey);
  });

  // Der zweite Wert beginnt wie ein Schluessel und hat dahinter mehr: Ohne das
  // Ende-Zeichen der Form kaeme er bis zu ethers, und dessen Meldung nennt
  // den ganzen Eintrag.
  it.each([
    ['neuen Namen (mit Pflicht)', BIO, true, 'geheim-0123-kein-schluessel'],
    ['alten Namen (ohne Pflicht)', ALT, false, 'geheim-0123-kein-schluessel'],
    ['neuen Namen (mit Pflicht), Schluessel mit Anhang', BIO, true, '0x' + '11'.repeat(32) + 'geheim'],
    ['alten Namen (ohne Pflicht), Schluessel mit Anhang', ALT, false, '0x' + '11'.repeat(32) + 'geheim'],
  ])('Missbrauch: kein Schluessel unter dem %s: SCHLUESSEL_UNLESBAR, die Meldung nennt den Eintrag nicht, nichts entsperrt, nichts umgezogen', async (_name, name, mitPflicht, KAPUTT) => {
    (mitPflicht ? mockMit : mockOhne).set(name, KAPUTT);
    mockOhne.set(ADRESSE, W.address);
    mockZustand.kannBio = true;
    let fehler: unknown;
    try {
      await unlockWallet();
    } catch (e) {
      fehler = e;
    }
    expect(fehler).toEqual(new Error(SCHLUESSEL_UNLESBAR));
    expect(String(fehler)).not.toContain('geheim');
    expect(String(fehler)).not.toContain('1111');
    expect(entsperrterSchluessel()).toBeNull();
    expect(setzeAufrufe(BIO)).toHaveLength(0);
  });
});

describe('Nach einer Aenderung der Biometrie: SCHLUESSEL_WEG und Wiederherstellen', () => {
  /** Eine Wallet mit Biometrie, deren Eintrag danach ungueltig wurde. */
  async function ungueltig() {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    mockUngueltig.add(BIO);
    neuStarten();
  }
  function geschrieben() {
    return (SecureStore.setItemAsync as jest.Mock).mock.calls.length + (SecureStore.deleteItemAsync as jest.Mock).mock.calls.length;
  }

  it('Entsperren meldet SCHLUESSEL_WEG, nicht KEINE_WALLET; es legt nichts neu an und loescht nichts', async () => {
    await ungueltig();
    await expect(unlockWallet()).rejects.toThrow(new Error(SCHLUESSEL_WEG));
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
    expect(geschrieben()).toBe(0);
    expect(mockMit.has(BIO)).toBe(true);
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('die Meldung kommt in der gewaehlten Sprache (nicht nur auf Deutsch)', async () => {
    await ungueltig();
    spracheMerken('en');
    try {
      await expect(unlockWallet()).rejects.toThrow(new Error(RESOURCES.en.wallet.schluesselWeg));
    } finally {
      spracheMerken('de');
    }
    expect(RESOURCES.en.wallet.schluesselWeg).not.toBe(SCHLUESSEL_WEG);
    expect(geschrieben()).toBe(0);
    expect(mockMit.has(BIO)).toBe(true);
  });

  it('ohne gewaehlte Sprache: Deutsch, gleich der Konstante SCHLUESSEL_WEG', async () => {
    await ungueltig();
    await expect(unlockWallet()).rejects.toThrow(new Error(RESOURCES.de.wallet.schluesselWeg));
    expect(SCHLUESSEL_WEG).toBe(RESOURCES.de.wallet.schluesselWeg);
  });

  it('mit der Phrase: Schluessel neu unter dem neuen Namen mit Pflicht, Adresse unveraendert; das Entsperren fragt danach einmal', async () => {
    await ungueltig();
    expect((await schluesselWiederherstellen('  ' + PHRASE.toUpperCase() + ' ')).address).toBe(W.address);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockUngueltig.has(BIO)).toBe(false);
    expect(mockMit.has(ALT) || mockOhne.has(ALT)).toBe(false);
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
    expect(setzeAufrufe(ADRESSE)).toHaveLength(0);
    neuStarten();
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
  });

  it('mit dem privaten Schluessel (ohne 0x) geht es ebenso', async () => {
    await ungueltig();
    await schluesselWiederherstellen(W.privateKey.slice(2));
    expect(mockMit.get(BIO)).toBe(W.privateKey);
  });

  it('ein weiteres Konto der Phrase (app/wallet-holen.tsx legt es ab): mit der Phrase wiederhergestellt; jenseits der Grenze nicht', async () => {
    const konto = (i: number) => ethers.HDNodeWallet.fromPhrase(PHRASE, '', `m/44'/60'/0'/0/${i}`);
    const letztes = konto(KONTEN_JE_PHRASE - 1);
    mockZustand.kannBio = true;
    mockOhne.set(ADRESSE, letztes.address);
    expect((await schluesselWiederherstellen(PHRASE)).address).toBe(letztes.address);
    expect(mockMit.get(BIO)).toBe(letztes.privateKey);
    // Der Quantenschutz gehoert zum ersten Konto; fuer dieses merkt sich die App nichts.
    await new Promise<void>((fertig) => setTimeout(fertig, 0));
    expect(pqHashMerken).not.toHaveBeenCalled();
    mockOhne.set(ADRESSE, konto(KONTEN_JE_PHRASE).address);
    await expect(schluesselWiederherstellen(PHRASE)).rejects.toThrow(new Error(EINGABE_FREMD));
    expect(mockMit.get(BIO)).toBe(letztes.privateKey);
  });

  it('ohne Biometrie: erst die Geraetesperre, dann unter dem alten Namen ohne Pflicht', async () => {
    mockOhne.set(ADRESSE, W.address);
    await schluesselWiederherstellen(PHRASE);
    expect(schritte()[0]).toBe('sperre');
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    expect(mockMit.has(BIO) || mockOhne.has(BIO)).toBe(false);
  });

  it('Missbrauch: Phrase einer anderen Wallet: EINGABE_FREMD, nichts geloescht oder geschrieben, keine Abfrage', async () => {
    await ungueltig();
    await expect(schluesselWiederherstellen(FREMD.mnemonic!.phrase)).rejects.toThrow(new Error(EINGABE_FREMD));
    await expect(schluesselWiederherstellen(FREMD.privateKey)).rejects.toThrow(new Error(EINGABE_FREMD));
    expect(geschrieben()).toBe(0);
    expect(schritte()).toEqual([]);
    expect(mockMit.has(BIO)).toBe(true);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: ohne Adresse auf dem Geraet: KEINE_WALLET; es legt keine Wallet an', async () => {
    mockOhne.set(ALT, FREMD.privateKey);
    await expect(schluesselWiederherstellen(PHRASE)).rejects.toThrow(new Error(KEINE_WALLET));
    expect(geschrieben()).toBe(0);
    expect(mockOhne.get(ALT)).toBe(FREMD.privateKey);
  });

  it('Missbrauch: weder Phrase noch Schluessel: EINGABE_UNGUELTIG, nichts gelesen oder geschrieben', async () => {
    await ungueltig();
    await expect(schluesselWiederherstellen('kein schluessel')).rejects.toThrow(new Error(EINGABE_UNGUELTIG));
    expect(mockLog).toEqual([]);
    expect(geschrieben()).toBe(0);
  });

  it('Missbrauch: abgelehnte Geraetesperre (ohne Biometrie): wirft, nichts geloescht oder geschrieben', async () => {
    bestand(false);
    mockZustand.sperreOk = false;
    await expect(schluesselWiederherstellen(PHRASE)).rejects.toThrow();
    expect(geschrieben()).toBe(0);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
  });

  it('bricht die Person beim Ablegen ab (Android fragt beim Schreiben mit Pflicht): wirft; mit derselben Phrase geht es danach', async () => {
    await ungueltig();
    mockZustand.schreibenMitPflichtWirft = true;
    await expect(schluesselWiederherstellen(PHRASE)).rejects.toThrow('User canceled the authentication');
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
    expect(entsperrterSchluessel()).toBeNull();
    mockZustand.schreibenMitPflichtWirft = false;
    await schluesselWiederherstellen(PHRASE);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
  });

  it('Missbrauch: Wallet entfernt, waehrend das Wiederherstellen in der Reihe wartet: WALLET_ENTFERNT, nichts geschrieben, danach alles geloescht', async () => {
    bestand(false);
    const sperre = sperreOffen();
    const erstes = unlockWallet();
    await bis(sperre.offen);
    const wieder = schluesselWiederherstellen(PHRASE);
    const entfernen = deleteWallet();
    sperre.antworten(true);
    await expect(erstes).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await expect(wieder).rejects.toThrow(new Error(WALLET_ENTFERNT));
    expect(setzeAufrufe(ALT)).toHaveLength(0);
    expect(setzeAufrufe(BIO)).toHaveLength(0);
    await entfernen;
    expect(entsperrterSchluessel()).toBeNull();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });
});

describe('Wallet entfernen', () => {
  it('loescht den Schluessel unter beiden Namen und die Adresse', async () => {
    bestand(false);
    mockMit.set(BIO, W.privateKey);
    await deleteWallet();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('Missbrauch: scheitert das Loeschen des neuen Eintrags still (iOS), wirft es; Adresse und alter Eintrag bleiben, der entsperrte Schluessel ist vergessen', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    expect(entsperrterSchluessel()).not.toBeNull();
    // Ein Rest unter dem alten Namen, etwa von einem gescheiterten Umzug.
    mockOhne.set(ALT, W.privateKey);
    mockKlemmt.add(BIO);
    await expect(deleteWallet()).rejects.toThrow('Schluessel der Wallet nicht geloescht');
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: scheitert das Loeschen des alten Eintrags still (iOS), wirft es; die Adresse bleibt', async () => {
    bestand(false);
    mockKlemmt.add(ALT);
    await expect(deleteWallet()).rejects.toThrow('Schluessel der Wallet nicht geloescht');
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
  });
});

describe('Gleichzeitig: Entsperren, Anlegen, Sperren, Entfernen', () => {
  it('Missbrauch: Wallet entfernt, waehrend das Entsperren auf die Geraetesperre wartet: das Entsperren wirft, nichts bleibt im Speicher, nichts wird umgezogen, danach ist alles geloescht', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    const sperre = sperreOffen();
    const entsperren = unlockWallet();
    await bis(sperre.offen);
    const entfernen = deleteWallet();
    sperre.antworten(true);
    await expect(entsperren).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    // Nach der Geraetesperre liest das Entsperren den alten Namen nicht mehr;
    // danach kommt nur das Nachlesen beim Entfernen.
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + BIO, 'lesen:' + ALT]);
    expect(entsperrterSchluessel()).toBeNull();
    expect(setzeAufrufe(BIO)).toHaveLength(0);
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  // Die uebrigen Stellen, an denen das Entsperren merkt, dass entfernt wurde:
  // nach dem Lesen der Adresse, vor der Geraetesperre, vor dem Umzug, am Ende.
  it('Missbrauch: Wallet entfernt, waehrend das Entsperren die Adresse liest: es liest keinen Schluessel und fragt nichts', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    let entfernen: Promise<void> | undefined;
    vorDemErsten(SecureStore.getItemAsync, ADRESSE, () => {
      entfernen = deleteWallet();
    });
    await expect(unlockWallet()).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    // Nur das Nachlesen beim Entfernen.
    expect(schritte()).toEqual(['lesen:' + BIO, 'lesen:' + ALT]);
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('Missbrauch: Wallet entfernt, waehrend das Entsperren den leeren neuen Namen liest: keine Geraetesperre, der alte Name bleibt ungelesen', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    let entfernen: Promise<void> | undefined;
    vorDemErsten(SecureStore.getItemAsync, BIO, () => {
      entfernen = deleteWallet();
    });
    await expect(unlockWallet()).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    expect(schritte()).toEqual(['lesen:' + BIO, 'lesen:' + BIO, 'lesen:' + ALT]);
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('Missbrauch: Wallet entfernt, waehrend das Entsperren den alten Namen liest: kein Umzug, nichts im Speicher, danach ist alles geloescht', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    let entfernen: Promise<void> | undefined;
    vorDemErsten(SecureStore.getItemAsync, ALT, () => {
      entfernen = deleteWallet();
    });
    await expect(unlockWallet()).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    expect(setzeAufrufe(BIO)).toHaveLength(0);
    expect(entsperrterSchluessel()).toBeNull();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('Missbrauch: Wallet entfernt waehrend des Umzugs: das Entsperren wirft, nichts im Speicher, danach ist alles geloescht', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    let entfernen: Promise<void> | undefined;
    vorDemErsten(SecureStore.setItemAsync, BIO, () => {
      entfernen = deleteWallet();
    });
    await expect(unlockWallet()).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    expect(entsperrterSchluessel()).toBeNull();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('ein gescheiterter Schritt haelt die Reihe nicht an: nach einer abgelehnten Geraetesperre entsperrt das naechste Entsperren', async () => {
    bestand(false);
    mockZustand.sperreOk = false;
    await expect(unlockWallet()).rejects.toThrow('Authentifizierung erforderlich');
    mockZustand.sperreOk = true;
    expect((await unlockWallet()).address).toBe(W.address);
  });

  it('Missbrauch: gesperrt nach der Antwort der Person, waehrend des Umzugs: die Wallet kommt fuer den laufenden Vorgang zurueck, der Schluessel bleibt nicht im Speicher', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    // Der Umzug loescht den alten Eintrag ohne Abfrage; dabei sperrt die App.
    vorDemErsten(SecureStore.deleteItemAsync, ALT, () => lockWallet());
    expect((await unlockWallet()).address).toBe(W.address);
    expect(entsperrterSchluessel()).toBeNull();
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.has(ALT) || mockMit.has(ALT)).toBe(false);
  });

  it('gesperrt waehrend der Frage der Biometrie (iOS meldet dabei inactive): das Entsperren behaelt den Schluessel', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    neuStarten();
    vorDemErsten(SecureStore.getItemAsync, BIO, () => lockWallet());
    expect((await unlockWallet()).address).toBe(W.address);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('gesperrt waehrend der Abfrage der Geraetesperre: das Entsperren behaelt den Schluessel', async () => {
    bestand(false);
    (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementationOnce(async () => {
      lockWallet();
      mockLog.push('sperre');
      return { success: true };
    });
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toEqual(['lesen:' + BIO, 'sperre', 'lesen:' + ALT]);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('gesperrt waehrend der Frage des alten Eintrags mit Pflicht (Version vor dem neuen Namen): das Entsperren behaelt den Schluessel', async () => {
    bestand(true);
    mockZustand.kannBio = true;
    vorDemErsten(SecureStore.getItemAsync, ALT, () => lockWallet());
    expect((await unlockWallet()).address).toBe(W.address);
    expect(schritte()).toContain('frage:' + ALT);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('Entfernen vergisst den entsperrten Schluessel sofort beim Aufruf, noch vor dem Loeschen', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    expect(entsperrterSchluessel()).not.toBeNull();
    const entfernen = deleteWallet();
    expect(entsperrterSchluessel()).toBeNull();
    await entfernen;
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('gesperrt waehrend der Frage beim Umzug (Android fragt beim Schreiben mit Pflicht): das Entsperren behaelt den Schluessel', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    vorDemErsten(SecureStore.setItemAsync, BIO, () => lockWallet());
    expect((await unlockWallet()).address).toBe(W.address);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('gesperrt waehrend der Frage beim Anlegen mit Biometrie (Android fragt beim Schreiben mit Pflicht): der Schluessel bleibt im Speicher', async () => {
    mockZustand.kannBio = true;
    vorDemErsten(SecureStore.setItemAsync, BIO, () => lockWallet());
    await persistMnemonic(PHRASE);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('gesperrt waehrend der Abfrage der Geraetesperre beim Anlegen ohne Biometrie: der Schluessel bleibt im Speicher', async () => {
    (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementationOnce(async () => {
      lockWallet();
      mockLog.push('sperre');
      return { success: true };
    });
    await persistMnemonic(PHRASE);
    expect(mockOhne.get(ALT)).toBe(W.privateKey);
    expect(entsperrterSchluessel()).not.toBeNull();
  });

  it('zwei Entsperren zugleich: eine Frage, beide bekommen dieselbe Wallet', async () => {
    mockZustand.kannBio = true;
    await persistMnemonic(PHRASE);
    neuStarten();
    const [a, b] = await Promise.all([unlockWallet(), unlockWallet()]);
    expect(a.address).toBe(W.address);
    expect(b).toBe(a);
    expect(schritte()).toEqual(['lesen:' + BIO, 'frage:' + BIO]);
  });

  it('Missbrauch: gesperrt beim Anlegen ausserhalb einer Abfrage (beim Schreiben der Adresse): die Wallet ist angelegt, der Schluessel bleibt nicht im Speicher', async () => {
    mockZustand.kannBio = true;
    vorDemErsten(SecureStore.setItemAsync, ADRESSE, () => lockWallet());
    expect((await persistMnemonic(PHRASE)).address).toBe(W.address);
    expect(mockMit.get(BIO)).toBe(W.privateKey);
    expect(mockOhne.get(ADRESSE)).toBe(W.address);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: Wallet entfernt, waehrend das Anlegen auf die Geraetesperre wartet: das Anlegen endet ohne den Schluessel im Speicher, danach ist alles geloescht', async () => {
    const sperre = sperreOffen();
    const anlegen = persistMnemonic(PHRASE);
    await bis(sperre.offen);
    const entfernen = deleteWallet();
    sperre.antworten(true);
    expect((await anlegen).address).toBe(W.address);
    // Das Entfernen laeuft erst danach; der Schluessel war nie im Speicher.
    expect(entsperrterSchluessel()).toBeNull();
    await entfernen;
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('Missbrauch: Entsperren wartet in der Reihe, dann entfernt: beide Entsperren werfen, nichts im Speicher, danach alles geloescht', async () => {
    bestand(false);
    mockZustand.kannBio = true;
    const sperre = sperreOffen();
    const erstes = unlockWallet();
    await bis(sperre.offen);
    const zweites = unlockWallet();
    const entfernen = deleteWallet();
    sperre.antworten(true);
    await expect(erstes).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await expect(zweites).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await entfernen;
    expect(entsperrterSchluessel()).toBeNull();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });

  it('Missbrauch: Anlegen wartet in der Reihe, dann entfernt: kein Schluessel im Speicher, danach alles geloescht', async () => {
    bestand(false);
    const sperre = sperreOffen();
    const erstes = unlockWallet();
    await bis(sperre.offen);
    mockOhne.clear(); // Adresse und alter Schluessel weg, damit das Anlegen schreiben darf
    const anlegen = persistMnemonic(PHRASE);
    const entfernen = deleteWallet();
    sperre.antworten(true);
    await expect(erstes).rejects.toThrow(new Error(WALLET_ENTFERNT));
    await anlegen;
    // Das Entfernen laeuft erst danach; das Anlegen hat den Schluessel nicht
    // in den Speicher gelegt (nicht erst das Entfernen hat ihn vergessen).
    expect(entsperrterSchluessel()).toBeNull();
    await entfernen;
    expect(entsperrterSchluessel()).toBeNull();
    expect([...mockMit.keys(), ...mockOhne.keys()]).toEqual([]);
  });
});
