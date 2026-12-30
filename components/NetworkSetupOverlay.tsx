import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Keyboard, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { FullWindowOverlay } from 'react-native-screens';
import { LinearGradient } from 'expo-linear-gradient';
import { useWallet } from '@/contexts/WalletContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';
import { kettenAngabenFuer } from '@/lib/kette';
import { signierChainId } from '@/lib/ketteLive';

// FIX (2026-07-12, "feels frozen" pass): ensureNetwork can legitimately take
// close to its full 60s timeout (WalletConnect round-trip to an external
// wallet app, which itself may be slow to respond) — this modal used to show
// nothing but a spinner and one static line the entire time, indistinguishable
// from a genuine hang. A reassuring second line after a few seconds says the
// wait itself is expected, not broken.
const SETUP_SLOW_MS = 8_000;

/**
 * Die Huelle des Fensters. iOS zeigt ein Modal vom Bildschirm aus, in dem es
 * steht, hier also von der Wurzel; liegt darueber schon eine Seite wie die
 * Registrierung (presentation: 'modal' in app/_layout.tsx), erscheint es nicht.
 * FullWindowOverlay liegt dort ueber allem. Android zeigt das Modal immer oben
 * und braucht es fuer die Zurueck-Taste.
 */
function Huelle({ zurueck, children }: { zurueck: () => void; children: React.ReactNode }) {
  if (Platform.OS === 'ios') {
    return (
      <FullWindowOverlay>
        <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>{children}</View>
      </FullWindowOverlay>
    );
  }
  return <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={zurueck}>{children}</Modal>;
}

const NETZ_PAUSE_MS = 10_000;
const NETZ_VERSUCHE = 30;

/**
 * Die Angaben des Netzes zum Eintragen von Hand, fuer Wallets, die es auf
 * Anfrage nicht anlegen: dieselben, die sonst wallet_addEthereumChain traegt,
 * mit der Chain-ID, die der Knoten jetzt meldet. Bestaetigt er keine, stehen hier
 * keine Angaben, nur dass die Verbindung fehlt; gefragt wird dann alle 10 s,
 * hoechstens 30-mal, und von vorn bei der Rueckkehr in die App. Tippen kopiert.
 */
