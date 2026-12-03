#!/bin/sh
# Builds the size-optimised engine: build/engine/doom.wasm
set -e
cd "$(dirname "$0")/.."
SRC=vendor/doomgeneric/doomgeneric
OUT=${OUT:-build/engine}
rm -rf "$OUT" && mkdir -p "$OUT/src"
cp "$SRC"/*.c "$SRC"/*.h "$OUT/src/"
cp engine/dg_web.c "$OUT/src/"
cp engine/stubs.c "$OUT/src/"
python3 -I engine/patch.py "$OUT/src"
FILES="dummy doomdef doomstat dstrings d_event d_items d_iwad d_loop d_main d_mode d_net g_game
hu_lib hu_stuff info i_scale i_sound i_system i_timer memio m_argv m_bbox m_cheat 
m_controls m_fixed m_menu m_misc m_random p_ceilng p_doors p_enemy p_floor p_inter p_lights p_map p_maputl p_mobj p_plats
p_pspr p_setup p_sight p_spec p_switch p_telept p_tick p_user r_bsp r_data r_draw r_main r_plane r_segs r_sky
r_things sounds st_lib st_stuff s_sound tables v_video w_file w_main w_wad z_zone
i_input i_video doomgeneric dg_web stubs"
SRCS=""; for f in $FILES; do SRCS="$SRCS $OUT/src/$f.c"; done
emcc -Oz -flto -w -DFEATURE_SOUND $EXTRA_CFLAGS -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 \
  -sSTANDALONE_WASM --no-entry -sFILESYSTEM=0 -sINITIAL_MEMORY=${MEMORY:-3145728} -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=262144 -Wl,--strip-all \
  $SRCS -o "$OUT/doom.wasm"
ls -l "$OUT/doom.wasm"
