import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import { CHAIN_ID_ALT, RPC_FALLBACKS, RPC_URL } from './config';
import { istAequitasChainId } from './kette';
import { signierChainId } from './ketteLive';
import { geraetLesen, geraetLoeschen, geraetSchreiben } from './geraetSpeicher';
import { ensureDeviceAuthentication } from './geraetesperre';
import { pqHashMerken } from './pq';
import { SendenUnklar, fehlerArt, knotenLehntAb } from './ueberweisung';
import { RESOURCES, gewaehlteTexte } from './i18n';

// Der private Schluessel der Wallet liegt unter einem von zwei Namen.
// expo-secure-store wertet requireAuthentication beim Lesen nicht aus: Ob das
// Lesen nach der Biometrie fragt, haengt allein daran, wie der Eintrag
// abgelegt wurde (iOS: get sucht zuerst einen Eintrag ohne Pflicht; Android:
// die Pflicht steht im Eintrag selbst).
//   WALLET_SECRET_BIO_KEY  nur mit Biometrie-Pflicht abgelegt. Das Lesen
//                          fragt selbst; unlockWallet fragt vorher nichts.
//   WALLET_SECRET_KEY      ohne Biometrie-Pflicht (Geraet ohne Biometrie)
//                          oder aus einer Version vor dem neuen Namen, mit
//                          oder ohne Pflicht. unlockWallet fragt vorher die
//                          Geraetesperre ab.
const WALLET_SECRET_KEY = 'aequitas_wallet_secret_v1';
const WALLET_SECRET_BIO_KEY = 'aequitas_wallet_secret_bio_v2';
const WALLET_ADDRESS_KEY = 'aequitas_wallet_address_v1';
const SICHERN = 'Sichere deine Aequitas Wallet';
const ENTSPERREN = 'Entsperre deine Aequitas Wallet';

export type WalletInfo = { address: string; mnemonic?: string };

type LocalSigner = ethers.Wallet | ethers.HDNodeWallet;

// Ohne Provider: ein entsperrter Schluessel kann so NIE ueber einen Provider
// mit fest eingebauter Chain-ID senden. Gesendet wird nur ueber
// sendeUeberweisung (Chain-ID live vom Knoten).
let cachedSigner: LocalSigner | null = null;

// Entsperren (unlockWallet), Anlegen (persistMnemonic, importWallet) und
// Entfernen (deleteWallet) laufen nacheinander, nie verschraenkt. Sonst
// koennte ein Umzug in unlockWallet den Schluessel nach dem Entfernen wieder
// ablegen oder den einer eben angelegten Wallet ueberschreiben, und zwei
// Entsperren fragten zweimal. Jeder Schritt endet: Die Aufrufe von
// expo-secure-store und expo-local-authentication enden mit einem Ergebnis
// oder einem Fehler, eine Abfrage, sobald die Person antwortet oder das
// System sie abbricht.
let reihe: Promise<unknown> = Promise.resolve();
function nacheinander<T>(schritt: () => Promise<T>): Promise<T> {
  const ergebnis = reihe.then(schritt);
  reihe = ergebnis.catch(() => undefined);
  return ergebnis;
}

// Woran ein Entsperren oder Anlegen merkt, dass waehrenddessen entfernt oder
// gesperrt wurde.
// - deleteWallet vergisst den entsperrten Schluessel und zaehlt `entfernt`
//   sofort beim Aufruf hoch, auch wenn es noch in der Reihe wartet. Ein
//   Entsperren, das vorher aufgerufen wurde, wirft dann (WALLET_ENTFERNT), ein
//   Anlegen behaelt den Schluessel nicht im Speicher. Nur diese beiden setzen
//   den entsperrten Schluessel, und was nach deleteWallet aufgerufen wird,
//   laeuft erst nach dem Loeschen. Bis dahin bleibt er also vergessen. Das
//   gilt auch fuer ein Entsperren oder Anlegen, das beim Aufruf von
//   deleteWallet noch in der Reihe wartet: Beide merken sich `entfernt` beim
//   eigenen Aufruf, nicht erst, wenn ihr Schritt an der Reihe ist.
// - lockWallet zaehlt `gesperrt` hoch, ausser waehrend einer Abfrage an die
//   Person: Die Abfrage schickt die App selbst kurz aus dem Vordergrund (iOS
//   meldet dann 'inactive'; Android vor Version 11 oeffnet fuer die
//   Geraetesperre eine eigene Ansicht und meldet 'background'), AppState ruft
//   dann lockWallet, und die Person antwortet erst danach. Wurde waehrend eines
//   Schritts sonst gesperrt, behaelt das Entsperren oder Anlegen den Schluessel
//   nicht im Speicher; unlockWallet gibt die Wallet fuer den laufenden Vorgang
//   trotzdem zurueck, und das naechste Entsperren fragt wieder. Kommt die
//   Meldung einer Abfrage erst nach deren Ende an, gilt dasselbe.
let entfernt = 0;
let gesperrt = 0;
let offeneAbfragen = 0;