function NetzVonHand() {
  const { t } = useLanguage();
  const [netz, setNetz] = useState<ReturnType<typeof kettenAngabenFuer> | null>(null);
  const [kopiert, setKopiert] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let ende = false;
    let laeuft = false;
    let rest = NETZ_VERSUCHE;
    let uhr: ReturnType<typeof setTimeout> | undefined;
    const fragen = async () => {
      if (ende || laeuft || rest <= 0) return;
      rest--;
      laeuft = true;
      clearTimeout(uhr);
      try {
        const angaben = kettenAngabenFuer(await signierChainId());
        if (!ende) setNetz(angaben);
        ende = true;
      } catch {
        if (ende) return;
        setOffline(true);
        uhr = setTimeout(fragen, NETZ_PAUSE_MS);
      } finally {
        laeuft = false;
      }
    };
    void fragen();
    const sub = AppState.addEventListener('change', (st) => { if (st !== 'active') return; rest = NETZ_VERSUCHE; void fragen(); });
    return () => { ende = true; clearTimeout(uhr); sub.remove(); };
  }, []);
  if (!netz) return offline ? <Text testID="netz-offline" style={[S.datenHinweis, S.daten]}>{t('wallet.err_netz')}</Text> : null;
  const zeilen: [string, string][] = [
    [t('network.manualName'), netz.chainName],
    ['RPC URL', netz.rpcUrls[0]],
    ['Chain ID', String(parseInt(netz.chainId, 16))],
    [t('network.manualSymbol'), netz.nativeCurrency.symbol],
    ['Block Explorer URL', netz.blockExplorerUrls[0]],
  ];
  return (
    <View testID="netz-daten" style={S.daten}>
      <Text style={S.datenHinweis}>{t('network.manualHint')}</Text>
      {zeilen.map(([name, wert]) => (
        <TouchableOpacity
          key={name}
          accessibilityRole="button"
          accessibilityLabel={`${name}: ${wert}`}
          onPress={() => { void Clipboard.setStringAsync(wert).then(() => setKopiert(name), () => {}); }}
          style={S.datenZeile}>
          <Text style={S.datenName}>{kopiert === name ? `${name} · ${t('common.copied')}` : name}</Text>
          <Text style={S.datenWert}>{wert}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/**
 * Shown whenever a WalletConnect session is live but the connected wallet
 * hasn't confirmed the Aequitas chain yet. See aequitasNetzEinrichten
 * (lib/signer.ts) and useWalletConnect (lib/walletconnect.ts) for why: AppKit's built-in "switch network"
 * screen only ever sends wallet_switchEthereumChain, which a wallet that has
 * never added this chain rejects instantly with no prompt at all — from the
 * user's side that looks exactly like "got redirected to the wallet, then
 * nothing happened," looping forever. This overlay drives the real
 * switch/add-chain flow itself and always shows one clear state (working,
 * failed with a retry, or "reconnect"/"missing" when only a new connection helps)
 * instead of AppKit's confusing repeated screen.
 */
export default function NetworkSetupOverlay() {
  const { mode, networkStatus, networkError, walletInApp, retryNetworkSetup, reconnectWallet, disconnectWallet } = useWallet();
  const { t } = useLanguage();
  const [slow, setSlow] = useState(false);
  const [trennt, setTrennt] = useState(false);

  useEffect(() => {
    if (networkStatus !== 'pending') {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), SETUP_SLOW_MS);
    return () => clearTimeout(timer);
  }, [networkStatus]);

  const visible = mode === 'walletconnect' && networkStatus !== 'idle' && networkStatus !== 'ready';
  // Die Tastatur liegt in einem eigenen Fenster ueber diesem und verdeckte die unteren Knoepfe.
  useEffect(() => {
    if (visible) Keyboard.dismiss();
  }, [visible]);
  if (!visible) return null;

  const isError = networkStatus === 'error';
  const fehlt = networkStatus === 'missing';
  const nurNeu = fehlt || networkStatus === 'reconnect';

  // Waehrend des Trennens sind alle Knoepfe und die Zurueck-Taste gesperrt.
  const beimTrennen = async (was: () => Promise<void>) => {
    if (trennt) return;
    setTrennt(true);
    try {
      await was();
    } catch {
      // Das Fenster bleibt stehen, bis die Verbindung weg ist; ein neuer
      // Versuch wartet auf dasselbe Trennen (WalletContext).
    } finally {
      setTrennt(false);
    }
  };
  const neuVerbinden = () => beimTrennen(reconnectWallet);
  const trennen = () => beimTrennen(disconnectWallet);
  const hauptText = t(nurNeu ? 'network.reconnectBtn' : 'identity.retryBtn');
  const sperre = { disabled: trennt, accessibilityState: { disabled: trennt, busy: trennt } };

  return (
    <Huelle zurueck={trennen}>
      <View style={S.backdrop}>
        <View style={S.card}>
          {/* Grosse Schrift und eine lange Meldung: Die Knoepfe bleiben erreichbar. */}
          <ScrollView style={S.rollen} contentContainerStyle={S.rollenInhalt} alwaysBounceVertical={false}>
            {isError || nurNeu ? (
              <>
                <Text style={S.title}>{t(fehlt ? 'network.missingTitle' : nurNeu ? 'network.reconnectTitle' : 'network.errorTitle')}</Text>
                {nurNeu ? <Text style={S.desc}>{t(fehlt ? 'network.missingDesc' : 'network.reconnectDesc')}</Text> : null}
                {networkError ? <Text style={nurNeu ? S.slowDesc : S.desc}>{networkError}</Text> : null}
                {isError || fehlt ? <NetzVonHand /> : null}
                <TouchableOpacity
                  testID="netz-haupt"
                  accessibilityRole="button"
                  accessibilityLabel={hauptText}
                  {...sperre}
                  onPress={nurNeu ? neuVerbinden : retryNetworkSetup}
                  activeOpacity={0.85}
                  style={S.fullWidth}>
                  <LinearGradient
                    colors={theme.buttonGradient}
                    start={theme.gradientAngle.start}
                    end={theme.gradientAngle.end}
                    style={S.btnPrimary}>
                    {trennt ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={S.btnPrimaryText}>{hauptText}</Text>
                    )}
                  </LinearGradient>
                </TouchableOpacity>
                {isError ? (
                  <TouchableOpacity testID="netz-neu" accessibilityRole="button" {...sperre} style={S.btnSecond} onPress={neuVerbinden} activeOpacity={0.8}>
                    <Text style={S.btnSecondText}>{t('network.reconnectBtn')}</Text>
                  </TouchableOpacity>
                ) : null}
                {/* Mit einer Wallet in der App fuehrt "Trennen" zu ihr, nicht zum Startbildschirm. */}
                {walletInApp ? null : <Text style={S.ohne}>{t('network.withoutWallet')}</Text>}
                <TouchableOpacity testID="netz-trennen" accessibilityRole="button" {...sperre} style={S.btnDanger} onPress={trennen} activeOpacity={0.8}>
                  <Text style={S.btnDangerText}>{t('wallet.disconnect')}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <ActivityIndicator color={theme.purple} size="large" />
                <Text style={S.title}>{t('network.settingUpTitle')}</Text>
                <Text style={S.desc}>{t('network.settingUpDesc')}</Text>
                {slow && <Text style={S.slowDesc}>{t('network.settingUpSlow')}</Text>}
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Huelle>
  );
}

const S = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(11,13,20,0.88)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '100%',
    backgroundColor: theme.card,
    borderRadius: theme.radius,
    borderWidth: 1,
    borderColor: theme.border,
  },
  rollen: { flexGrow: 0, borderRadius: theme.radius },
  rollenInhalt: { padding: 28, alignItems: 'center' },
  fullWidth: { width: '100%' },
  title: { color: theme.text, fontSize: 15, fontWeight: '700', letterSpacing: 1, textAlign: 'center', marginTop: 14 },
  desc: { color: theme.muted, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 8, marginBottom: 18 },
  slowDesc: { color: theme.muted, fontSize: 11.5, lineHeight: 17, textAlign: 'center', marginTop: -10, marginBottom: 18, opacity: 0.8 },
  daten: { width: '100%', marginBottom: 18 },
  datenHinweis: { color: theme.muted, fontSize: 11.5, lineHeight: 17, marginBottom: 6 },
  datenZeile: { paddingVertical: 7, borderTopWidth: 1, borderColor: theme.border },
  datenName: { color: theme.muted, fontSize: 10.5 },
  datenWert: { color: theme.text, fontSize: 13, marginTop: 2 },
  btnPrimary: { borderRadius: theme.radiusPill, paddingVertical: 15, alignItems: 'center', width: '100%' },
  btnPrimaryText: { color: '#fff', fontWeight: '700', fontSize: 14, letterSpacing: 0.8 },
  btnSecond: { marginTop: 12, borderRadius: theme.radiusPill, borderWidth: 1, borderColor: theme.border, paddingVertical: 13, alignItems: 'center', width: '100%' },
  btnSecondText: { color: theme.text, fontWeight: '700', fontSize: 13, letterSpacing: 0.8 },
  ohne: { color: theme.muted, fontSize: 11.5, lineHeight: 17, textAlign: 'center', marginTop: 16 },
  btnDanger: { marginTop: 12, padding: 10, alignItems: 'center' },
  btnDangerText: { color: theme.red, fontSize: 11, letterSpacing: 1.5 },
});
