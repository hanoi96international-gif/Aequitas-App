// Schluessel der Wallet neu ablegen (lib/wallet.ts, schluesselWiederherstellen).
//
// Nach einer Aenderung der Biometrie kann das Geraet den Schluessel der
// Wallet nicht mehr lesen, und das Entsperren meldet SCHLUESSEL_WEG. Hier gibt
// die Person ihre Seed-Phrase oder ihren privaten Schluessel ein. Gehoert die
// Eingabe zur Adresse auf dem Geraet, legt die App den Schluessel neu ab; die
// Adresse bleibt. Die Eingabe leert die Seite beim Absenden sofort, und
// gespeichert wird sie nicht.
import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';
import { EINGABE_FREMD, EINGABE_UNGUELTIG, schluesselWiederherstellen } from '@/lib/wallet';

export default function SchluesselWiederherstellen() {
  const { t } = useLanguage();
  const [eingabe, setEingabe] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [meldung, setMeldung] = useState<{ ok: boolean; text: string } | null>(null);

  async function wiederherstellen() {
    const e = eingabe;
    setEingabe('');
    setLaeuft(true);
    setMeldung(null);
    try {
      await schluesselWiederherstellen(e);
      setMeldung({ ok: true, text: t('wallet.schluesselFertig') });
    } catch (err: any) {
      // Nie der Text des Fehlers: Er kann auf Android den Namen eines
      // Eintrags im sicheren Speicher nennen (wie in app/onboarding.tsx).
      const m = err?.message;
      setMeldung({
        ok: false,
        text: m === EINGABE_FREMD ? t('wallet.schluesselFremd') : m === EINGABE_UNGUELTIG ? t('onboarding.invalidSeed') : t('common.failedTryAgain'),
      });
    } finally {
      setLaeuft(false);
    }
  }

  const aus = laeuft || !eingabe.trim();
  return (
    <SafeAreaView style={S.flex}>
      <ScrollView contentContainerStyle={S.inhalt} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => router.back()} accessibilityRole="button">
          <Text style={S.zurueck}>‹ {t('common.cancel')}</Text>
        </TouchableOpacity>
        <Text style={S.titel}>{t('wallet.schluesselTitel')}</Text>
        <Text style={S.text}>{t('wallet.schluesselText')}</Text>
        <TextInput
          style={S.eingabe}
          value={eingabe}
          onChangeText={setEingabe}
          placeholder={t('onboarding.importPlaceholder')}
          placeholderTextColor={theme.muted}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          importantForAutofill="no"
          multiline
          testID="schluessel-eingabe"
        />
        <TouchableOpacity
          style={[S.knopf, aus && S.aus]}
          disabled={aus}
          onPress={wiederherstellen}
          accessibilityRole="button"
          testID="schluessel-wiederherstellen"
        >
          <Text style={S.knopfText}>{t('wallet.schluesselKnopf')}</Text>
        </TouchableOpacity>
        {laeuft ? <ActivityIndicator color={theme.accent} style={S.abstand} /> : null}
        {meldung ? (
          <Text style={meldung.ok ? S.gut : S.fehler} testID="schluessel-meldung">
            {meldung.text}
          </Text>
        ) : null}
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
  knopfText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  aus: { opacity: 0.45 },
  abstand: { marginTop: 14 },
  gut: { color: theme.neon, fontSize: 15, marginTop: 12, fontWeight: '600' },
  fehler: { color: theme.red, fontSize: 14, marginTop: 12 },
});