/** Wartet auf eine Abfrage an die Person (Biometrie, Geraetesperre); siehe oben. */
async function abfrage<T>(f: () => Promise<T>): Promise<T> {
  offeneAbfragen++;
  try {
    return await f();
  } finally {
    offeneAbfragen--;
  }
}

/**
 * So lange wartet eine einzelne Anfrage an einen Knoten (Vorgabe von ethers:
 * 300 s): laenger, als ein Knoten auf den Leiter wartet (20 s), und kuerzer, als
 * die Wallet-Seite (60 s) und der Tresor (120 s) auf das ganze Senden warten. Vor
 * dem Einreichen laufen mehrere Anfragen; die Auszahlung eines Unternehmens hat
 * nur diese Frist.
 */
export const RPC_FRIST_MS = 45_000;

// Je Chain-ID die Knoten und ein Provider ueber alle, zum Lesen -- nur fuer IDs
// aus AEQUITAS_CHAIN_IDS, also hoechstens zwei Eintraege.
type Netzzugang = { lesen: ethers.AbstractProvider; knoten: ethers.JsonRpcProvider[] };
const zugang = new Map<number, Netzzugang>();

function zugangFuer(chainId: number): Netzzugang {
  if (!istAequitasChainId(chainId)) throw new Error('Chain-ID nicht im Aequitas-Netz');
  let z = zugang.get(chainId);
  if (!z) {
    const netz = ethers.Network.from(chainId);
    const knoten = [RPC_URL, ...RPC_FALLBACKS].map((url) => {
      const anfrage = new ethers.FetchRequest(url);
      anfrage.timeout = RPC_FRIST_MS;
      return new ethers.JsonRpcProvider(anfrage, netz, { staticNetwork: netz });
    });
    const lesen =
      knoten.length === 1
        ? knoten[0]
        : new ethers.FallbackProvider(
            knoten.map((provider, i) => ({ provider, priority: i + 1, weight: 1, stallTimeout: 4000 })),
            netz,
            { quorum: 1 }
          );
    z = { lesen, knoten };
    zugang.set(chainId, z);
  }
  return z;
}

/** The chain over JSON-RPC, NUR ZUM LESEN (Kontostand, Nonce). With
 * RPC_FALLBACKS set, a FallbackProvider with quorum 1: the first node that
 * answers wins, and a dead Contabo1 no longer takes the wallet down with it
 * (see config.ts). staticNetwork keeps ethers from probing eth_chainId first;
 * die Chain-ID darin ist fuers Lesen ohne Bedeutung. Nie einen Schluessel
 * damit verbinden: Senden geht nur ueber sendeUeberweisung. */
export function getProvider(): ethers.AbstractProvider {
  return zugangFuer(CHAIN_ID_ALT).lesen;
}

/**
 * Reicht die unterschriebene Ueberweisung bei allen Knoten gleichzeitig ein und
 * gibt ihren Hash zurueck, sobald ein Knoten ihn nennt. Nennt ihn keiner, wirft
 * es: Haben alle klar abgelehnt (knotenLehntAb), den Fehler eines Knotens, der
 * Ueberweisungen annimmt, sonst SendenUnklar. Nicht ueber broadcastTransaction
 * von ethers: Das wirft auch, wenn nur die Blockhoehe nicht zu lesen war, und
 * gibt von mehreren Knoten nur einen Fehler weiter.
 */
function einreichen(knoten: ethers.JsonRpcProvider[], unterschrieben: string): Promise<string> {
  const hash = ethers.Transaction.from(unterschrieben).hash!;
  return new Promise((gesendet, gescheitert) => {
    const fehler: unknown[] = [];
    for (const k of knoten) {
      k.send('eth_sendRawTransaction', [unterschrieben])
        .then((antwort: unknown) => {
          if (String(antwort).toLowerCase() !== hash) throw new Error('Der Knoten nennt einen anderen Hash');
          gesendet(hash);
        })
        .catch((e: unknown) => {
          if (fehler.push(e) < knoten.length) return;
          if (!fehler.every(knotenLehntAb)) gescheitert(new SendenUnklar(fehler.find(knotenLehntAb) ?? fehler[0]));
          else gescheitert(fehler.find((f) => fehlerArt(f) !== 'nichtAngenommen') ?? fehler[0]);
        });
    }
  });
}

