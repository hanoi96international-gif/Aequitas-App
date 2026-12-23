/**
 * lib/tresor.ts, Tresor mit eigener Phrase (QA1d, Teil 2): Eine Wallet ohne
 * Seed-Phrase bekommt ihren Tresor aus einer Phrase, die nicht zu ihr gehoert.
 * Sie gilt nur mit der Adresse, die die Person bestaetigt hat, und ersetzt
 * keinen anderen Tresor der Wallet, von dem das Geraet weiss. Der sichere Speicher und die eigene Ablage
 * sind Ersatz je Name.
 */
const mockAblage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => true),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async (k: string, v: string) => void mockAblage.set(k, v)),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  deleteItemAsync: jest.fn(async (k: string) => void mockAblage.delete(k)),
}));
const mockAsyncAblage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockAsyncAblage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockAsyncAblage.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockAsyncAblage.delete(k)),
  },
}));
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
import { ethers } from 'ethers';
import { geraetSchreiben, SCHRITT_FRIST_MS } from '../geraetSpeicher';
import { pqSeed } from '../pq';
import {
  TRESOR_ANDERER,
  TRESOR_WARTET,
  seedLaden,
  tresorAdresseAusSchluessel,
  tresorAdresseGelesen,
  tresorEinrichten,
  tresorEinrichtenEigen,
  tresorMarke,
  tresorSchluessel,
  tresorVergessen,
  tresorZuPhrase,
} from '../tresor';

const PHRASE = 'test test test test test test test test test test test junk';
const WALLET = ethers.Wallet.fromPhrase(PHRASE).address;
const EIGENE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ANDERE = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const zu = (phrase: string) => tresorAdresseAusSchluessel(tresorSchluessel(pqSeed(phrase)).publicKey);
const MERK = 'aequitas_pq_tresor_' + WALLET.toLowerCase();
const SEED_NAME = 'aequitas_pq_seed_v1';
const seedText = (phrase: string) => ethers.hexlify(pqSeed(phrase)).slice(2);
// Wie Android nach einem unlesbaren Eintrag: Die Adresse ist weg, die Spur steht.
const SPUR_NAME = 'aequitas.tresor.spur.' + ethers.id(WALLET.toLowerCase()).slice(2, 34);
const adresseWeg = () => [...mockAblage.keys()].filter((k) => k.startsWith(MERK)).forEach((k) => mockAblage.delete(k));
const stand = () => JSON.stringify([[...mockAblage].sort(), [...mockAsyncAblage].sort()]);

beforeEach(() => {
  mockAblage.clear();
  mockAsyncAblage.clear();
});

describe('tresorZuPhrase', () => {
  it('nennt die Adresse und ob die Phrase die der Wallet ist, und speichert nichts', () => {
    expect(tresorZuPhrase('  ' + PHRASE.toUpperCase() + '\n', WALLET.toLowerCase())).toEqual({ adresse: zu(PHRASE), vonWallet: true });
    expect(tresorZuPhrase(EIGENE, WALLET)).toEqual({ adresse: zu(EIGENE), vonWallet: false });
    expect(tresorZuPhrase('unsinn', WALLET)).toBeNull();
    // Gueltige Woerter, falsche Pruefsumme.
    expect(tresorZuPhrase(EIGENE.replace('yellow', 'winner'), WALLET)).toBeNull();
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });
});

