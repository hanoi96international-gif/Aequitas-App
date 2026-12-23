// Eintraege im sicheren Speicher, die am Geraet bleiben.
//
// expo-secure-store legt einen Eintrag ohne `keychainAccessible` auf iOS mit
// WHEN_UNLOCKED an. Solche Eintraege koennen mit einer verschluesselten
// Sicherung auf ein anderes Geraet wandern. Was dieser Helfer schreibt, traegt
// WHEN_UNLOCKED_THIS_DEVICE_ONLY und bleibt am Geraet, wie Seed und Schluessel.
//
// Umzug auf iOS: Bei einem vorhandenen Eintrag aendert expo-secure-store nur
// den Wert, nicht die Zugriffsklasse (SecItemUpdate mit kSecValueData). Der
// Wert liegt deshalb unter einem neuen Namen (Name + NEU_ENDUNG).
//   - Lesen fragt zuerst den alten Namen. Steht dort ein Wert, schreibt der
//     Helfer ihn unter den neuen Namen, loescht den alten und gibt ihn
//     zurueck. Sonst gilt der neue Name.
//   - Schreiben setzt den neuen Namen und loescht danach den alten.
//   - Loeschen entfernt den alten und dann den neuen Namen.
// Bricht die App zwischen zwei Schritten ab, geht kein Wert verloren, der
// vorher gespeichert war: Steht unter dem alten Namen noch ein Wert, gilt er,
// und das naechste Lesen zieht ihn um. Ein Schreiben, das vor dem Loeschen des
// alten Namens abbricht, gilt dann als nicht geschehen.
//
// Das Loeschen meldet auf iOS nie einen Fehler: expo-secure-store wertet den
// Status von SecItemDelete nicht aus. Darum sieht der Helfer beim Schreiben
// und Loeschen danach nach und wirft, wenn unter dem Namen noch ein Wert
// steht. Ein solches Schreiben gilt ebenfalls als nicht geschehen. Wirft das
// Nachsehen selbst (das Lesen danach scheitert), kommt dieser Fehler beim
// Aufrufer an, obwohl Schreiben oder Loeschen gewirkt haben kann; das naechste
// Lesen liefert dann den neuen Stand. Auf Android wirft das Loeschen selbst,
// wenn es scheitert.
//
// Auf Android wirkt `keychainAccessible` nicht, und die Eintraege verlassen das
// Geraet ohnehin nicht (Schluessel im Android Keystore, Sicherung aus in
// app.json). Dort bleibt der alte Name, ohne Umzug.
//
// Alle Zugriffe auf denselben Namen laufen nacheinander. Sonst koennte ein
// Lesen, das gerade umzieht, einen zugleich geschriebenen Wert mit dem
// frueheren ueberschreiben.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

/** Endung des neuen Namens auf iOS. */
export const NEU_ENDUNG = '.geraet';

const NUR_GERAET: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

function mitUmzug(): boolean {
  return Platform.OS === 'ios';
}

function text(wert: unknown): string | null {
  return typeof wert === 'string' ? wert : null;
}

// Je Name die Kette der laufenden Zugriffe. Ein Eintrag faellt weg, sobald
// sein letzter Zugriff fertig ist.
const laufend = new Map<string, Promise<void>>();

function nacheinander<T>(name: string, schritt: () => Promise<T>): Promise<T> {
  const ergebnis = (laufend.get(name) ?? Promise.resolve()).then(schritt);
  const ende = ergebnis.then(
    () => undefined,
    () => undefined,
  );
  laufend.set(name, ende);
  void ende.then(() => {
    if (laufend.get(name) === ende) laufend.delete(name);
  });
  return ergebnis;
}

// Loescht den Namen; auf iOS sieht es danach nach (Kopf der Datei).
async function loeschenGeprueft(name: string): Promise<void> {
  await SecureStore.deleteItemAsync(name);
  if (mitUmzug() && text(await SecureStore.getItemAsync(name)) !== null) {
    throw new Error(`Schluesselbund: ${name} nicht geloescht`);
  }
}

// geraetLesen ohne die Reihe; nur aus einem Schritt der Reihe rufen.
async function lesen(name: string): Promise<string | null> {
  if (!mitUmzug()) return text(await SecureStore.getItemAsync(name));
  const alt = text(await SecureStore.getItemAsync(name));
  if (alt !== null) {
    try {
      await SecureStore.setItemAsync(name + NEU_ENDUNG, alt, NUR_GERAET);
      await SecureStore.deleteItemAsync(name);
    } catch {
      // Der alte Eintrag bleibt; das naechste Lesen versucht es wieder.
    }
    return alt;
  }
  return text(await SecureStore.getItemAsync(name + NEU_ENDUNG));
}

/** Liest den Eintrag; auf iOS zieht er einen alten Eintrag dabei um. */
export function geraetLesen(name: string): Promise<string | null> {
  return nacheinander(name, () => lesen(name));
}

/** So lange haelt ein Schritt von geraetSolange den Eintrag hoechstens fest. */
export const SCHRITT_FRIST_MS = 5_000;

/**
 * Fuehrt schritt aus, wenn der Eintrag genau wert ist. Bis schritt fertig ist,
 * hoechstens SCHRITT_FRIST_MS, warten alle anderen Zugriffe auf den Eintrag,
 * auch Schreiben und Loeschen. Danach wirft die Funktion, und die anderen
 * laufen weiter; abgebrochen ist schritt damit nicht, er kann noch wirken.
 * schritt darf selbst nicht auf diesen Eintrag zugreifen: Er wartete bis zur
 * Frist auf sich.
 */
export function geraetSolange(name: string, wert: string, schritt: () => Promise<void>): Promise<void> {
  return nacheinander(name, async () => {
    if ((await lesen(name)) !== wert) return;
    let uhr: ReturnType<typeof setTimeout> | undefined;
    const frist = new Promise<never>((_, wirf) => {
      uhr = setTimeout(() => wirf(new Error('Schritt am Geraetespeicher: Frist')), SCHRITT_FRIST_MS);
    });
    try {
      await Promise.race([schritt(), frist]);
    } finally {
      clearTimeout(uhr);
    }
  });
}

/** Schreibt den Eintrag mit WHEN_UNLOCKED_THIS_DEVICE_ONLY. */
export function geraetSchreiben(name: string, wert: string): Promise<void> {
  return nacheinander(name, async () => {
    if (!mitUmzug()) {
      await SecureStore.setItemAsync(name, wert, NUR_GERAET);
      return;
    }
    await SecureStore.setItemAsync(name + NEU_ENDUNG, wert, NUR_GERAET);
    await loeschenGeprueft(name);
  });
}

/** Loescht den Eintrag, auf iOS unter beiden Namen. */
export function geraetLoeschen(name: string): Promise<void> {
  return nacheinander(name, async () => {
    await loeschenGeprueft(name);
    if (mitUmzug()) await loeschenGeprueft(name + NEU_ENDUNG);
  });
}

/**
 * Zieht die genannten Eintraege auf iOS um, ohne den Wert herzugeben. Fuer
 * Eintraege, die die App selten liest. Wirft nie: ein Fehler laesst den alten
 * Eintrag stehen, der naechste Aufruf versucht es wieder.
 */
export async function geraetUmziehen(namen: readonly string[]): Promise<void> {
  if (!mitUmzug()) return;
  for (const name of namen) {
    try {
      await geraetLesen(name);
    } catch {
      // naechstes Mal
    }
  }
}
