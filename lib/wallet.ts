import { AppState } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import { CHAIN_ID_ALT, RPC_FALLBACKS, RPC_URL } from './config';
import { istAequitasChainId } from './kette';
import { signierChainId } from './ketteLive';
import { geraetLesen, geraetLoeschen, geraetSchreiben } from './geraetSpeicher';
import { pqHashMerken } from './pq';

const WALLET_SECRET_KEY = 'aequitas_wallet_secret_v1';
const WALLET_ADDRESS_KEY = 'aequitas_wallet_address_v1';

export type WalletInfo = { address: string; mnemonic?: string };

type LocalSigner = ethers.Wallet | ethers.HDNodeWallet;

// Ohne Provider: ein entsperrter Schluessel kann so NIE ueber einen Provider
// mit fest eingebauter Chain-ID senden. Gesendet wird nur ueber
// sendeUeberweisung (Chain-ID live vom Knoten).
let cachedSigner: LocalSigner | null = null;
// Je Chain-ID ein Provider -- nur fuer IDs aus AEQUITAS_CHAIN_IDS, also
// hoechstens zwei Eintraege.
const provider = new Map<number, ethers.AbstractProvider>();

function providerFuer(chainId: number): ethers.AbstractProvider {
  if (!istAequitasChainId(chainId)) throw new Error('Chain-ID nicht im Aequitas-Netz');
  let p = provider.get(chainId);
  if (!p) {
    const netz = ethers.Network.from(chainId);
    const einzel = (url: string) => new ethers.JsonRpcProvider(url, netz, { staticNetwork: netz });
    if (RPC_FALLBACKS.length === 0) {
      p = einzel(RPC_URL);
    } else {
      p = new ethers.FallbackProvider(
        [RPC_URL, ...RPC_FALLBACKS].map((url, i) => ({ provider: einzel(url), priority: i + 1, weight: 1, stallTimeout: 4000 })),
        netz,
        { quorum: 1 }
      );
    }
    provider.set(chainId, p);
  }
  return p;
}

/** The chain over JSON-RPC, NUR ZUM LESEN (Kontostand, Nonce). With
 * RPC_FALLBACKS set, a FallbackProvider with quorum 1: the first node that
 * answers wins, and a dead Contabo1 no longer takes the wallet down with it
 * (see config.ts). staticNetwork keeps ethers from probing eth_chainId first;
 * die Chain-ID darin ist fuers Lesen ohne Bedeutung. Nie einen Schluessel
 * damit verbinden: Senden geht nur ueber sendeUeberweisung. */
export function getProvider(): ethers.AbstractProvider {
  return providerFuer(CHAIN_ID_ALT);
}

/**
 * Sendet eine Ueberweisung mit der Chain-ID, die der Knoten JETZT meldet
 * (lib/ketteLive.ts: /api/status und eth_chainId, nur 1926 oder 19260930,
 * Pause vor dem Stichtag beachtet). Unklar -> wirft vor dem Signieren.
 * Der Provider traegt dieselbe ID; ethers lehnt eine abweichende ab.
 */
