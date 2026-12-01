#!/usr/bin/env bash
# Memberi CRS yang sama ke semua GeoTIFF elevasi tanpa mengubah nilai piksel.
# Pemakaian: bash scripts/elevation/beri_crs.sh <CRS> <folder_sumber> <folder_hasil>
# Contoh   : bash scripts/elevation/beri_crs.sh EPSG:9470+3855 /mnt/e/DEMNas/Jawa /mnt/e/DEMNas/Jawa_crs
set -euo pipefail
CRS=${1:?CRS, mis. EPSG:9470+3855}
SRC=${2:?folder sumber}
DST=${3:?folder hasil}
[ "$(realpath "$SRC")" != "$(realpath -m "$DST")" ] || { echo "Folder hasil harus berbeda dari sumber" >&2; exit 1; }
mkdir -p "$DST"
export GDAL_PAM_ENABLED=NO          # jangan tulis .aux.xml di folder sumber
LOG="$DST/_log.csv"
[ -f "$LOG" ] || echo "file,status,checksum_sumber,checksum_hasil" > "$LOG"
checksum() { gdalinfo -checksum "$1" | sed -n 's/.*Checksum=\([0-9]*\).*/\1/p' | head -1; }
ok=0; skip=0; fail=0
shopt -s nullglob
for f in "$SRC"/*.tif "$SRC"/*.tiff; do
  name=$(basename "$f"); out="$DST/$name"
  if [ -f "$out" ]; then skip=$((skip+1)); continue; fi
  tmp="$out.tmp.tif"
  if gdal_translate -q -a_srs "$CRS" -co COMPRESS=DEFLATE -co PREDICTOR=3 -co TILED=YES -co BIGTIFF=IF_SAFER "$f" "$tmp"; then
    a=$(checksum "$f"); b=$(checksum "$tmp")
    if [ -n "$a" ] && [ "$a" = "$b" ]; then
      mv "$tmp" "$out"; echo "$name,OK,$a,$b" >> "$LOG"; ok=$((ok+1))
    else
      rm -f "$tmp"; echo "$name,CHECKSUM_BEDA,$a,$b" >> "$LOG"; fail=$((fail+1))
    fi
  else
    rm -f "$tmp"; echo "$name,GAGAL,," >> "$LOG"; fail=$((fail+1))
  fi
  printf '\r%d selesai, %d dilewati, %d gagal' "$ok" "$skip" "$fail"
done
echo; echo "Selesai: $ok diproses, $skip sudah ada (dilewati), $fail gagal. Log: $LOG"
[ "$fail" -eq 0 ]