/**
 * Sendet eine Ueberweisung mit der Chain-ID, die der Knoten JETZT meldet
 * (lib/ketteLive.ts: /api/status und eth_chainId, nur 1926 oder 19260930,
 * Pause vor dem Stichtag beachtet). Unklar -> wirft vor dem Signieren.
 * Der Provider traegt dieselbe ID; ethers lehnt eine abweichende ab. Scheitert
 * es vor dem Einreichen, ist nichts gesendet; danach gilt einreichen.
 */
export async function sendeUeberweisung(
  schluessel: LocalSigner,
  to: string,
  value: bigint,
  chainIdLesen: () => Promise<number> = () => signierChainId({ ueberweisung: true }),
): Promise<string> {
  const chainId = await chainIdLesen();
  if (!istAequitasChainId(chainId)) throw new Error('Chain-ID nicht im Aequitas-Netz');
  const { lesen, knoten } = zugangFuer(chainId);
  const verbunden = schluessel.connect(lesen);
  const { from: _absender, ...tx } = await verbunden.populateTransaction({ to, value, chainId: BigInt(chainId) });
  return einreichen(knoten, await verbunden.signTransaction(ethers.Transaction.from(tx)));
}

export async function hasStoredWallet(): Promise<boolean> {
  const addr = await geraetLesen(WALLET_ADDRESS_KEY);
  return !!addr;
}

/** Meldung von getStoredAddress, wenn der Eintrag keine Adresse ist; nennt den Eintrag nicht. */
export const ADRESSE_UNLESBAR = 'Gespeicherte Wallet-Adresse ist keine Adresse';
const ADRESSE = /^0x[0-9a-fA-F]{40}$/;

// null heisst: keine Wallet auf dem Geraet. Ein Eintrag, der keine Adresse
// ist, heisst das nicht; getStoredAddress wirft dann wie bei einem Lesefehler,
// und WalletContext zeigt nicht die Einrichtung.
export async function getStoredAddress(): Promise<string | null> {
  const adresse = await geraetLesen(WALLET_ADDRESS_KEY);
  if (adresse !== null && !ADRESSE.test(adresse)) throw new Error(ADRESSE_UNLESBAR);
  return adresse;
}

/** Meldung von persistWallet, wenn auf dem Geraet schon eine Wallet steht. */
export const WALLET_VORHANDEN = 'Auf dem Geraet steht schon eine Wallet';

// persistWallet ueberschreibt keine Wallet: Steht schon eine Adresse auf dem
// Geraet oder laesst sie sich nicht lesen, wirft es (WALLET_VORHANDEN bzw. den
// Lesefehler) und schreibt nichts. Sonst ersetzte etwa nach einem Lesefehler
// beim Start eine neue Wallet den vorhandenen Schluessel, und ohne gesicherte
// Phrase waere die alte verloren. Einen Schluessel ohne Adresse sieht diese
// Pruefung nicht (ihn zu lesen verlangte die Biometrie). So ein Rest bleibt,
// wenn ein frueheres Speichern nach dem Schluessel scheiterte (gemeldet) oder
// die App zwischen Schluessel und Adresse endete (Absturz, leerer Akku, vom
// System oder der Person beendet); die Adresse dieser Wallet hat die App dann
// nie gezeigt. Darum loescht persistWallet vor dem Schreiben den Schluessel
// unter beiden Namen (schluesselAblegen). Die Adresse schreibt es zuletzt:
// Scheitert das Ablegen des Schluessels (etwa, weil die Person unter Android
// die Biometrie abbricht), steht keine Adresse ohne Schluessel da.
async function persistWallet(privateKey: string, address: string) {
  if ((await geraetLesen(WALLET_ADDRESS_KEY)) !== null) throw new Error(WALLET_VORHANDEN);
  await schluesselAblegen(privateKey);
  await geraetSchreiben(WALLET_ADDRESS_KEY, address);
}

/**
 * Legt den Schluessel ab, die Adresse nicht. Ohne Biometrie fragt es zuerst
 * die Geraetesperre ab. Dann loescht es den Schluessel unter beiden Namen und
 * liest nach (schluesselLoeschen); scheitert das, wirft es und schreibt
 * nichts. Mit Biometrie legt es den Schluessel unter WALLET_SECRET_BIO_KEY
 * mit Pflicht ab, ohne Biometrie unter WALLET_SECRET_KEY.
 */