export async function sendeUeberweisung(
  schluessel: LocalSigner,
  to: string,
  value: bigint,
  chainIdLesen: () => Promise<number> = () => signierChainId({ ueberweisung: true }),
): Promise<string> {
  const chainId = await chainIdLesen();
  if (!istAequitasChainId(chainId)) throw new Error('Chain-ID nicht im Aequitas-Netz');
  const tx = await schluessel.connect(providerFuer(chainId)).sendTransaction({ to, value, chainId: BigInt(chainId) });
  return tx.hash;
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

// SECURITY FIX (P1): expo-secure-store's own `requireAuthentication` gate
// (used below) is biometric-ONLY, not "biometric or device passcode" --
// verified against the installed expo-secure-store@15.0.8 native source:
// iOS locks the Keychain item with the `.biometryCurrentSet` SecAccessControl
// flag (biometry, no passcode fallback -- see
// node_modules/expo-secure-store/ios/SecureStoreModule.swift), and Android's
// AuthenticationHelper.assertBiometricsSupport() throws outright if no
// biometric is enrolled (see .../android/.../AuthenticationHelper.kt), it
// never falls back to the lock-screen PIN/pattern/password. So on a
// passcode-only device (no biometric hardware/enrollment),
// canUseBiometricAuthentication() is false and `requireAuthentication` here
// was set to false too -- meaning the private key was handed back with NO
// prompt of any kind. Simply forcing `requireAuthentication: true`
// unconditionally is NOT the fix: on those same passcode-only devices it
// would make SecureStore itself throw (key generation/read requires
// biometrics to exist at all), breaking wallet creation/unlock entirely.
// Instead, close the gap with expo-local-authentication (already a project
// dependency, already configured via the `expo-local-authentication` app.json
// plugin + USE_BIOMETRIC/USE_FINGERPRINT permissions), whose
// `authenticateAsync({ disableDeviceFallback: false })` genuinely does
// "biometric OR device passcode" on both platforms -- confirmed via native
// source: iOS uses LAPolicyDeviceOwnerAuthentication (falls back to passcode
// when biometry unavailable/unenrolled) and Android's allowedAuthenticators
// includes BiometricManager.Authenticators.DEVICE_CREDENTIAL (see
// node_modules/expo-local-authentication/android/.../LocalAuthenticationModule.kt).
// Used only as a supplementary gate when SecureStore's own biometric prompt
// isn't available -- the existing biometric path is untouched.
export async function ensureDeviceAuthentication(promptMessage: string): Promise<void> {
  const enrolledLevel = await LocalAuthentication.getEnrolledLevelAsync();
  if (enrolledLevel === LocalAuthentication.SecurityLevel.NONE) {
    // Device has no lock screen configured at all (no PIN/pattern/password,
    // no biometric) -- there is nothing to authenticate against, same as
    // the OS itself would allow. Not a gap we can close from the app.
    return;
  }
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    disableDeviceFallback: false,
  });
  if (!result.success) {
    throw new Error('Authentifizierung erforderlich, um auf die Wallet zuzugreifen');
  }
}

/** Meldung von persistWallet, wenn auf dem Geraet schon eine Wallet steht. */
export const WALLET_VORHANDEN = 'Auf dem Geraet steht schon eine Wallet';

