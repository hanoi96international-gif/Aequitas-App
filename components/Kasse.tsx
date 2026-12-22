import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';
import { getVerlauf, getWirtschaftKonto } from '@/lib/api';
import { signierChainId } from '@/lib/ketteLive';
import { fehlerMeldung } from '@/lib/quantenS';
import { csv, tagesliste, zahlungEingegangen, zahlungslink, type KassenEintrag } from '@/lib/unternehmen';

// Kasse: Betrag eingeben, Zahlungscode (EIP-681) zeigen, auf den Eingang warten.
// Fuer jede Adresse: das Unternehmenskonto (app/unternehmen.tsx) und das eigene
// Menschenkonto im Wallet (Pilotladen ohne Unternehmenskonto, docs/PILOTLADEN.md
// der Kette). Gezahlt wird mit einer gewoehnlichen Ueberweisung; es entsteht kein
// Guthaben und kein Minus (docs/AUFBAU_FAHRPLAN.md). Warten ist auf WARTEN_MS
// begrenzt, die Abfrage auf 200 Eintraege.

const WARTEN_MS = 5 * 60_000;

function jetzt(): number {
  return Math.floor(Date.now() / 1000);
}

export function alsKasse(e: { zeit: number; betrag: number; gegenpartei?: string; tx_hash?: string; richtung: string }): KassenEintrag {
  return {
    zeit: e.zeit,
    betrag: e.betrag,
    gegenkonto: e.gegenpartei ?? '',
    tx: e.tx_hash ?? '',
    richtung: e.richtung === 'ein' || e.richtung === 'aus' ? e.richtung : 'neutral',
  };
}

export function Kasse({ adresse, setFehler }: { adresse: string; setFehler: (s: string) => void }) {
  const { t } = useLanguage();
  const [betrag, setBetrag] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [bezahlt, setBezahlt] = useState<{ betrag: number; art: string } | null>(null);
  const [heute, setHeute] = useState<KassenEintrag[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const tag = new Date().toISOString().slice(0, 10);
  const ladeHeute = useCallback(async () => {
    try {
      const v = await getVerlauf(adresse, 0, 200);
      const l = (v?.eintraege ?? []).map(alsKasse);
      setHeute(tagesliste(l, tag));
      return l;
    } catch {
      return [];
    }
  }, [adresse, tag]);

  useEffect(() => {
    ladeHeute();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [ladeHeute]);

  async function anzeigen() {
    setFehler('');
    setBezahlt(null);
    // Chain-ID live vom Knoten (Wechsel 1926 -> 19260930): ohne bestaetigte
    // ID kein Zahlungslink.
    let chainId: number;
    try {
      chainId = await signierChainId();
    } catch (e: any) {
      setFehler(t('firma.fehler').replace('{meldung}', fehlerMeldung(e)));
      return;
    }
    let l: string;
    try {
      l = zahlungslink(adresse, betrag.replace(',', '.'), chainId);
    } catch {
      setFehler(t('firma.betragUngueltig'));
      return;
    }
    setLink(l);
    const soll = Number(betrag.replace(',', '.'));
    const seit = jetzt() - 5;
    const start = Date.now();
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(async () => {
      if (Date.now() - start > WARTEN_MS) {
        if (timer.current) clearInterval(timer.current);
        return;
      }
      const e = zahlungEingegangen(await ladeHeute(), soll, seit);
      if (e) {
        if (timer.current) clearInterval(timer.current);
        let art = 'frei';
        try {
          art = (await getWirtschaftKonto(e.gegenkonto)).art ?? 'frei';
        } catch {
          /* unbekannt bleibt frei */
        }
        setBezahlt({ betrag: e.betrag, art });
        setLink(null);
      }
    }, 3000);
  }

  return (
    <View style={S.card}>
      <Text style={S.title}>{t('firma.kasse')}</Text>
      <TextInput
        style={S.input}
        value={betrag}
        onChangeText={(v) => setBetrag(v.replace(/[^0-9.,]/g, ''))}
        placeholder={t('firma.betrag')}
        placeholderTextColor={theme.muted}
        keyboardType="decimal-pad"
      />
      <TouchableOpacity style={S.btn} onPress={anzeigen} activeOpacity={0.85}>
        <Text style={S.btnText}>{t('firma.zahlungAnzeigen')}</Text>
      </TouchableOpacity>
      {link ? (
        <View style={S.qr}>
          <QRCode value={link} size={200} backgroundColor={theme.card} color={theme.text} />
          <Text style={S.klein}>{t('firma.wartet')}</Text>
        </View>
      ) : null}
      {bezahlt ? (
        <Text style={S.ok}>
          {t('firma.bezahlt')
            .replace('{betrag}', bezahlt.betrag.toFixed(2))
            .replace('{art}', t(bezahlt.art === 'mensch' ? 'firma.artMensch' : bezahlt.art === 'unternehmen' ? 'firma.artUnternehmen' : 'firma.artFrei'))}
        </Text>
      ) : null}
      <Text style={S.sub}>{t('firma.heute')}</Text>
      {heute.filter((e) => e.richtung !== 'neutral').length === 0 ? (
        <Text style={S.klein}>{t('firma.keineEingaenge')}</Text>
      ) : (
        heute
          .filter((e) => e.richtung !== 'neutral')
          .slice(0, 50)
          .map((e) => (
            <View key={e.tx + e.richtung} style={S.zeile}>
              <Text style={S.klein}>{new Date(e.zeit * 1000).toLocaleTimeString()}</Text>
              <Text style={e.richtung === 'ein' ? S.ein : S.aus}>
                {e.richtung === 'ein' ? '+' : '−'}
                {e.betrag.toFixed(2)}
              </Text>
            </View>
          ))
      )}
      <TouchableOpacity style={S.btnGhost} onPress={() => Share.share({ message: csv(heute), title: 'aequitas-' + tag + '.csv' })}>
        <Text style={S.btnGhostText}>{t('firma.csvTeilen')}</Text>
      </TouchableOpacity>
    </View>
  );
}

const S = StyleSheet.create({
  aus: { color: theme.text, fontSize: 13 },
  btn: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnGhost: { marginTop: 12, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 12, alignItems: 'center' },
  btnGhostText: { color: theme.text, fontSize: 14, fontWeight: '600' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 18, borderWidth: 1, borderColor: theme.border },
  ein: { color: theme.neon, fontSize: 13, fontWeight: '700' },
  input: {
    color: theme.text, backgroundColor: theme.bg, borderRadius: 8, borderWidth: 1, borderColor: theme.border,
    paddingHorizontal: 12, paddingVertical: 10, marginTop: 8, fontSize: 14,
  },
  klein: { color: theme.muted, fontSize: 11.5, lineHeight: 16, marginTop: 6 },
  ok: { color: theme.neon, fontSize: 13, lineHeight: 19, marginTop: 10 },
  qr: { alignItems: 'center', marginTop: 14 },
  sub: { color: theme.text, fontSize: 13, fontWeight: '700', marginTop: 12, marginBottom: 6 },
  title: { color: theme.text, fontSize: 17, fontWeight: '800', marginBottom: 8 },
  zeile: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.border },
});
