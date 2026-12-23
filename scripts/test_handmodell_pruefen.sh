#!/usr/bin/env bash
# Tests fuer handmodell_pruefen.sh: die Gutfaelle (APK und AAB) und jeder
# Weg, ein falsches, fehlendes, doppeltes oder verschobenes Modell, ein
# kaputtes Paket oder eine falsch geformte Summendatei durchzubringen.
set -euo pipefail
cd "$(dirname "$0")"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
ok=0; schlecht=0
ECHTE_SUMME=../modules/mediapipe-hand-detector/android/hand_landmarker.task.sha256

# Ein Testmodell (kein echtes, aber gross genug, um komprimiert zu werden)
# und seine Summendatei.
seq 1 50000 > "$t/modell"
SHA="$(sha256sum "$t/modell" | cut -d' ' -f1)"
printf '%s  hand_landmarker.task\n' "$SHA" > "$t/summe"
echo "kein Modell" > "$t/anderes"
head -c 100000 "$t/modell" > "$t/kurz"
cp "$t/modell" "$t/laenger"; printf 'x' >> "$t/laenger"
: > "$t/leer"

# Zip-Archiv aus Paaren "Name im Archiv=Datei". Gleiche Namen bleiben doppelt
# stehen (zipfile warnt nur). "-0" vor den Paaren speichert ohne Kompression.
paket() { # ziel [-0] name=quelle...
  python3 -I - "$@" 2>/dev/null <<'PY'
import sys, zipfile
ziel, *rest = sys.argv[1:]
art = zipfile.ZIP_DEFLATED
if rest and rest[0] == "-0":
    art = zipfile.ZIP_STORED
    rest = rest[1:]
with zipfile.ZipFile(ziel, "w") as z:
    for paar in rest:
        name, quelle = paar.split("=", 1)
        # ZipInfo statt write(): write() wuerde einen fuehrenden
        # Schraegstrich still entfernen.
        info = zipfile.ZipInfo(name, date_time=(2026, 12, 3, 0, 0, 0))
        info.compress_type = art
        with open(quelle, "rb") as f:
            z.writestr(info, f.read())
PY
}

soll() { # erwartung beschreibung paket [summendatei]
  if bash ./handmodell_pruefen.sh "$3" "${4:-$t/summe}" >/dev/null 2>&1; then ist=an; else ist=ab; fi
  if [ "$ist" = "$1" ]; then ok=$((ok + 1)); else echo "FALSCH: $2 (erwartet $1, war $ist)"; schlecht=$((schlecht + 1)); fi
}
summe() { printf "$1" > "$t/s2"; } # Summendatei mit genau diesem Inhalt

APK=assets/hand_landmarker.task
AAB=base/assets/hand_landmarker.task

# Gutfaelle
paket "$t/a.apk" "$APK=$t/modell" classes.dex="$t/anderes"; soll an "APK mit Modell" "$t/a.apk"
paket "$t/b.apk" -0 "$APK=$t/modell"; soll an "APK, Modell ohne Kompression" "$t/b.apk"
paket "$t/c.aab" "$AAB=$t/modell" base/dex/classes.dex="$t/anderes"; soll an "AAB mit Modell" "$t/c.aab"
summe "$SHA  hand_landmarker.task"; soll an "Summendatei ohne Zeilenende" "$t/a.apk" "$t/s2"
# Viele Eintraege nach dem Modell, wie in einer echten APK: mehr als eine Pipe
# fasst (64 KB). Die Suche darf nicht am eigenen fruehen Ende scheitern.
viele=(); for i in $(seq 1 3000); do viele+=("res/drawable-xxhdpi-v4/bild_mit_langem_namen_$i.png=$t/leer"); done
paket "$t/d.apk" "$APK=$t/modell" "${viele[@]}"; soll an "APK mit 3000 Eintraegen nach dem Modell" "$t/d.apk"
paket "$t/d2.apk" "${viele[@]}" classes.dex="$t/anderes"; soll ab "APK mit 3000 Eintraegen ohne Modell" "$t/d2.apk"

# Falsches Modell
paket "$t/f1.apk" "$APK=$t/anderes"; soll ab "anderes Modell" "$t/f1.apk"
paket "$t/f2.apk" "$APK=$t/kurz"; soll ab "abgeschnittenes Modell" "$t/f2.apk"
paket "$t/f3.apk" "$APK=$t/laenger"; soll ab "Modell mit angehaengtem Byte" "$t/f3.apk"
paket "$t/f4.apk" "$APK=$t/leer"; soll ab "leeres Modell" "$t/f4.apk"
soll ab "Testmodell gegen die echte Summe des Repos" "$t/a.apk" "$ECHTE_SUMME"
paket "$t/f5.aab" "$AAB=$t/anderes"; soll ab "AAB mit anderem Modell" "$t/f5.aab"