// persistWallet ueberschreibt keine Wallet: Steht schon eine Adresse auf dem
// Geraet oder laesst sie sich nicht lesen, wirft es (WALLET_VORHANDEN bzw. den
// Lesefehler) und schreibt nichts. Sonst ersetzte etwa nach einem Lesefehler
// beim Start eine neue Wallet den vorhandenen Schluessel, und ohne gesicherte
// Phrase waere die alte verloren. Einen Schluessel ohne Adresse sieht diese
// Pruefung nicht (ihn zu lesen verlangte die Biometrie); ein spaeteres
// Anlegen oder Importieren ueberschreibt ihn. So ein Rest bleibt nur in drei
// Faellen: Ein frueheres Speichern scheiterte nach dem Schluessel, und das
// hat die App gemeldet. Oder die App endete zwischen Schluessel und Adresse
// (Absturz, leerer Akku, vom System oder der Person beendet), ohne Meldung;
// die Adresse dieser Wallet hat die App dann nie gespeichert und nie als
// Wallet gezeigt, und die Person hatte die Eingabe oder hat die Sicherung der
// Phrase bestaetigt. Oder auf iOS scheiterte beim Entfernen der Wallet allein
// das Loeschen des Schluessels, ohne Meldung (deleteWallet); die Person
// wollte die Wallet dann ohnehin entfernen.
async function persistWallet(privateKey: string, address: string) {
  if ((await geraetLesen(WALLET_ADDRESS_KEY)) !== null) throw new Error(WALLET_VORHANDEN);
  const canBiometric = SecureStore.canUseBiometricAuthentication();
  if (!canBiometric) {
    await ensureDeviceAuthentication('Sichere deine Aequitas Wallet');
  }
  await SecureStore.setItemAsync(WALLET_SECRET_KEY, privateKey, {
    requireAuthentication: canBiometric,
    authenticationPrompt: 'Sichere deine Aequitas Wallet',
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  await geraetSchreiben(WALLET_ADDRESS_KEY, address);
}

/** Generates a mnemonic without touching storage, so the UI can show it for backup before committing. */
export function generateMnemonic(): string {
  const wallet = ethers.Wallet.createRandom();
  if (!wallet.mnemonic) throw new Error('Mnemonic generation failed');
  return wallet.mnemonic.phrase;
}

/** Persists a wallet derived from a (usually freshly generated + user-confirmed) mnemonic. */
export async function persistMnemonic(mnemonic: string): Promise<WalletInfo> {
  const wallet = ethers.Wallet.fromPhrase(mnemonic.trim().toLowerCase());
  await persistWallet(wallet.privateKey, wallet.address);
  cachedSigner = wallet;
  pqSpaeterMerken(mnemonic, wallet.address);
  return { address: wallet.address, mnemonic };
}

export async function createWallet(): Promise<WalletInfo> {
  return persistMnemonic(generateMnemonic());
}

/** Meldung von importWallet, wenn die Eingabe weder Phrase noch privater Schluessel ist. */
export const EINGABE_UNGUELTIG = 'Eingabe ist weder Phrase noch privater Schluessel';

// Ist die Eingabe weder Phrase noch privater Schluessel, wirft importWallet
// einen Fehler mit EINGABE_UNGUELTIG und speichert nichts; die Meldung von
// ethers geht nicht weiter. Jeder andere Fehler (etwa beim Speichern auf dem
// Geraet) kommt unveraendert beim Aufrufer an.
export async function importWallet(secret: string): Promise<WalletInfo> {
  const trimmed = secret.trim();
  const looksLikeMnemonic = trimmed.split(/\s+/).length >= 12;
  let wallet: ethers.Wallet | ethers.HDNodeWallet;
  try {
    wallet = looksLikeMnemonic
      ? ethers.Wallet.fromPhrase(trimmed.toLowerCase())
      : new ethers.Wallet(trimmed.startsWith('0x') ? trimmed : '0x' + trimmed);
  } catch {
    throw new Error(EINGABE_UNGUELTIG);
  }
  await persistWallet(wallet.privateKey, wallet.address);
  cachedSigner = wallet;
  if (looksLikeMnemonic) pqSpaeterMerken(trimmed, wallet.address);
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

/** Unlocks the stored wallet, prompting for biometrics/device credential if the device supports it. */
export async function unlockWallet(): Promise<LocalSigner> {
  if (cachedSigner) return cachedSigner;
  const canBiometric = SecureStore.canUseBiometricAuthentication();
  if (!canBiometric) {
    // See ensureDeviceAuthentication()'s comment above persistWallet: this
    // is the highest-severity fix in this file -- without it, a device with
    // no biometric hardware/enrollment returned the private key with zero
    // authentication of any kind.
    await ensureDeviceAuthentication('Entsperre deine Aequitas Wallet');
  }
  const privateKey = await SecureStore.getItemAsync(WALLET_SECRET_KEY, {
    requireAuthentication: canBiometric,
    authenticationPrompt: 'Entsperre deine Aequitas Wallet',
  });
  if (!privateKey) throw new Error('Keine Wallet auf diesem Gerät gefunden');
  const wallet = new ethers.Wallet(privateKey);
  cachedSigner = wallet;
  return wallet;
}

/**
 * Der schon entsperrte Schluessel oder null -- fragt NIE nach Biometrie
 * (fuer die Automatik im Quantengeld, lib/quantenSAutomatik.ts).
 */
export function entsperrterSchluessel(): { privateKey: string } | null {
  return cachedSigner ? { privateKey: cachedSigner.privateKey } : null;
}

/** Drops the in-memory unlocked signer; the next operation will re-prompt. */
export function lockWallet() {
  cachedSigner = null;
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

// Loescht erst den Schluessel, dann die Adresse. Meldet ein Loeschen einen
// Fehler, wirft die Funktion, und die Wallet bleibt angezeigt, damit die Person
// es noch einmal versuchen kann. Auf Android wirft deleteItemAsync bei beiden,
// wenn das Loeschen scheitert. Auf iOS meldet das Loeschen des Schluessels
// selbst keinen Fehler; dort prueft nur geraetLoeschen nach, dass die Adresse
// weg ist. Scheitert auf iOS allein das Loeschen des Schluessels, verschwindet
// die Wallet aus der App, der Schluessel bleibt aber im Schluesselbund: nur auf
// diesem Geraet und, wenn das Geraet beim Anlegen Biometrie konnte, hinter ihr.
// Den entsperrten Schluessel vergisst die Funktion in jedem Fall.
export async function deleteWallet() {
  try {
    await SecureStore.deleteItemAsync(WALLET_SECRET_KEY);
    await geraetLoeschen(WALLET_ADDRESS_KEY);
  } finally {
    cachedSigner = null;
  }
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
