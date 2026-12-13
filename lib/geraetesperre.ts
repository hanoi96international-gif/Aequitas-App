// Abfrage der Geraetesperre (Biometrie oder Code des Geraets).
import * as LocalAuthentication from 'expo-local-authentication';

// SECURITY FIX (P1): expo-secure-store's own `requireAuthentication` gate
// is biometric-ONLY, not "biometric or device passcode" --
// verified against the installed expo-secure-store@15.0.8 native source:
// iOS locks the Keychain item with the `.biometryCurrentSet` SecAccessControl
// flag (biometry, no passcode fallback -- see
// node_modules/expo-secure-store/ios/SecureStoreModule.swift), and Android's
// AuthenticationHelper.assertBiometricsSupport() throws outright if no
// biometric is enrolled (see .../android/.../AuthenticationHelper.kt), it
// never falls back to the lock-screen PIN/pattern/password. So on a
// passcode-only device (no biometric hardware/enrollment),
// canUseBiometricAuthentication() is false, and an entry written with
// `requireAuthentication: canUseBiometricAuthentication()` (as the wallet key
// once was) is handed back with NO prompt of any kind. Simply forcing
// `requireAuthentication: true` unconditionally is NOT the fix: on those same
// passcode-only devices it would make SecureStore itself throw (key
// generation/read requires biometrics to exist at all), breaking wallet
// creation/unlock entirely.
// Instead, close the gap with expo-local-authentication (already a project
// dependency, already configured via the `expo-local-authentication` app.json
// plugin + USE_BIOMETRIC/USE_FINGERPRINT permissions), whose
// `authenticateAsync({ disableDeviceFallback: false })` genuinely does
// "biometric OR device passcode" on both platforms -- confirmed via native
// source: iOS uses LAPolicyDeviceOwnerAuthentication (falls back to passcode
// when biometry unavailable/unenrolled) and Android's allowedAuthenticators
// includes BiometricManager.Authenticators.DEVICE_CREDENTIAL (see
// node_modules/expo-local-authentication/android/.../LocalAuthenticationModule.kt).
// Used as the gate wherever the secure store would not prompt by itself:
// expo-secure-store ignores requireAuthentication on read, so only an entry
// stored WITH the biometric obligation prompts. unlockWallet (lib/wallet.ts)
// calls this before reading WALLET_SECRET_KEY (no biometrics, or a key from
// before WALLET_SECRET_BIO_KEY), persistWallet (lib/wallet.ts) before storing
// a new key without biometrics, seedLaden (lib/tresor.ts) before a seed
// without its marker, sicherSpeicher (lib/quantenSInhaberin.ts) before a key
// of the holder or the acceptance point without its marker, ensureDeviceSecret
// (lib/identity.ts) before the device secret without its marker and before
// creating a replacement for one the store no longer returns. Also used by
// lib/unternehmen.ts. This file imports nothing but
// expo-local-authentication, so modules that need the gate do not pull in
// lib/wallet.ts.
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