# Fehlendes, verschobenes oder doppeltes Modell
paket "$t/o1.apk" classes.dex="$t/anderes"; soll ab "APK ohne Modell" "$t/o1.apk"
paket "$t/o2.apk" assets/modelle/hand_landmarker.task="$t/modell"; soll ab "Modell nur in einem Unterordner" "$t/o2.apk"
paket "$t/o3.apk" "$APK=$t/modell" assets/modelle/hand_landmarker.task="$t/modell"; soll ab "zweites Modell in einem Unterordner" "$t/o3.apk"
paket "$t/o4.apk" "$APK=$t/modell" "$APK=$t/modell"; soll ab "zwei gleichnamige Eintraege, beide richtig" "$t/o4.apk"
paket "$t/o5.apk" "$APK=$t/modell" "$APK=$t/anderes"; soll ab "zwei gleichnamige Eintraege, der zweite falsch" "$t/o5.apk"
paket "$t/o6.apk" "$APK=$t/anderes" "$APK=$t/modell"; soll ab "zwei gleichnamige Eintraege, der erste falsch" "$t/o6.apk"
paket "$t/o7.aab" "$APK=$t/modell"; soll ab "AAB mit dem Modell am Ort der APK" "$t/o7.aab"
paket "$t/o8.apk" "$AAB=$t/modell"; soll ab "APK mit dem Modell am Ort des AAB" "$t/o8.apk"
paket "$t/o9.apk" assets/Hand_Landmarker.task="$t/modell"; soll ab "Name in anderer Schreibung" "$t/o9.apk"
paket "$t/o10.apk" assets/hand_landmarker.task.bak="$t/modell"; soll ab "Modell unter anderem Namen" "$t/o10.apk"
paket "$t/o11.apk" "/$APK=$t/modell"; soll ab "Eintrag mit fuehrendem Schraegstrich" "$t/o11.apk"

# Kaputtes oder falsches Paket
cp "$t/anderes" "$t/k1.apk"; soll ab "Paket ist kein Zip" "$t/k1.apk"
: > "$t/k2.apk"; soll ab "leeres Paket" "$t/k2.apk"
paket "$t/k3.zip" "$APK=$t/modell"; soll ab "Paket weder .apk noch .aab" "$t/k3.zip"
soll ab "Paket fehlt" "$t/gibtesnicht.apk"
# Gespeichert (ohne Kompression), dann im Modell eine Ziffer geaendert: Die
# Pruefsumme im Archiv stimmt nicht mehr, und das Modell ist ein anderes.
cp "$t/b.apk" "$t/k4.apk"
python3 -I -c 'import sys; p = sys.argv[1]; d = open(p, "rb").read(); open(p, "wb").write(d.replace(b"\n4711\n", b"\n4712\n", 1))' "$t/k4.apk"
soll ab "Modell im Archiv nachtraeglich geaendert" "$t/k4.apk"
head -c $(($(wc -c < "$t/a.apk") / 2)) "$t/a.apk" > "$t/k5.apk"; soll ab "abgeschnittenes Paket" "$t/k5.apk"

# Summendatei
soll ab "Summendatei fehlt" "$t/a.apk" "$t/gibtesnicht"
summe "$SHA  hand_landmarker.task\n$SHA  hand_landmarker.task\n"; soll ab "Summe doppelt" "$t/a.apk" "$t/s2"
summe "$SHA  hand_landmarker.task\n\n"; soll ab "Leerzeile am Ende" "$t/a.apk" "$t/s2"
summe "$(printf '%s' "$SHA" | tr a-f A-F)  hand_landmarker.task\n"; soll ab "Grossbuchstaben" "$t/a.apk" "$t/s2"
summe "$SHA  hand_landmarker.tflite\n"; soll ab "anderer Dateiname" "$t/a.apk" "$t/s2"
summe "$SHA hand_landmarker.task\n"; soll ab "ein Leerzeichen statt zwei" "$t/a.apk" "$t/s2"
summe "$SHA  hand_landmarker.task\r\n"; soll ab "Zeilenende mit CR" "$t/a.apk" "$t/s2"
summe " $SHA  hand_landmarker.task\n"; soll ab "Leerzeichen am Anfang" "$t/a.apk" "$t/s2"
summe "${SHA:1}  hand_landmarker.task\n"; soll ab "63 Zeichen" "$t/a.apk" "$t/s2"
summe "${SHA}0  hand_landmarker.task\n"; soll ab "65 Zeichen" "$t/a.apk" "$t/s2"
summe ""; soll ab "leere Summendatei" "$t/a.apk" "$t/s2"
summe "$SHA  hand_landmarker.task\n$(sha256sum "$t/anderes" | cut -d' ' -f1)  hand_landmarker.task\n"
soll ab "zweite Zeile mit anderer Summe" "$t/a.apk" "$t/s2"

# Aufruf
if bash ./handmodell_pruefen.sh >/dev/null 2>&1; then echo "FALSCH: ohne Argumente angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi
if bash ./handmodell_pruefen.sh "$t/a.apk" >/dev/null 2>&1; then echo "FALSCH: ohne Summendatei angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi
if bash ./handmodell_pruefen.sh "$t/a.apk" "$t/summe" x >/dev/null 2>&1; then echo "FALSCH: mit drei Argumenten angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi

echo "handmodell_pruefen: $ok richtig, $schlecht falsch"
[ "$schlecht" -eq 0 ]