async function schluesselAblegen(privateKey: string): Promise<void> {
  const canBiometric = SecureStore.canUseBiometricAuthentication();
  if (!canBiometric) {
    await abfrage(() => ensureDeviceAuthentication(SICHERN));
  }
  await schluesselLoeschen(WALLET_SECRET_BIO_KEY);
  await schluesselLoeschen(WALLET_SECRET_KEY);
  if (canBiometric) {
    await abfrage(() => mitBiometrieAblegen(privateKey));
  } else {
    await SecureStore.setItemAsync(WALLET_SECRET_KEY, privateKey, {
      requireAuthentication: false,
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }
}

/** Legt den Schluessel unter WALLET_SECRET_BIO_KEY mit Biometrie-Pflicht ab
 *  (unter Android fragt schon das Schreiben nach der Biometrie). */
async function mitBiometrieAblegen(privateKey: string): Promise<void> {
  await SecureStore.setItemAsync(WALLET_SECRET_BIO_KEY, privateKey, {
    requireAuthentication: true,
    authenticationPrompt: SICHERN,
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

/**
 * Loescht einen Eintrag des Schluessels und liest danach nach; ist er noch
 * da, wirft die Funktion. Unter iOS meldet expo-secure-store ein gescheitertes
 * Loeschen sonst nicht (unter Android wirft schon das Loeschen). Nach einem
 * gelungenen Loeschen ist kein Eintrag mehr da, und das Nachlesen fragt
 * nichts ab. Ist ein Eintrag mit Biometrie-Pflicht geblieben, fragt das
 * Geraet beim Nachlesen nach der Biometrie; die Funktion wirft so oder so.
 */
async function schluesselLoeschen(name: string): Promise<void> {
  await SecureStore.deleteItemAsync(name);
  if ((await SecureStore.getItemAsync(name)) !== null) {
    throw new Error('Schluesselbund: Schluessel der Wallet nicht geloescht');
  }
}

/** Generates a mnemonic without touching storage, so the UI can show it for backup before committing. */
export function generateMnemonic(): string {
  const wallet = ethers.Wallet.createRandom();
  if (!wallet.mnemonic) throw new Error('Mnemonic generation failed');
  return wallet.mnemonic.phrase;
}

/**
 * Legt die Wallet ab (persistWallet), in der Reihe (nacheinander). Den
 * Schluessel behaelt es nur im Speicher, wenn seit dem Aufruf nicht entfernt
 * und waehrend des Schritts nicht gesperrt wurde (Zaehler oben).
 */
function ablegen(wallet: LocalSigner): Promise<void> {
  const entferntVorher = entfernt;
  return nacheinander(async () => {
    const gesperrtVorher = gesperrt;
    await persistWallet(wallet.privateKey, wallet.address);
    if (entfernt === entferntVorher && gesperrt === gesperrtVorher) cachedSigner = wallet;
  });
}

/** Persists a wallet derived from a (usually freshly generated + user-confirmed) mnemonic. */
export async function persistMnemonic(mnemonic: string): Promise<WalletInfo> {
  const wallet = ethers.Wallet.fromPhrase(mnemonic.trim().toLowerCase());
  await ablegen(wallet);
  pqSpaeterMerken(mnemonic, wallet.address);
  return { address: wallet.address, mnemonic };
}

export async function createWallet(): Promise<WalletInfo> {
  return persistMnemonic(generateMnemonic());
}

/** Meldung von importWallet, wenn die Eingabe weder Phrase noch privater Schluessel ist. */
export const EINGABE_UNGUELTIG = 'Eingabe ist weder Phrase noch privater Schluessel';

/** Eine gelesene Eingabe: die Phrase, falls es eine ist, und ihre Konten (ein privater Schluessel hat nur eines). */
type Eingabe = { phrase: string | null; konten: number; konto: (i: number) => LocalSigner };

/** So viele Konten einer Phrase sieht kontoZu durch (m/44'/60'/0'/0/0 bis 9, wie MetaMask zaehlt). */
export const KONTEN_JE_PHRASE = 10;

/** Liest die Eingabe (Phrase oder privater Schluessel). konto(0) ist die Wallet, die importWallet ablegt. */
function ausEingabe(secret: string): Eingabe {
  const trimmed = secret.trim();
  const looksLikeMnemonic = trimmed.split(/\s+/).length >= 12;
  try {
    if (looksLikeMnemonic) {
      const konten = ethers.HDNodeWallet.fromPhrase(trimmed.toLowerCase(), '', "m/44'/60'/0'/0");
      return { phrase: trimmed, konten: KONTEN_JE_PHRASE, konto: (i) => konten.deriveChild(i) };
    }
    const wallet = new ethers.Wallet(trimmed.startsWith('0x') ? trimmed : '0x' + trimmed);
    return { phrase: null, konten: 1, konto: () => wallet };
  } catch {
    throw new Error(EINGABE_UNGUELTIG);
  }
}

/**
 * Das Konto der Eingabe mit dieser Adresse und seine Nummer (0 = das erste);
 * wirft EINGABE_FREMD, wenn keines passt. Ein weiteres Konto einer Phrase
 * kommt ohne sie zurueck, wie aus einem privaten Schluessel: Tresor und
 * Quantenschutz dieser App gehoeren immer zum ersten Konto einer Phrase.
 */
function kontoZu(e: Eingabe, adresse: string): { wallet: LocalSigner; nummer: number } {
  for (let nummer = 0; nummer < e.konten; nummer++) {
    const wallet = e.konto(nummer);
    if (wallet.address.toLowerCase() !== adresse.toLowerCase()) continue;
    return { wallet: nummer === 0 ? wallet : new ethers.Wallet(wallet.privateKey), nummer };
  }
  throw new Error(EINGABE_FREMD);
}

// Ist die Eingabe weder Phrase noch privater Schluessel, wirft importWallet
// einen Fehler mit EINGABE_UNGUELTIG und speichert nichts; die Meldung von
// ethers geht nicht weiter. Jeder andere Fehler (etwa beim Speichern auf dem
// Geraet) kommt unveraendert beim Aufrufer an.
export async function importWallet(secret: string): Promise<WalletInfo> {
  const { konto, phrase } = ausEingabe(secret);
  const wallet = konto(0);
  await ablegen(wallet);
  if (phrase !== null) pqSpaeterMerken(phrase, wallet.address);
  return { address: wallet.address };
}

/** Meldung von schluesselWiederherstellen und verbundeneImportieren, wenn die Eingabe zu einer anderen Wallet gehoert. */
export const EINGABE_FREMD = 'Eingabe gehoert nicht zu dieser Wallet';

/**
 * Holt die per WalletConnect verbundene Wallet in die App: Gehoert die Eingabe
 * (Phrase oder privater Schluessel) zu adresse, legt es sie ab wie
 * importWallet; sonst wirft es EINGABE_FREMD, vor jedem Schreiben. So liegt
 * danach nie eine andere Wallet in der App als die, die die Person sieht.
 * konto ist die Nummer des Kontos der Phrase (kontoZu).
 */
export async function verbundeneImportieren(secret: string, adresse: string): Promise<{ address: string; konto: number }> {
  const eingabe = ausEingabe(secret);
  const { wallet, nummer } = kontoZu(eingabe, adresse);
  await ablegen(wallet);
  if (eingabe.phrase !== null && nummer === 0) pqSpaeterMerken(eingabe.phrase, wallet.address);
  return { address: wallet.address, konto: nummer };
}

/**
 * Legt den Schluessel der Wallet auf diesem Geraet neu ab, aus der Phrase
 * oder dem privaten Schluessel; die gespeicherte Adresse bleibt. Das ist der
 * Weg nach SCHLUESSEL_WEG (etwa nach einer Aenderung der Biometrie). Bei einer
 * Phrase darf die Wallet auch eines ihrer weiteren Konten sein (kontoZu).
 *
 * Es laeuft in der Reihe (nacheinander). Steht keine Adresse auf dem Geraet,
 * wirft es KEINE_WALLET, gehoert die Eingabe zu einer anderen Adresse,
 * EINGABE_FREMD; beides vor jedem Schreiben. Wurde nach dem Aufruf die
 * Wallet entfernt (deleteWallet), wirft es WALLET_ENTFERNT, ebenfalls vor
 * jedem Schreiben. Sonst legt es den Schluessel ab wie das Anlegen
 * (schluesselAblegen: alter Eintrag unter beiden Namen weg, neuer Eintrag).
 * Scheitert das Ablegen nach dem Loeschen, ist kein Schluessel mehr da; die
 * Person kann es mit derselben Eingabe wiederholen. Den Schluessel behaelt es
 * im Speicher wie ablegen.
 */
export async function schluesselWiederherstellen(secret: string): Promise<WalletInfo> {
  const eingabe = ausEingabe(secret);
  const entferntVorher = entfernt;
  const { wallet, nummer } = await nacheinander(async () => {
    const gesperrtVorher = gesperrt;
    const adresse = await getStoredAddress();
    if (adresse === null) throw new Error(KEINE_WALLET);
    const gefunden = kontoZu(eingabe, adresse);
    if (entfernt !== entferntVorher) throw new Error(WALLET_ENTFERNT);
    await schluesselAblegen(gefunden.wallet.privateKey);
    if (entfernt === entferntVorher && gesperrt === gesperrtVorher) cachedSigner = gefunden.wallet;
    return gefunden;
  });
  if (eingabe.phrase !== null && nummer === 0) pqSpaeterMerken(eingabe.phrase, wallet.address);
  return { address: wallet.address };
}

// Quantenschutz (lib/pq.ts): solange die Seed-Phrase ohnehin da ist, den Hash
// des ML-DSA-Schluessels merken -- danach ist die Phrase weg. Nicht im
// Vordergrund (Ableitung dauert auf dem Telefon einen Moment); scheitert es,
// fragt die App spaeter einmal nach der Phrase.
function pqSpaeterMerken(phrase: string, address: string) {
  setTimeout(() => {
    void pqHashMerken(phrase, address);
  }, 0);
}

/** Meldung von unlockWallet und schluesselWiederherstellen, wenn auf dem Geraet keine Adresse einer Wallet steht. */
export const KEINE_WALLET = 'Keine Wallet auf diesem Gerät gefunden';
/**
 * Meldung von unlockWallet, wenn die Adresse da ist, aber unter keinem der
 * beiden Namen ein Schluessel zu lesen ist. Das Geraet macht einen Schluessel
 * mit Biometrie-Pflicht ungueltig, wenn sich die Biometrie aendert; das Lesen
 * gibt dann nichts zurueck. Die Meldung sagt der Person, was zu tun ist, weil
 * viele Seiten den Text des Fehlers zeigen. Darum wirft unlockWallet sie in
 * der gewaehlten Sprache (wallet.schluesselWeg, gewaehlteTexte); die
 * Konstante ist der deutsche Text.
 */
export const SCHLUESSEL_WEG = RESOURCES.de.wallet.schluesselWeg;
/** Meldung von unlockWallet, wenn der Schluessel auf dem Geraet nicht zur gespeicherten Adresse gehoert. */
export const SCHLUESSEL_FREMD = 'Schluessel auf dem Geraet gehoert nicht zur Wallet';
/** Meldung von unlockWallet, wenn der Eintrag kein privater Schluessel ist; nennt den Eintrag nicht. */
export const SCHLUESSEL_UNLESBAR = 'Gespeicherter Schluessel der Wallet ist kein Schluessel';
const SCHLUESSEL = /^(0x)?[0-9a-fA-F]{64}$/;

/**
 * Entsperrt die Wallet. Zuerst liest die Funktion WALLET_SECRET_BIO_KEY, auch
 * wenn das Geraet gerade keine Biometrie kann: Der Eintrag liegt nur mit
 * Biometrie-Pflicht da, und das Lesen fragt selbst; geht die Biometrie gerade
 * nicht, scheitert es. Bricht die Person dort ab oder scheitert das Lesen,
 * wirft die Funktion und liest nichts weiter; sie meldet dann nicht
 * KEINE_WALLET, denn die Wallet liegt ja da. Fehlt der Eintrag, fragt sie erst
 * die Geraetesperre ab (ensureDeviceAuthentication, Biometrie oder Code) und
 * liest dann WALLET_SECRET_KEY: Dort kann der Schluessel ohne Pflicht liegen,
 * und das Lesen fragte sonst nichts. Fehlt auch dieser Eintrag, wirft sie
 * SCHLUESSEL_WEG in der gewaehlten Sprache (die Adresse steht ja da) und
 * legt nichts neu an; den Schluessel legt nur schluesselWiederherstellen mit
 * der Eingabe der Person neu ab.
 *
 * Der Eintrag muss ein privater Schluessel sein (sonst SCHLUESSEL_UNLESBAR; die
 * Meldung nennt den Eintrag nicht, anders als die von ethers) und zur
 * gespeicherten Adresse gehoeren (sonst SCHLUESSEL_FREMD); sonst entsperrt die
 * Funktion nichts. Kam er vom alten Namen und kann das Geraet Biometrie, zieht
 * sie ihn danach um (schluesselUmziehen); ab dann fragt das Entsperren nur noch
 * einmal.
 *
 * Das Entsperren laeuft in der Reihe (nacheinander), nach allem, was vorher
 * aufgerufen wurde; ist der Schluessel dann schon entsperrt, fragt es nichts.
 * Wurde nach dem Aufruf die Wallet entfernt (deleteWallet), wirft es
 * WALLET_ENTFERNT, vor jeder Abfrage, vor dem Umzug und am Ende. Wurde
 * waehrend des Schritts ausserhalb einer Abfrage gesperrt (lockWallet), gibt
 * es die Wallet zurueck, behaelt den Schluessel aber nicht im Speicher
 * (Zaehler oben).
 */
export function unlockWallet(): Promise<LocalSigner> {
  const entferntVorher = entfernt;
  return nacheinander(() => entsperren(entferntVorher));
}

/** Meldung von unlockWallet und schluesselWiederherstellen, wenn die Wallet nach dem Aufruf entfernt wurde. */
export const WALLET_ENTFERNT = 'Wallet wurde waehrenddessen entfernt';

async function entsperren(entferntVorher: number): Promise<LocalSigner> {
  const nochDa = () => {
    if (entfernt !== entferntVorher) throw new Error(WALLET_ENTFERNT);
  };
  if (cachedSigner) return cachedSigner;
  const gesperrtVorher = gesperrt;
  const adresse = await getStoredAddress();
  if (adresse === null) throw new Error(KEINE_WALLET);
  nochDa();
  let privateKey = await abfrage(() => SecureStore.getItemAsync(WALLET_SECRET_BIO_KEY, { authenticationPrompt: ENTSPERREN }));
  const vomAltenNamen = privateKey === null;
  if (privateKey === null) {
    // Ohne diese Abfrage kaeme ein Schluessel ohne Biometrie-Pflicht (Geraet
    // ohne Biometrie beim Anlegen, oder eine Version vor WALLET_SECRET_BIO_KEY)
    // ohne jede Frage heraus; siehe ensureDeviceAuthentication.
    nochDa();
    await abfrage(() => ensureDeviceAuthentication(ENTSPERREN));
    nochDa();
    privateKey = await abfrage(() => SecureStore.getItemAsync(WALLET_SECRET_KEY, { authenticationPrompt: ENTSPERREN }));
    if (privateKey === null) throw new Error(gewaehlteTexte().wallet.schluesselWeg);
  }
  if (!SCHLUESSEL.test(privateKey)) throw new Error(SCHLUESSEL_UNLESBAR);
  const wallet = new ethers.Wallet(privateKey);
  if (wallet.address.toLowerCase() !== adresse.toLowerCase()) throw new Error(SCHLUESSEL_FREMD);
  nochDa();
  if (vomAltenNamen && SecureStore.canUseBiometricAuthentication()) await schluesselUmziehen(wallet.privateKey);
  nochDa();
  if (gesperrt === gesperrtVorher) cachedSigner = wallet;
  return wallet;
}

/**
 * Zieht den Schluessel vom alten Namen zu WALLET_SECRET_BIO_KEY um: erst mit
 * Biometrie-Pflicht ablegen, dann den alten Eintrag loeschen und nachlesen.
 * Die Person hat die Geraetesperre schon bestaetigt, und der Schluessel
 * gehoert zur Adresse. Scheitert das Ablegen (unter Android fragt das
 * Schreiben nach der Biometrie; bricht die Person ab, wirft es), bleibt alles
 * wie vorher, und das naechste Entsperren versucht es wieder. Scheitert danach
 * das Loeschen, bleibt der alte Eintrag stehen; unlockWallet liest ihn nur
 * noch nach der Geraetesperre, und nur, wenn der neue fehlt. Beides haelt das
 * Entsperren nicht auf.
 */
async function schluesselUmziehen(privateKey: string): Promise<void> {
  try {
    await abfrage(() => mitBiometrieAblegen(privateKey));
  } catch {
    return;
  }
  try {
    await schluesselLoeschen(WALLET_SECRET_KEY);
  } catch {
    // Der alte Eintrag bleibt hinter der Geraetesperre (siehe oben).
  }
}

/**
 * Der schon entsperrte Schluessel oder null -- fragt NIE nach Biometrie
 * (fuer die Automatik im Quantengeld, lib/quantenSAutomatik.ts).
 */
export function entsperrterSchluessel(): { privateKey: string } | null {
  return cachedSigner ? { privateKey: cachedSigner.privateKey } : null;
}

/**
 * Drops the in-memory unlocked signer; the next operation will re-prompt.
 * Ausserhalb einer Abfrage an die Person zaehlt es `gesperrt` hoch, damit ein
 * laufendes Entsperren oder Anlegen den Schluessel danach nicht behaelt
 * (Zaehler oben).
 */
export function lockWallet() {
  cachedSigner = null;
  if (offeneAbfragen === 0) gesperrt++;
}

// FIX (Monster Audit follow-up, 2026-07-12, P1): lockWallet existed but
// nothing ever called it — unlockWallet's cachedSigner check meant the
// biometric prompt only ever fired once per process lifetime, not once per
// use. RN doesn't tear down the JS context on backgrounding, so a signed-in
// session stayed unlocked indefinitely across background/foreground cycles:
// anyone with physical access to the phone while the app was still in
// Recents (no fresh unlock) could sign a transaction with zero further
// authentication, defeating the point of a "biometric-gated" wallet. Locking
// on every transition out of 'active' (background AND the transient
// 'inactive' state iOS uses for app-switcher/control-center) is the
// conservative choice for a wallet holding real funds — matches common
// banking-app UX of re-authenticating on every return, not after some grace
// period.
AppState.addEventListener('change', (nextState) => {
  if (nextState !== 'active') {
    lockWallet();
  }
});

// Loescht erst den Schluessel unter beiden Namen, dann die Adresse, und liest
// bei jedem Eintrag nach, dass er weg ist (schluesselLoeschen, geraetLoeschen;
// unter iOS meldet expo-secure-store ein gescheitertes Loeschen sonst nicht).
// Scheitert ein Loeschen, wirft die Funktion, und die Wallet bleibt angezeigt,
// damit die Person es noch einmal versuchen kann. Den entsperrten Schluessel
// vergisst die Funktion sofort beim Aufruf, in jedem Fall; bis zum Loeschen
// setzt ihn nichts wieder (Zaehler oben). Nach dem Loeschen, auch einem
// gescheiterten, vergisst sie ihn noch einmal. Das ist nur eine zweite
// Sicherung; die Zaehler sorgen schon dafuer, dass nichts ihn bis dahin
// setzt. Sie zaehlt `entfernt` sofort hoch (ein laufendes oder in der Reihe
// wartendes Entsperren wirft dann WALLET_ENTFERNT) und loescht in der Reihe,
// also erst nach einem laufenden Entsperren samt Umzug oder Anlegen (Zaehler
// und Reihe oben).
export async function deleteWallet(): Promise<void> {
  cachedSigner = null;
  entfernt++;
  await nacheinander(async () => {
    try {
      await schluesselLoeschen(WALLET_SECRET_BIO_KEY);
      await schluesselLoeschen(WALLET_SECRET_KEY);
      await geraetLoeschen(WALLET_ADDRESS_KEY);
    } finally {
      cachedSigner = null;
    }
  });
}

/**
 * Signs a message the same way MetaMask's personal_sign does: a plain-text
 * string is signed as UTF-8, but a "0x..."-hex string is signed as its raw
 * bytes. This disambiguation matters because aequitas-dapp.html's
 * registration flow passes an already-hashed "0x"+64-hex-char digest
 * (messageHash) through personal_sign expecting the latter — ethers'
 * Wallet.signMessage always treats a JS string as UTF-8 text unless told
 * otherwise, which would silently sign the wrong bytes for that case.
 */
export async function signMessage(message: string): Promise<string> {
  const wallet = await unlockWallet();
  const isHex = /^0x[0-9a-fA-F]+$/.test(message);
  return wallet.signMessage(isHex ? ethers.getBytes(message) : message);
}

/** EIP-712-Unterschrift mit dem App-Schluessel (v 27/28, niedriges s). */
export async function signTypedData(
  domain: ethers.TypedDataDomain,
  types: Record<string, readonly ethers.TypedDataField[]>,
  message: Record<string, unknown>,
): Promise<string> {
  const wallet = await unlockWallet();
  return wallet.signTypedData(domain, types as Record<string, ethers.TypedDataField[]>, message);
}

export async function sendAEQ(to: string, amountWei: bigint): Promise<string> {
  const wallet = await unlockWallet();
  return sendeUeberweisung(wallet, to, amountWei);
}

export async function getNativeBalance(address: string): Promise<bigint> {
  return getProvider().getBalance(address);
}
