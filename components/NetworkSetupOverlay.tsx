import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useWallet } from '@/contexts/WalletContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';

// FIX (2026-07-12, "feels frozen" pass): ensureNetwork can legitimately take
// close to its full 60s timeout (WalletConnect round-trip to an external
// wallet app, which itself may be slow to respond) — this modal used to show
// nothing but a spinner and one static line the entire time, indistinguishable
// from a genuine hang. A reassuring second line after a few seconds says the
// wait itself is expected, not broken.
const SETUP_SLOW_MS = 8_000;

/**
 * Shown whenever a WalletConnect session is live but the connected wallet
 * hasn't confirmed the Aequitas chain yet. See aequitasNetzEinrichten
 * (lib/signer.ts) and useWalletConnect (lib/walletconnect.ts) for why: AppKit's built-in "switch network"
 * screen only ever sends wallet_switchEthereumChain, which a wallet that has
 * never added this chain rejects instantly with no prompt at all — from the
 * user's side that looks exactly like "got redirected to the wallet, then
 * nothing happened," looping forever. This overlay drives the real
 * switch/add-chain flow itself and always shows one clear state (working,
 * failed with a retry, or "reconnect" when only a new connection helps)
 * instead of AppKit's confusing repeated screen.
 */
export default function NetworkSetupOverlay() {
  const { mode, networkStatus, networkError, retryNetworkSetup, reconnectWallet, disconnectWallet } = useWallet();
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
  if (!visible) return null;

  const isError = networkStatus === 'error';
  const nurNeu = networkStatus === 'reconnect';

  const neuVerbinden = async () => {
    setTrennt(true);
    try {
      await reconnectWallet();
    } finally {
      setTrennt(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={disconnectWallet}>
      <View style={S.backdrop}>
        <View style={S.card}>
          {isError || nurNeu ? (
            <>
              <Text style={S.title}>{t(nurNeu ? 'network.reconnectTitle' : 'network.errorTitle')}</Text>
              {nurNeu ? <Text style={S.desc}>{t('network.reconnectDesc')}</Text> : null}
              {networkError ? <Text style={nurNeu ? S.slowDesc : S.desc}>{networkError}</Text> : null}
              <TouchableOpacity
                testID="netz-haupt"
                disabled={trennt}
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
                    <Text style={S.btnPrimaryText}>{t(nurNeu ? 'network.reconnectBtn' : 'identity.retryBtn')}</Text>
                  )}
                </LinearGradient>
              </TouchableOpacity>
              {isError ? (
                <TouchableOpacity testID="netz-neu" disabled={trennt} style={S.btnSecond} onPress={neuVerbinden} activeOpacity={0.8}>
                  <Text style={S.btnSecondText}>{t('network.reconnectBtn')}</Text>
                </TouchableOpacity>
              ) : null}
              <Text style={S.ohne}>{t('network.withoutWallet')}</Text>
              <TouchableOpacity testID="netz-trennen" disabled={trennt} style={S.btnDanger} onPress={disconnectWallet} activeOpacity={0.8}>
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
        </View>
      </View>
    </Modal>
  );
}

const S = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(11,13,20,0.88)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: theme.card,
    borderRadius: theme.radius,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 28,
    alignItems: 'center',
  },
  fullWidth: { width: '100%' },
  title: { color: theme.text, fontSize: 15, fontWeight: '700', letterSpacing: 1, textAlign: 'center', marginTop: 14 },
  desc: { color: theme.muted, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 8, marginBottom: 18 },
  slowDesc: { color: theme.muted, fontSize: 11.5, lineHeight: 17, textAlign: 'center', marginTop: -10, marginBottom: 18, opacity: 0.8 },
  btnPrimary: { borderRadius: theme.radiusPill, paddingVertical: 15, alignItems: 'center', width: '100%' },
  btnPrimaryText: { color: '#fff', fontWeight: '700', fontSize: 14, letterSpacing: 0.8 },
  btnSecond: { marginTop: 12, borderRadius: theme.radiusPill, borderWidth: 1, borderColor: theme.border, paddingVertical: 13, alignItems: 'center', width: '100%' },
  btnSecondText: { color: theme.text, fontWeight: '700', fontSize: 13, letterSpacing: 0.8 },
  ohne: { color: theme.muted, fontSize: 11.5, lineHeight: 17, textAlign: 'center', marginTop: 16 },
  btnDanger: { marginTop: 12, padding: 10, alignItems: 'center' },
  btnDangerText: { color: theme.red, fontSize: 11, letterSpacing: 1.5 },
});
