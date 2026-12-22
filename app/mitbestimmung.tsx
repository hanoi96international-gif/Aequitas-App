import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/contexts/WalletContext';
import { theme } from '@/constants/aequitas-theme';
import { getMitbestimmung, postMitbestimmung } from '@/lib/api';
import { withTimeout } from '@/lib/signer';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '@/lib/quantenS';
import {
  abstimmen, anteile, frageStellen, istAktiv, standLesen, unterstuetzen,
  TAGE_MAX, TAGE_MIN, TEXT_MAX, TITEL_MAX, WAHL_ENTHALTUNG, WAHL_JA, WAHL_NEIN,
  type Ergebnis, type Frage, type FrageArt, type MitbestimmungStand,
} from '@/lib/mitbestimmung';

// Mitbestimmung Stufe 1: Meinungsbild (lib/mitbestimmung.ts). Fragen ansehen,
// unterstuetzen, abstimmen, selbst eine stellen. Eine Stimme je Mensch, noch
// nicht bindend, und in Stufe 1 OEFFENTLICH -- das steht direkt neben jedem
// Abstimmknopf. Alles pruefen die Knoten selbst; die App bereitet nur vor,
// unterschreibt und zeigt an.

const jetzt = () => Math.floor(Date.now() / 1000);

export default function MitbestimmungSeite() {
  const { t, lang } = useLanguage();
  const { address, signer, balance } = useWallet();
  const [stand, setStand] = useState<MitbestimmungStand | null>(null);
  const [fragen, setFragen] = useState<Frage[] | null>(null);
  const [ladeFehler, setLadeFehler] = useState(false);
  const [beschaeftigt, setBeschaeftigt] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<Record<string, string>>({});
  const [zahlWahl, setZahlWahl] = useState<Record<string, string>>({});
  // Neue Frage
  const [titel, setTitel] = useState('');
  const [text, setText] = useState('');
  const [art, setArt] = useState<FrageArt>('janein');
  const [min, setMin] = useState('0');
  const [max, setMax] = useState('100');
  const [tage, setTage] = useState('14');

  const laden = useCallback(async (seite: number) => {
    try {
      const s = standLesen(await getMitbestimmung(seite));
      if (!s) throw new Error('form');
      setStand(s);
      setFragen((alt) => (seite === 0 || !alt ? s.fragen : [...alt, ...s.fragen.filter((f) => !alt.some((a) => a.id === f.id))]));
      setLadeFehler(false);
    } catch {
      setLadeFehler(true);
      setFragen((alt) => alt ?? []);
    }
  }, []);

  useEffect(() => {
    laden(0);
  }, [laden]);

  const aktiv = istAktiv(stand, jetzt());
  const darfMitmachen = aktiv && !!signer && !!address && balance?.is_human === true;
  const datum = (s: number) => new Date(s * 1000).toLocaleDateString(lang);
  const fehlerText = (e: Ergebnis | { ok: false; fehler: string }) =>
    !e.ok && e.fehler === 'unterschrift' ? t('mitbestimmung.unterschriftFehler')
      : !e.ok && e.fehler === 'form' ? t('mitbestimmung.formFehler')
        : t('mitbestimmung.fehler').replace('{grund}', e.ok ? '' : e.fehler);

  async function ausfuehren(schluessel: string, auftrag: () => Promise<Ergebnis>, okText: string) {
    if (beschaeftigt) return;
    setBeschaeftigt(schluessel);
    try {
      const e = await withTimeout(auftrag(), 90_000, t('trade.signTimeout'));
      setMeldung((m) => ({ ...m, [schluessel]: e.ok ? okText : fehlerText(e) }));
      if (e.ok) await laden(0);
    } catch (err: any) {
      setMeldung((m) => ({ ...m, [schluessel]: t('mitbestimmung.fehler').replace('{grund}', fehlerMeldung(err, WALLET_MELDUNG_MAX)) }));
    } finally {
      setBeschaeftigt(null);
    }
  }

  const senden = (pfad: string, koerper: Record<string, unknown>) => postMitbestimmung(pfad, koerper);

  function wahlText(f: Frage, w: string) {
    if (w === WAHL_JA) return t('mitbestimmung.ja');
    if (w === WAHL_NEIN) return t('mitbestimmung.nein');
    if (w === WAHL_ENTHALTUNG) return t('mitbestimmung.enthaltung');
    return w;
  }

  function stimme(f: Frage, w: string) {
    if (!signer) return;
    ausfuehren(f.id, () => abstimmen(signer, f, w, senden), t('mitbestimmung.abgestimmt').replace('{wahl}', wahlText(f, w)));
  }

  function neueFrage() {
    if (!signer) return;
    const n = (s: string) => (/^[0-9]{1,7}$/.test(s.trim()) ? Number(s.trim()) : NaN);
    ausfuehren(
      'neu',
      () => frageStellen(signer, { titel, text, art, min: art === 'zahl' ? n(min) : 0, max: art === 'zahl' ? n(max) : 0, tage: n(tage) }, senden),
      t('mitbestimmung.stellenOk'),
    );
  }

  function ergebnisZeile(f: Frage) {
    const e = f.ergebnis;
    if (f.art === 'zahl') {
      return t('mitbestimmung.median').replace('{m}', e.median === null ? '–' : String(e.median)).replace('{n}', String(e.stimmen));
    }
    const a = anteile(e);
    return t('mitbestimmung.ergebnis').replace('{ja}', String(a.ja)).replace('{nein}', String(a.nein))
      .replace('{e}', String(a.enthaltung)).replace('{n}', String(e.stimmen));
  }

  const statusText: Record<Frage['status'], string> = {
    vorgeschlagen: t('mitbestimmung.statusVorgeschlagen'),
    laufend: t('mitbestimmung.statusLaufend'),
    beendet: t('mitbestimmung.statusBeendet'),
  };

  return (
    <SafeAreaView style={S.safe}>
      <ScrollView contentContainerStyle={S.content} keyboardShouldPersistTaps="handled">
        <Text style={S.h1}>{t('mitbestimmung.titel')}</Text>
        <Text style={S.body}>{t('mitbestimmung.intro')}</Text>
        {stand && !aktiv ? <Text style={S.hinweis} testID="mb-nicht-aktiv">{t('mitbestimmung.nichtAktiv')}</Text> : null}
        {aktiv && !darfMitmachen ? <Text style={S.hinweis}>{t('mitbestimmung.keineWallet')}</Text> : null}
        {fragen === null ? <ActivityIndicator color={theme.accent} /> : null}
        {ladeFehler ? <Text style={S.warnung}>{t('mitbestimmung.fehlerLaden')}</Text> : null}
        {fragen !== null && fragen.length === 0 && !ladeFehler ? <Text style={S.body}>{t('mitbestimmung.leer')}</Text> : null}

        {(fragen ?? []).map((f) => (
          <View key={f.id} style={S.card} testID={'mb-frage-' + f.id}>
            <Text style={S.klein}>{statusText[f.status]}</Text>
            <Text style={S.title}>{f.titel}</Text>
            {f.text ? <Text style={S.body}>{f.text}</Text> : null}
            {f.status === 'vorgeschlagen' ? (
              <>
                <Text style={S.zahl}>
                  {t('mitbestimmung.unterstuetzer').replace('{n}', String(f.unterstuetzer)).replace('{s}', String(stand?.schwelle ?? '–'))}
                </Text>
                {darfMitmachen ? (
                  <TouchableOpacity style={S.btnGhost} disabled={!!beschaeftigt} testID={'mb-unterstuetzen-' + f.id}
                    onPress={() => signer && ausfuehren(f.id, () => unterstuetzen(signer, f.id, senden), t('mitbestimmung.unterstuetztOk'))}>
                    <Text style={S.btnGhostText}>{t('mitbestimmung.unterstuetzenBtn')}</Text>
                  </TouchableOpacity>
                ) : null}
              </>
            ) : null}
            {f.status === 'laufend' ? (
              <>
                <Text style={S.klein}>{t('mitbestimmung.endeAm').replace('{datum}', datum(f.ende))}</Text>
                <Text style={S.zahl}>{ergebnisZeile(f)}</Text>
                {darfMitmachen ? (
                  <>
                    <Text style={S.oeffentlich} testID={'mb-oeffentlich-' + f.id}>{t('mitbestimmung.oeffentlich')}</Text>
                    {f.art === 'janein' ? (
                      <View style={S.reihe}>
                        {[WAHL_JA, WAHL_NEIN, WAHL_ENTHALTUNG].map((w) => (
                          <TouchableOpacity key={w} style={S.wahl} disabled={!!beschaeftigt} onPress={() => stimme(f, w)} testID={`mb-wahl-${w}-${f.id}`}>
                            <Text style={S.btnGhostText}>{wahlText(f, w)}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : (
                      <>
                        <TextInput style={S.input} keyboardType="number-pad" value={zahlWahl[f.id] ?? ''} maxLength={7}
                          onChangeText={(v) => setZahlWahl((z) => ({ ...z, [f.id]: v.replace(/[^0-9]/g, '') }))}
                          placeholder={t('mitbestimmung.zahlEingabe').replace('{min}', String(f.min)).replace('{max}', String(f.max))}
                          placeholderTextColor={theme.muted} testID={'mb-zahl-' + f.id} />
                        <View style={S.reihe}>
                          <TouchableOpacity style={S.wahl} disabled={!!beschaeftigt} onPress={() => stimme(f, String(Number(zahlWahl[f.id] || 'x')))}>
                            <Text style={S.btnGhostText}>{t('mitbestimmung.abstimmenBtn')}</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={S.wahl} disabled={!!beschaeftigt} onPress={() => stimme(f, WAHL_ENTHALTUNG)}>
                            <Text style={S.btnGhostText}>{t('mitbestimmung.enthaltung')}</Text>
                          </TouchableOpacity>
                        </View>
                      </>
                    )}
                  </>
                ) : null}
              </>
            ) : null}
            {f.status === 'beendet' ? (
              <>
                <Text style={S.klein}>{t('mitbestimmung.endeteAm').replace('{datum}', datum(f.ende))}</Text>
                <Text style={S.zahl}>{ergebnisZeile(f)}</Text>
              </>
            ) : null}
            {beschaeftigt === f.id ? <ActivityIndicator color={theme.accent} /> : null}
            {meldung[f.id] ? <Text style={S.klein}>{meldung[f.id]}</Text> : null}
          </View>
        ))}

        {stand && fragen && stand.gesamt > fragen.length ? (
          <TouchableOpacity style={S.btnGhost} onPress={() => laden(Math.floor(fragen.length / 100))}>
            <Text style={S.btnGhostText}>{t('mitbestimmung.mehr')}</Text>
          </TouchableOpacity>
        ) : null}

        {darfMitmachen ? (
          <View style={S.card} testID="mb-neu">
            <Text style={S.title}>{t('mitbestimmung.neuTitel')}</Text>
            <TextInput style={S.input} value={titel} onChangeText={setTitel} maxLength={TITEL_MAX} placeholder={t('mitbestimmung.feldTitel')}
              placeholderTextColor={theme.muted} testID="mb-titel" />
            <TextInput style={[S.input, S.mehrzeilig]} value={text} onChangeText={setText} maxLength={TEXT_MAX} multiline
              placeholder={t('mitbestimmung.feldText')} placeholderTextColor={theme.muted} testID="mb-text" />
            <View style={S.reihe}>
              {(['janein', 'zahl'] as const).map((a) => (
                <TouchableOpacity key={a} style={[S.wahl, art === a && S.gewaehlt]} onPress={() => setArt(a)} testID={'mb-art-' + a}>
                  <Text style={S.btnGhostText}>{a === 'janein' ? t('mitbestimmung.artJaNein') : t('mitbestimmung.artZahl')}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {art === 'zahl' ? (
              <View style={S.reihe}>
                <TextInput style={[S.input, S.halb]} value={min} onChangeText={setMin} keyboardType="number-pad" maxLength={7}
                  placeholder={t('mitbestimmung.feldMin')} placeholderTextColor={theme.muted} />
                <TextInput style={[S.input, S.halb]} value={max} onChangeText={setMax} keyboardType="number-pad" maxLength={7}
                  placeholder={t('mitbestimmung.feldMax')} placeholderTextColor={theme.muted} />
              </View>
            ) : null}
            <Text style={S.klein}>{t('mitbestimmung.feldTage')}</Text>
            <TextInput style={S.input} value={tage} onChangeText={setTage} keyboardType="number-pad" maxLength={2}
              placeholder={`${TAGE_MIN}–${TAGE_MAX}`} placeholderTextColor={theme.muted} testID="mb-tage" />
            <Text style={S.klein}>{t('mitbestimmung.stellenHinweis')}</Text>
            <TouchableOpacity style={S.btnGhost} disabled={!!beschaeftigt || !titel.trim()} onPress={neueFrage} testID="mb-stellen">
              <Text style={S.btnGhostText}>{t('mitbestimmung.stellenBtn')}</Text>
            </TouchableOpacity>
            {beschaeftigt === 'neu' ? <ActivityIndicator color={theme.accent} /> : null}
            {meldung.neu ? <Text style={S.klein} testID="mb-neu-meldung">{meldung.neu}</Text> : null}
          </View>
        ) : null}

        <TouchableOpacity style={S.btnGhost} onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/wallet'))}>
          <Text style={S.btnGhostText}>{t('common.cancel')}</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { padding: 20, gap: 12 },
  h1: { color: theme.text, fontSize: 22, fontWeight: '800' },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border },
  title: { color: theme.text, fontSize: 16, fontWeight: '800', marginTop: 2 },
  body: { color: theme.muted, fontSize: 13, lineHeight: 19, marginTop: 6 },
  klein: { color: theme.muted, fontSize: 11.5, lineHeight: 16, marginTop: 4 },
  hinweis: { color: theme.gold, fontSize: 12.5, lineHeight: 18 },
  warnung: { color: theme.gold, fontSize: 12.5 },
  oeffentlich: { color: theme.gold, fontSize: 12, lineHeight: 17, marginTop: 8, fontWeight: '600' },
  zahl: { color: theme.text, fontSize: 12.5, fontWeight: '600', marginTop: 8 },
  reihe: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  wahl: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, paddingVertical: 8, paddingHorizontal: 14 },
  gewaehlt: { borderColor: theme.accent },
  input: {
    color: theme.text, backgroundColor: theme.bg, borderRadius: 8, borderWidth: 1, borderColor: theme.border,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, marginTop: 8,
  },
  mehrzeilig: { minHeight: 80, textAlignVertical: 'top' },
  halb: { flex: 1 },
  btnGhost: { marginTop: 10, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 10, alignItems: 'center' },
  btnGhostText: { color: theme.text, fontSize: 13, fontWeight: '600' },
});
