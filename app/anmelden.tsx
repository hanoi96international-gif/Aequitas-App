import React, { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/contexts/WalletContext';
import { theme } from '@/constants/aequitas-theme';
import { signierChainId } from '@/lib/ketteLive';
import { withTimeout } from '@/lib/signer';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '@/lib/quantenS';
import { anmelden, aufgabeAusParametern, domain, type AnmeldeErgebnis } from '@/lib/anmelden';

// „Mit Aequitas anmelden“ v1 (lib/anmelden.ts). Kommt ueber den Link
// aequitasapp://anmelden?... (Kamera-App oder Scanner im Wallet). Der Link ist
// fremd: lib/anmelden.ts prueft ihn, bevor hier irgendetwas steht. Gross steht,
// BEI WEM man sich anmeldet -- gegen die QR-Weiterleitung, bei der eine fremde
// Seite den echten Code einer anderen zeigt -- und ehrlich, was die Seite sieht.

export default function AnmeldenSeite() {
  const { t } = useLanguage();
  const { address, signer, balance } = useWallet();
  const params = useLocalSearchParams();
  // Einmal beim Oeffnen pruefen; die Zeit laeuft danach gegen „bis“.
  const aufgabe = useMemo(() => aufgabeAusParametern(params as Record<string, unknown>, Math.floor(Date.now() / 1000)), [params]);
  const [laeuft, setLaeuft] = useState(false);
  const [ergebnis, setErgebnis] = useState<AnmeldeErgebnis | null>(null);

  const zurueck = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/wallet'));

  async function bestaetigen() {
    if (!aufgabe || !signer || laeuft) return;
    setLaeuft(true);
    try {
      const chainId = await signierChainId();
      setErgebnis(await withTimeout(anmelden(signer, aufgabe, chainId), 90_000, t('trade.signTimeout')));
    } catch (e: any) {
      setErgebnis({ ok: false, grund: 'netz', text: fehlerMeldung(e, WALLET_MELDUNG_MAX) || undefined });
    } finally {
      setLaeuft(false);
    }
  }

  function ergebnisText(e: AnmeldeErgebnis): string {
    if (e.ok) return t('anmelden.ok');
    if (e.grund === 'abgelaufen') return t('anmelden.abgelaufen');
    if (e.grund === 'unterschrift') return t('anmelden.unterschriftFehler');
    return t('anmelden.fehler').replace('{grund}', e.text ?? e.grund);
  }

  let inhalt: React.ReactNode;
  if (!aufgabe) {
    inhalt = <Text style={S.warnung} testID="an-ungueltig">{t('anmelden.ungueltig')}</Text>;
  } else if (!signer || !address) {
    inhalt = <Text style={S.warnung}>{t('anmelden.keineWallet')}</Text>;
  } else if (balance?.is_human !== true) {
    inhalt = <Text style={S.warnung} testID="an-kein-mensch">{t('anmelden.keinMensch')}</Text>;
  } else {
    const ziel = domain(aufgabe);
    inhalt = (
      <View style={S.card}>
        <Text style={S.klein}>{t('anmelden.bei')}</Text>
        <Text style={S.ziel} testID="an-ziel" selectable>{ziel}</Text>
        <Text style={S.body}>{t('anmelden.sieht').replace('{adresse}', address)}</Text>
        <Text style={S.warnung}>{t('anmelden.nurSelbst').replace('{ziel}', ziel)}</Text>
        <Text style={S.klein}>{t('anmelden.gueltigBis').replace('{zeit}', new Date(aufgabe.bis * 1000).toLocaleTimeString())}</Text>
        {ergebnis?.ok ? null : (
          <TouchableOpacity style={S.btn} disabled={laeuft} onPress={bestaetigen} testID="an-bestaetigen">
            {laeuft ? <ActivityIndicator color={theme.text} /> : <Text style={S.btnText}>{t('anmelden.knopf')}</Text>}
          </TouchableOpacity>
        )}
        {ergebnis ? <Text style={ergebnis.ok ? S.ok : S.warnung} testID="an-ergebnis">{ergebnisText(ergebnis)}</Text> : null}
      </View>
    );
  }

  return (
    <SafeAreaView style={S.safe}>
      <ScrollView contentContainerStyle={S.content}>
        <Text style={S.h1}>{t('anmelden.titel')}</Text>
        {inhalt}
        <Text style={S.klein}>{t('anmelden.hinweisV1')}</Text>
        <TouchableOpacity style={S.btnGhost} onPress={zurueck}>
          <Text style={S.btnGhostText}>{ergebnis?.ok ? t('anmelden.fertig') : t('common.cancel')}</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { padding: 20, gap: 12 },
  h1: { color: theme.text, fontSize: 22, fontWeight: '800' },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, gap: 6 },
  ziel: { color: theme.text, fontSize: 26, fontWeight: '800' },
  body: { color: theme.muted, fontSize: 13.5, lineHeight: 20 },
  klein: { color: theme.muted, fontSize: 11.5, lineHeight: 16 },
  warnung: { color: theme.gold, fontSize: 12.5, lineHeight: 18 },
  ok: { color: theme.neon, fontSize: 13.5, fontWeight: '600' },
  btn: { marginTop: 10, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 12, alignItems: 'center' },
  btnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  btnGhost: { marginTop: 10, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 10, alignItems: 'center' },
  btnGhostText: { color: theme.text, fontSize: 13, fontWeight: '600' },
});
