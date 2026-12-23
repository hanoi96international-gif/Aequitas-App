// Die eigene Ablage der App in AsyncStorage (dauerhaft, unverschluesselt;
// Geheimes liegt in expo-secure-store).
//
// Jeder Schluessel der App in AsyncStorage beginnt mit EIGENER_PRAEFIX. Daran
// erkennt resetWalletConnectStorage (lib/walletconnect.ts) die eigenen Daten:
// Es loescht jeden anderen Schluessel, um eine haengende Sitzung von
// WalletConnect zu beenden. Ein eigener Schluessel ohne das Praefix ginge dabei
// verloren, beim Quantengeld etwa das Chiffrat des Zustands der Inhaberin und
// damit der Token auf dem Geraet. Deshalb lehnt diese Ablage jeden Schluessel
// ohne das Praefix ab, bevor sie AsyncStorage beruehrt.
//
// Ausser dieser Datei bindet nur lib/walletconnect.ts AsyncStorage ein, fuer
// die Schluessel von WalletConnect und AppKit. Das prueft
// lib/__tests__/eigeneAblage.test.ts.

/** Eigene Daten der App in AsyncStorage beginnen hiermit (Quantengeld: aequitas.quantenS.*). */
export const EIGENER_PRAEFIX = 'aequitas.';

/**
 * Ob ein Schluessel in AsyncStorage der App gehoert: genau dann nimmt ihn
 * eigeneAblage() an, und genau dann laesst resetWalletConnectStorage ihn
 * stehen. Gross- und Kleinschreibung zaehlt, das Praefix steht am Anfang.
 */
export function istEigenerSchluessel(key: unknown): key is string {
  return typeof key === 'string' && key.startsWith(EIGENER_PRAEFIX);
}

/** Lesen, Schreiben, Loeschen und die Namen mit einem Praefix; passt dorthin, wo das Quantengeld einen `Speicher` als Ablage erwartet. */
export interface EigeneAblage {
  lesen(key: string): Promise<string | null>;
  schreiben(key: string, wert: string): Promise<void>;
  loeschen(key: string): Promise<void>;
  namen(praefix: string): Promise<string[]>;
}

interface AsyncStorageTeil {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
}

// Erst beim Gebrauch geladen: Tests und Seiten ohne Ablage brauchen das native Modul nicht.
function asyncStorage(): AsyncStorageTeil {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@react-native-async-storage/async-storage').default;
}

function eigenerSchluessel(key: unknown): string {
  if (!istEigenerSchluessel(key)) throw new Error(`eigene Ablage: der Schluessel muss mit "${EIGENER_PRAEFIX}" beginnen`);
  return key;
}

/**
 * Die Ablage in AsyncStorage fuer die eigenen Daten der App. Lesen, Schreiben
 * und Loeschen mit einem Schluessel ohne EIGENER_PRAEFIX scheitern, ohne
 * AsyncStorage zu beruehren (fail-closed); ebenso die Suche nach Namen mit
 * einem Praefix, das nicht so beginnt. Der Fehler nennt den Schluessel
 * nicht.
 */
export function eigeneAblage(): EigeneAblage {
  return {
    lesen: async (key) => {
      const k = eigenerSchluessel(key);
      return asyncStorage().getItem(k);
    },
    schreiben: async (key, wert) => {
      const k = eigenerSchluessel(key);
      await asyncStorage().setItem(k, wert);
    },
    loeschen: async (key) => {
      const k = eigenerSchluessel(key);
      await asyncStorage().removeItem(k);
    },
    namen: async (praefix) => {
      const p = eigenerSchluessel(praefix);
      return (await asyncStorage().getAllKeys()).filter((k) => k.startsWith(p));
    },
  };
}
