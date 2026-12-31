// Die per WalletConnect verbundene Wallet in die App holen (lib/wallet.ts,
// verbundeneImportieren).
//
// Bezahlen mit Quantengeld geht nur mit einer Wallet, die in der App liegt. Wer
// mit einer anderen App verbunden ist, gibt hier die Seed-Phrase oder den
// privaten Schluessel genau dieser Wallet ein. Gehoert die Eingabe zu einer
// anderen Adresse, aendert die App nichts. Liegt neben der Verbindung schon
// eine Wallet in der App, ersetzt die Seite sie nicht, sondern bietet nur das
// Trennen an. Scheitert das Trennen nach dem Holen, sagt sie es und bietet es
// noch einmal an, auch spaeter ueber den Wallet-Tab; dann heisst sie auch so.
// Die Eingabe leert sie beim Absenden sofort und wenn sich die verbundene Wallet
// aendert.
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/contexts/WalletContext';
import { theme } from '@/constants/aequitas-theme';
import { EINGABE_FREMD, EINGABE_UNGUELTIG, WALLET_VORHANDEN } from '@/lib/wallet';
import PhraseVerborgen from '@/components/PhraseVerborgen';

/** So lange wartet ein Schritt, bis der Ladekreis zu sehen ist. */
const ZEICHNEN_MS = 50;