describe('tresorEinrichtenEigen', () => {
  it.each([true, false])('richtet den bestaetigten Tresor ein (neu: %s)', async (neu) => {
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, ethers.getAddress(zu(EIGENE)), neu)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
    expect(await seedLaden()).toEqual(pqSeed(EIGENE));
  });

  it.each([
    ['eine andere Phrase als die bestaetigte', ANDERE],
    ['eine ungueltige Phrase', 'unsinn'],
  ])('Missbrauch: %s schreibt nichts', async (_name, phrase) => {
    expect(await tresorEinrichtenEigen(phrase, WALLET, zu(EIGENE), false)).toBeNull();
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });

  it.each([true, false])('Missbrauch: einen anderen bekannten Tresor ersetzt sie nie (neu: %s)', async (neu) => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), neu)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
  });

  it('dieselbe Phrase legt einen verlorenen Schluessel des bekannten Tresors wieder ab', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    mockAblage.delete(SEED_NAME);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(mockAblage.get(SEED_NAME)).toBe(seedText(EIGENE));
  });

  it('kennt das Geraet weder die Adresse noch ihren Hash, gilt eine eingegebene Phrase, eine neue nicht', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    adresseWeg();
    mockAsyncAblage.set(SPUR_NAME, '1'); // Spur von vor dem Hash
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
  });

  it('ein Eintrag, der keine Adresse ist: eine neue Phrase gilt nicht, eine eingegebene schreibt ihn neu', async () => {
    await geraetSchreiben(MERK, 'unsinn');
    const vorher = stand();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
    expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
  });

  describe('ein Eintrag, der sich nicht lesen laesst', () => {
    const SecureStore = require('expo-secure-store');
    let gesperrt = 0;
    // Jedes Lesen der gemerkten Adresse wirft, solange der Eintrag da ist, hoechstens `gesperrt` Mal.
    beforeEach(() => {
      gesperrt = Infinity;
      SecureStore.getItemAsync.mockImplementation(async (k: string) => {
        if (k.startsWith(MERK) && mockAblage.has(k) && gesperrt-- > 0) throw new Error('Schluesselbund gesperrt');
        return mockAblage.get(k) ?? null;
      });
    });
    afterEach(() => SecureStore.getItemAsync.mockImplementation(async (k: string) => mockAblage.get(k) ?? null));

    it.each([
      ['die eigene Phrase', EIGENE, (p: string) => tresorEinrichtenEigen(p, WALLET, zu(p), false)],
      ['die Phrase der Wallet', PHRASE, (p: string) => tresorEinrichten(p, WALLET)],
    ])('dauerhaft: %s richtet den Tresor trotzdem wieder ein', async (_name, phrase, einrichten) => {
      await einrichten(phrase);
      mockAblage.delete(SEED_NAME);
      await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('Schluesselbund gesperrt');
      expect(await einrichten(phrase)).toBe(zu(phrase));
      gesperrt = 0;
      expect(await tresorAdresseGelesen(WALLET)).toBe(zu(phrase));
      expect(mockAblage.get(SEED_NAME)).toBe(seedText(phrase));
    });

    it.each([true, false])('Missbrauch, dauerhaft: der Hash in der Spur schuetzt den bisherigen Tresor (neu: %s)', async (neu) => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      const vorher = stand();
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), neu)).rejects.toThrow(TRESOR_ANDERER);
      await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_ANDERER);
      expect(stand()).toBe(vorher);
    });

    it.each([null, '1'])('Missbrauch, dauerhaft: eine neue Phrase schreibt nichts, wenn die Spur nichts sagt (%s)', async (spur) => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      if (spur) mockAsyncAblage.set(SPUR_NAME, spur);
      else mockAsyncAblage.clear();
      const vorher = stand();
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).rejects.toThrow('Schluesselbund gesperrt');
      expect(stand()).toBe(vorher);
    });

    it('einmal: das zweite Lesen gilt', async () => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      mockAsyncAblage.set(SPUR_NAME, '1');
      gesperrt = 1;
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow(TRESOR_ANDERER);
    });
  });

  // M2 der Pruefung von App #232.
  describe('bricht die Person die Biometrie ab', () => {
    const SecureStore = require('expo-secure-store');
    const abbrechen = () =>
      SecureStore.setItemAsync.mockImplementationOnce(async () => {
        throw new Error('User canceled the authentication');
      });

    it('Missbrauch: nach einem abgebrochenen erneuten Einrichten gilt weiter nur die Phrase des Tresors', async () => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      abbrechen();
      await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).rejects.toThrow('User canceled');
      await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
      const vorher = stand();
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow(TRESOR_ANDERER);
      await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_ANDERER);
      expect(stand()).toBe(vorher);
      expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    });

    it('auch bei einem Tresor von vor dem Hash, ohne dass ihn vorher jemand gelesen hat', async () => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      mockAsyncAblage.set(SPUR_NAME, '1');
      abbrechen();
      await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).rejects.toThrow('User canceled');
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow(TRESOR_ANDERER);
    });

    it('war der Tresor nicht mehr bekannt, sperrt ein Abbruch mit der falschen Phrase die richtige nicht aus', async () => {
      await geraetSchreiben(MERK, 'unsinn');
      abbrechen();
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow('User canceled');
      expect(mockAsyncAblage.get(SPUR_NAME)).toBe('1');
      expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)).toBe(zu(EIGENE));
    });
  });

  it('scheitert beim ersten Einrichten nur das Merken der Adresse, gilt dieselbe Phrase danach (neu oder eingegeben), eine andere nicht', async () => {
    const SecureStore = require('expo-secure-store');
    const schreiben = SecureStore.setItemAsync.getMockImplementation();
    for (const neu of [true, false]) {
      mockAblage.clear();
      mockAsyncAblage.clear();
      SecureStore.setItemAsync.mockImplementation(async (k: string, v: string) => {
        if (k.startsWith(MERK)) throw new Error('Schluesselbund voll');
        return schreiben(k, v);
      });
      await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true)).rejects.toThrow('Schluesselbund voll');
      SecureStore.setItemAsync.mockImplementation(schreiben);
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), neu)).rejects.toThrow(TRESOR_ANDERER);
      expect(await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), neu)).toBe(zu(EIGENE));
    }
  });

  it('das Lesen der Adresse traegt den Hash in eine Spur von vor dem Hash ein', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    mockAsyncAblage.set(SPUR_NAME, '1');
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
    adresseWeg();
    await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow(TRESOR_ANDERER);
  });

  // N4 der Nachpruefung von App #232: Das Nachtragen der Spur laeuft neben dem
  // Entfernen oder einem Einrichten, auch dem einer anderen Wallet.
  describe('das Lesen traegt den Hash nach, waehrend sich der Tresor aendert', () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    const SecureStore = require('expo-secure-store');
    const abbrechen = () =>
      SecureStore.setItemAsync.mockImplementationOnce(async () => {
        throw new Error('User canceled the authentication');
      });
    const WALLET_B = ethers.Wallet.fromPhrase(ANDERE).address;

    /** Haelt das Schreiben der Spur an, startet inzwischen anderes und wartet, bis alles fertig ist. */
    async function dabei(anderes: () => Promise<unknown>[]) {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      mockAsyncAblage.set(SPUR_NAME, '1'); // Tresor von vor dem Hash
      let weiter = () => {};
      const erreicht = new Promise<void>((da) => {
        AsyncStorage.setItem.mockImplementationOnce(async (k: string, v: string) => {
          da();
          await new Promise<void>((f) => (weiter = f));
          mockAsyncAblage.set(k, v);
        });
      });
      const gelesen = tresorAdresseGelesen(WALLET);
      await erreicht;
      const laufend = Promise.allSettled(anderes());
      await new Promise((f) => setTimeout(f, 20));
      weiter();
      expect(await gelesen).toBe(zu(EIGENE));
      await laufend;
    }

    it('Missbrauch: Wallet entfernt, und eine andere Wallet richtet ein: keine Spur der entfernten', async () => {
      await dabei(() => [tresorVergessen(WALLET), tresorEinrichten(ANDERE, WALLET_B)]);
      expect(mockAsyncAblage.has(SPUR_NAME)).toBe(false);
      expect(await tresorAdresseGelesen(WALLET)).toBeNull();
    });

    it('Missbrauch: antwortet die Ablage beim Nachtragen nie, gehen Lesen, Entfernen und Einrichten nach der Frist weiter', async () => {
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
      mockAsyncAblage.set(SPUR_NAME, '1');
      jest.useFakeTimers();
      try {
        AsyncStorage.setItem.mockImplementationOnce(() => new Promise(() => {}));
        const folge: string[] = [];
        void tresorAdresseGelesen(WALLET).then((a) => folge.push(`gelesen ${a}`));
        await jest.advanceTimersByTimeAsync(0);
        void tresorVergessen(WALLET).then(() => folge.push('entfernt'));
        await jest.advanceTimersByTimeAsync(SCHRITT_FRIST_MS - 1);
        expect(folge).toEqual([]);
        await jest.advanceTimersByTimeAsync(1);
        expect(folge).toEqual([`gelesen ${zu(EIGENE)}`, 'entfernt']);
        expect(mockAsyncAblage.has(SPUR_NAME)).toBe(false);
        expect(await tresorAdresseGelesen(WALLET)).toBeNull();
        expect(await tresorEinrichten(ANDERE, WALLET_B)).not.toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([false, true])('Missbrauch: Wallet entfernt, bevor das Einrichten beginnt (alte Marke): nichts bleibt (neu = %s)', async (neu) => {
      const marke = tresorMarke();
      await tresorVergessen(WALLET);
      await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), neu, marke).catch(() => null);
      expect(mockAblage.has(SEED_NAME)).toBe(false);
      expect(mockAsyncAblage.has(SPUR_NAME)).toBe(false);
      expect(await tresorAdresseGelesen(WALLET)).toBeNull();
    });

    it('Missbrauch: Einrichten abgebrochen und Wallet entfernt: keine Spur', async () => {
      await dabei(() => {
        abbrechen();
        return [tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false), tresorVergessen(WALLET)];
      });
      expect(mockAsyncAblage.has(SPUR_NAME)).toBe(false);
      expect(await tresorAdresseGelesen(WALLET)).toBeNull();
    });

    it('Missbrauch: Einrichten abgebrochen: "nicht lesbar", nie "keiner", und nur dieselbe Phrase gilt', async () => {
      await dabei(() => {
        abbrechen();
        return [tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false)];
      });
      await expect(tresorAdresseGelesen(WALLET)).rejects.toThrow('tresor_adresse_unlesbar');
      await expect(tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), false)).rejects.toThrow(TRESOR_ANDERER);
    });

    it('Missbrauch: in 60 zufaelligen Reihenfolgen bleibt nach dem Entfernen nichts und nach einem Abbruch die Spur', async () => {
      const alt = [SecureStore.getItemAsync, SecureStore.setItemAsync, SecureStore.deleteItemAsync, AsyncStorage.getItem, AsyncStorage.setItem, AsyncStorage.removeItem].map(
        (f) => [f, f.getMockImplementation()] as const,
      );
      let zufall = 1;
      const zahl = (n: number) => (zufall = (zufall * 48271) % 2147483647) % n;
      const pause = async () => {
        for (let i = zahl(12); i > 0; i--) await null;
      };
      let abbruch = false;
      for (const [f, echt] of alt) {
        f.mockImplementation(async (...a: unknown[]) => {
          await pause();
          if (abbruch && f === SecureStore.setItemAsync && a[0] === SEED_NAME) throw new Error('User canceled the authentication');
          const r = await echt(...a);
          await pause();
          return r;
        });
      }
      try {
        for (let runde = 0; runde < 60; runde++) {
          mockAblage.clear();
          mockAsyncAblage.clear();
          abbruch = false;
          await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
          mockAsyncAblage.set(SPUR_NAME, '1');
          abbruch = true;
          const entfernt = runde % 2 === 0;
          const schritte = [
            () => tresorAdresseGelesen(WALLET),
            () => tresorAdresseGelesen(WALLET),
            () => tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), false),
            ...(entfernt ? [() => tresorVergessen(WALLET)] : []),
          ];
          await Promise.allSettled(
            schritte.map(async (schritt) => {
              for (let i = zahl(5); i > 0; i--) await pause();
              return schritt();
            }),
          );
          const adressen = [...mockAblage.keys()].filter((k) => k.startsWith(MERK)).length;
          expect([runde, adressen, mockAsyncAblage.has(SPUR_NAME)]).toEqual([runde, 0, !entfernt]);
        }
      } finally {
        for (const [f, echt] of alt) f.mockImplementation(echt);
      }
    });
  });

  it.each([true, false])('laesst sich die Spur nicht lesen, schreibt sie nichts (neu: %s)', async (neu) => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    AsyncStorage.getItem.mockImplementationOnce(async () => {
      throw new Error('AsyncStorage kaputt');
    });
    await expect(tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), neu)).rejects.toThrow('AsyncStorage kaputt');
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });

  it('nach dem Entfernen der Wallet ist ein neuer Tresor moeglich', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    await tresorVergessen(WALLET);
    expect(await tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true)).toBe(zu(ANDERE));
  });

  it('Missbrauch: zwei Einrichten zugleich: nur das erste gilt, Adresse und Seed gehoeren zusammen', async () => {
    const [a, b] = await Promise.allSettled([
      tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true),
      tresorEinrichtenEigen(ANDERE, WALLET, zu(ANDERE), true),
    ]);
    expect(a).toEqual({ status: 'fulfilled', value: zu(EIGENE) });
    expect(b).toMatchObject({ status: 'rejected', reason: { message: TRESOR_WARTET } });
    expect(await tresorAdresseGelesen(WALLET)).toBe(zu(EIGENE));
    expect(mockAblage.get(SEED_NAME)).toBe(seedText(EIGENE));
  });

  it('Missbrauch: die Person entfernt die Wallet, waehrend das Geraet die gemerkte Adresse liest: nichts bleibt liegen', async () => {
    const SecureStore = require('expo-secure-store');
    let weiter = () => {};
    const erreicht = new Promise<void>((da) => {
      SecureStore.getItemAsync.mockImplementationOnce(async () => {
        da();
        await new Promise<void>((f) => (weiter = f));
        return null;
      });
    });
    const fertig = tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true).catch((e) => e);
    await erreicht;
    const weg = tresorVergessen(WALLET);
    weiter();
    await weg;
    expect(await fertig).toBeInstanceOf(Error);
    expect(mockAblage.size + mockAsyncAblage.size).toBe(0);
  });
});

describe('tresorEinrichten neben einem Tresor mit eigener Phrase', () => {
  it('Missbrauch: Die Phrase der Wallet ersetzt ihn nicht', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    const vorher = stand();
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_ANDERER);
    expect(stand()).toBe(vorher);
  });

  it('kennt das Geraet die Adresse nicht mehr, ersetzt die Phrase der Wallet ihn auch dann nicht', async () => {
    await tresorEinrichtenEigen(EIGENE, WALLET, zu(EIGENE), true);
    adresseWeg();
    await expect(tresorEinrichten(PHRASE, WALLET)).rejects.toThrow(TRESOR_ANDERER);
  });

  it('kennt das Geraet die Adresse nicht mehr, richtet die Phrase der Wallet ihren Tresor ein', async () => {
    await tresorEinrichten(PHRASE, WALLET);
    adresseWeg();
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(zu(PHRASE));
    await geraetSchreiben(MERK, 'unsinn');
    expect(await tresorEinrichten(PHRASE, WALLET)).toBe(zu(PHRASE));
  });
});
