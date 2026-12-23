#!/usr/bin/env bash
# Prueft das Handmodell in der fertigen APK oder im fertigen AAB
# (build-apk.yml, nach dem Bauen).
#
# Der Gradle-Task downloadHandLandmarker prueft das Modell schon vor dem
# Packen gegen hand_landmarker.task.sha256. Dieses Skript prueft, was
# tatsaechlich im Paket gelandet ist: Beim Zusammenfuehren der Assets kann
# eine Bibliothek eine gleichnamige Datei mitbringen, und ein Bau, der den
# Task uebergeht, faellt nur hier auf. Ohne Modell scheitert die
# Handerkennung erst auf dem Geraet, mit einer Meldung, die auf etwas
# anderes zeigt ("doesn't have a slash in it").
#
# Fail-closed: Das Paket muss genau einen Eintrag namens
# hand_landmarker.task haben, am Ort, den der Pakettyp vorgibt
# (APK: assets/hand_landmarker.task, AAB: base/assets/hand_landmarker.task),
# und dessen SHA-256 muss der in der Summendatei gleichen. Alles andere,
# auch ein unlesbares Paket oder eine falsch geformte Summendatei, bricht ab.
#
# Aufruf: handmodell_pruefen.sh PAKET SUMMENDATEI
#   PAKET       = .apk oder .aab
#   SUMMENDATEI = modules/mediapipe-hand-detector/android/hand_landmarker.task.sha256
set -euo pipefail
export LC_ALL=C

fehler() { echo "::error title=Handmodell falsch::$1"; exit 1; }

[ "$#" -eq 2 ] || fehler "Aufruf: handmodell_pruefen.sh PAKET SUMMENDATEI"
paket="$1"; summen="$2"

[ -f "$paket" ] || fehler "Paket $paket fehlt"
[ -f "$summen" ] || fehler "Summendatei $summen fehlt"

# Dieselbe Form, die der Gradle-Task verlangt: genau die Zeile
# "<SHA-256 in Kleinbuchstaben>  hand_landmarker.task", danach hoechstens
# ein Zeilenende, sonst nichts (kein \r, keine zweite Zeile).
inhalt="$(cat "$summen"; echo .)"; inhalt="${inhalt%.}"
muster=$'^([0-9a-f]{64})  hand_landmarker\\.task\n?$'
[[ "$inhalt" =~ $muster ]] || fehler "$summen muss genau die Zeile '<SHA-256>  hand_landmarker.task' enthalten"
soll="${BASH_REMATCH[1]}"

case "$paket" in
  *.apk) ort="assets/hand_landmarker.task" ;;
  *.aab) ort="base/assets/hand_landmarker.task" ;;
  *) fehler "Paket $paket ist weder .apk noch .aab" ;;
esac

namen="$(unzip -Z1 "$paket" 2>/dev/null)" || fehler "Paket $paket ist kein lesbares Zip-Archiv"

# Genau ein Eintrag mit dem Namen des Modells, egal in welchem Ordner: Zwei
# davon (auch zwei gleichnamige Eintraege am selben Ort) lassen offen,
# welchen die App liest.
anzahl="$(printf '%s\n' "$namen" | grep -cE '(^|/)hand_landmarker\.task$' || true)"
[ "$anzahl" = 1 ] || fehler "Paket $paket hat $anzahl Eintraege namens hand_landmarker.task, erwartet genau einen unter $ort"
# Ohne Pipe: grep -q hoert beim ersten Treffer auf, ein printf davor braeche bei
# einer langen Liste ab, und wegen pipefail hiesse das "liegt nicht dort".
grep -qFx "$ort" <<< "$namen" || fehler "Das Handmodell liegt in $paket nicht unter $ort"

ist="$(unzip -p "$paket" "$ort" | sha256sum | cut -d' ' -f1)" || fehler "Das Handmodell in $paket ist nicht lesbar"
[ "$ist" = "$soll" ] || fehler "Das Handmodell in $paket hat SHA-256 $ist, erwartet $soll ($summen)"

echo "Handmodell in $paket: $ort, SHA-256 $ist wie in $summen"