export default function WalletHolen() {
  const { t } = useLanguage();
  const { address, mode, adresseInApp, verbindungSteht, verbundeneHolen, verbindungTrennen } = useWallet();
  const [eingabe, setEingabe] = useState('');
  const [laeuft, setLaeuft] = useState<'' | 'holen' | 'trennen'>('');
  const laeuftRef = useRef(false);
  const [fehler, setFehler] = useState('');
  /** Nummer des Kontos der Phrase, sobald die Wallet in der App liegt. */
  const [konto, setKonto] = useState<number | null>(null);
  const zurueck = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/wallet'));

  // Was fuer eine Wallet getippt war, steht nie im Feld fuer eine andere.
  useEffect(() => setEingabe(''), [address, mode]);

  async function tun(was: 'holen' | 'trennen', schritt: () => Promise<void>, adresse = '') {
    // Sofort gesperrt, nicht erst mit dem naechsten Zeichnen: Ein zweites Tippen tut nichts.
    if (laeuftRef.current) return;
    laeuftRef.current = true;
    setLaeuft(was);
    setFehler('');
    try {
      // Erst zeichnen: Das Rechnen der Phrase haelt die Seite einen Moment an.
      await new Promise((r) => setTimeout(r, ZEICHNEN_MS));
      await schritt();
    } catch (err: any) {
      // Nie der Text des Fehlers: Er kann auf Android den Namen eines
      // Eintrags im sicheren Speicher nennen (wie in app/onboarding.tsx).
      const m = err?.message;
      setFehler(
        m === EINGABE_FREMD
          ? t('wallet.holenFremd', { adresse })
          : m === EINGABE_UNGUELTIG
            ? t('onboarding.invalidSeed')
            : m === WALLET_VORHANDEN
              ? t('onboarding.walletVorhanden')
              : t('common.failedTryAgain'),
      );
    } finally {
      laeuftRef.current = false;
      setLaeuft('');
    }
  }
  const holen = (adresse: string) => {
    const e = eingabe;
    setEingabe('');
    return tun('holen', async () => setKonto(await verbundeneHolen(e, adresse)), adresse);
  };
  const trennen = (danach: () => void) =>
    tun('trennen', async () => {
      await verbindungTrennen();
      danach();
    });

  const gesperrt = laeuft !== '';
  // Die Wallet liegt schon in der App, nur ihre alte Verbindung steht noch.
  const nurTrennen = mode === 'local' && verbindungSteht && konto === null && laeuft !== 'holen';
  const knopf = (text: string, onPress: () => void, id: string, aus = false) => (
    <TouchableOpacity style={[S.knopf, (gesperrt || aus) && S.aus]} disabled={gesperrt || aus} onPress={onPress} accessibilityRole="button" testID={id}>
      <Text style={S.knopfText}>{text}</Text>
    </TouchableOpacity>
  );

  const offen = (danach: () => void) => (
    <View testID="holen-offen">
      <Text style={S.text}>{t('wallet.holenOffen')}</Text>
      {knopf(t('wallet.disconnect'), () => trennen(danach), 'holen-offen-trennen')}
    </View>
  );

  function inhalt() {
    if (konto !== null) {
      return (
        <View testID="holen-fertig">
          <Text style={S.gut}>{t('wallet.holenFertig')}</Text>
          {konto > 0 ? <Text style={S.text} testID="holen-konto">{t('wallet.holenKonto')}</Text> : null}
          {verbindungSteht ? offen(() => {}) : null}
          {knopf(t('wallet.title'), () => router.replace('/(tabs)/wallet'), 'holen-weiter')}
        </View>
      );
    }
    // Beim Holen liegt der Schluessel jetzt in der App; es fehlen noch der Tresor und das Trennen.
    if (laeuft === 'holen' && adresseInApp !== null) return <Text style={S.text} testID="holen-moment">{t('wallet.holenMoment')}</Text>;
    if (laeuft === 'trennen') return <Text style={S.text} testID="holen-trennt">{t('wallet.holenTrennt')}</Text>;
    // Nach einem gescheiterten Trennen: Der Wallet-Tab fuehrt wieder hierher.
    if (nurTrennen) return offen(zurueck);
    if (mode !== 'walletconnect' || !address) return <Text style={S.text} testID="holen-keine">{t('wallet.holenKeine')}</Text>;
    if (adresseInApp !== null) {
      return (
        <View testID="holen-schon-da">
          <Text style={S.text}>{t('wallet.holenSchonDa', { adresse: adresseInApp })}</Text>
          {adresseInApp.toLowerCase() !== address.toLowerCase() ? <Text style={S.text} testID="holen-andere">{t('wallet.holenAndere')}</Text> : null}
          {knopf(t('wallet.disconnect'), () => trennen(zurueck), 'holen-trennen')}
        </View>
      );
    }
    return (
      <View>
        <Text style={S.text}>{t('wallet.holenText', { adresse: address })}</Text>
        <PhraseVerborgen />
        <TextInput
          style={S.eingabe}
          value={eingabe}
          onChangeText={setEingabe}
          editable={!gesperrt}
          placeholder={t('onboarding.importPlaceholder')}
          placeholderTextColor={theme.muted}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          importantForAutofill="no"
          multiline
          testID="holen-eingabe"
        />
        {knopf(t('wallet.holenKnopf'), () => holen(address), 'holen-los', !eingabe.trim())}
      </View>
    );
  }

  return (
    <SafeAreaView style={S.flex}>
      <ScrollView contentContainerStyle={S.inhalt} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={zurueck} accessibilityRole="button" testID="holen-zurueck">
          <Text style={S.zurueck}>‹ {t('geld.zurueck')}</Text>
        </TouchableOpacity>
        <Text style={S.titel} testID="holen-titel">{t(nurTrennen ? 'wallet.disconnect' : 'wallet.holenKnopf')}</Text>
        {inhalt()}
        {gesperrt ? <ActivityIndicator color={theme.accent} style={S.abstand} /> : null}
        {fehler ? <Text style={S.fehler} testID="holen-fehler">{fehler}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  flex: { flex: 1, backgroundColor: theme.bg },
  inhalt: { padding: 20, paddingBottom: 60 },
  zurueck: { color: theme.muted, fontSize: 15, marginBottom: 12 },
  titel: { color: theme.text, fontSize: 22, fontWeight: '800', marginBottom: 10 },
  text: { color: theme.text, fontSize: 15, lineHeight: 22, marginBottom: 10 },
  eingabe: {
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 12,
    minHeight: 90,
    color: theme.text,
    fontSize: 15,
    backgroundColor: theme.card,
    textAlignVertical: 'top',
  },
  knopf: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.radiusPill, paddingVertical: 13, alignItems: 'center' },
  knopfText: { color: '#fff', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  aus: { opacity: 0.45 },
  abstand: { marginTop: 14 },
  gut: { color: theme.neon, fontSize: 15, marginBottom: 12, fontWeight: '600' },
  fehler: { color: theme.red, fontSize: 14, marginTop: 12 },
});
