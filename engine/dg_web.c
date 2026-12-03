// Browser platform layer for doomgeneric: no SDL, no filesystem.
// The page hands over the game data as one buffer and drives the loop itself.
#include <string.h>
#include "doomgeneric.h"
#include "doomkeys.h"
#include "w_file.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define IMPORT(name) __attribute__((import_module("env"), import_name(#name)))

IMPORT(js_frame) void js_frame(pixel_t *pixels);
IMPORT(js_now) double js_now(void);

static byte *wad_data;
static unsigned int wad_len;

EXPORT(dg_alloc) void *dg_alloc(unsigned int len)
{
    wad_data = malloc(len);
    wad_len = len;
    return wad_data;
}

// ---- game data served from memory instead of a file
extern wad_file_class_t stdc_wad_file;

static wad_file_t *mem_open(char *path)
{
    wad_file_t *f = malloc(sizeof(*f));
    f->file_class = &stdc_wad_file;
    f->mapped = wad_data;
    f->length = wad_len;
    return f;
}
static void mem_close(wad_file_t *f) { free(f); }
static size_t mem_read(wad_file_t *f, unsigned int offset, void *buffer, size_t len)
{
    // No bounds check against the file: generated levels live outside it (see dg_level_lump).
    memcpy(buffer, (void *)((uintptr_t)wad_data + offset), len);
    return len;
}
wad_file_class_t stdc_wad_file = { mem_open, mem_close, mem_read };

// ---- input
#define QUEUE 32
static unsigned short queue[QUEUE];
static unsigned int q_write, q_read;

EXPORT(dg_key) void dg_key(int pressed, int key)
{
    queue[q_write++ % QUEUE] = (unsigned short)((pressed << 8) | (key & 0xff));
}

int DG_GetKey(int *pressed, unsigned char *key)
{
    if (q_read == q_write) return 0;
    unsigned short k = queue[q_read++ % QUEUE];
    *pressed = k >> 8;
    *key = k & 0xff;
    return 1;
}

// ---- sound effects: handed to the page, which holds the decoded audio
#include "i_sound.h"
IMPORT(js_sfx) void js_sfx(const char *name, int channel, int volume, int pan);
IMPORT(js_sfx_update) void js_sfx_update(int channel, int volume, int pan);
IMPORT(js_sfx_stop) void js_sfx_stop(int channel);
IMPORT(js_sfx_playing) int js_sfx_playing(int channel);

static snddevice_t sfx_devices[] = { SNDDEVICE_SB };
static boolean sfx_init(boolean prefix) { (void)prefix; return true; }
static void sfx_nothing(void) {}
static int sfx_lump(sfxinfo_t *sfx) { (void)sfx; return 0; }
static void sfx_update(int channel, int vol, int sep) { js_sfx_update(channel, vol, sep); }
static int sfx_start(sfxinfo_t *sfx, int channel, int vol, int sep)
{
    js_sfx(sfx->name, channel, vol, sep);
    return channel;
}
static void sfx_stop(int channel) { js_sfx_stop(channel); }
static boolean sfx_playing(int channel) { return js_sfx_playing(channel) != 0; }
static void sfx_cache(sfxinfo_t *sounds, int n) { (void)sounds; (void)n; }

sound_module_t DG_sound_module = {
    sfx_devices, 1, sfx_init, sfx_nothing, sfx_lump, sfx_nothing, sfx_update, sfx_start, sfx_stop, sfx_playing, sfx_cache,
};

// ---- video and time
void DG_Init(void) {}
void DG_DrawFrame(void) { js_frame(DG_ScreenBuffer); }
void DG_SleepMs(uint32_t ms) { (void)ms; }
uint32_t DG_GetTicksMs(void) { return (uint32_t)js_now(); }
void DG_SetWindowTitle(const char *title) { (void)title; }

void dg_init_tables(void);

// ---- run state: nothing here outlives the page
#include <ctype.h>
#include "doomstat.h"
#include "hu_stuff.h"
#include "i_swap.h"
#include "i_video.h"
#include "m_misc.h"
#include "v_patch.h"
#include "w_wad.h"

int dg_arcade;      // 1 while an arcade run is on
int dg_loop;        // levels cleared in this run
int dg_kills;       // kills in levels already cleared
int dg_tics;        // time spent in levels already cleared
int dg_summary;     // 1 = show the "run complete" summary over the title screen

// ---- streaming: the page decides what is in memory. Pictures and levels it has not loaded point at
// small stand-ins; it swaps in the real data when a level needs it, and swaps it out after.
IMPORT(js_level_ready) int js_level_ready(int map, int arcade, int depth);
int dg_waiting;

int dg_level_ready(void) { return js_level_ready(gamemap, dg_arcade, dg_loop); }
void dg_new_level(void) {}

EXPORT(dg_malloc) void *dg_malloc(unsigned int len) { return malloc(len); }
EXPORT(dg_free) void dg_free(void *p) { free(p); }
// Points lump `index` at `len` bytes at `data` (either the real thing or its stand-in).
EXPORT(dg_set_lump) void dg_set_lump(int index, void *data, unsigned int len)
{
    lumpinfo[index].position = (int)((uintptr_t)data - (uintptr_t)wad_data);
    lumpinfo[index].size = (int)len;
}
// Gives up on a level whose data could not be loaded, and goes back to the title.
void D_StartTitle(void);
EXPORT(dg_cancel_load) void dg_cancel_load(void) { dg_waiting = 0; D_StartTitle(); }
// 1 while the title screen is up: the page then lets go of every level's data.
EXPORT(dg_on_title) int dg_on_title(void) { return gamestate == GS_DEMOSCREEN; }
// Which weapons the player has, one bit each, so their on-screen sprites can be loaded.
EXPORT(dg_owned) int dg_owned(void)
{
    int i, bits = 0;
    // A player about to be (re)born starts with nothing carried over, whatever the old run held.
    if (players[consoleplayer].playerstate == PST_REBORN) return 0;
    for (i = 0; i < NUMWEAPONS; i++) if (players[consoleplayer].weaponowned[i]) bits |= 1 << i;
    return bits;
}

// ---- text drawn with the HUD font at any whole-number scale (menus and the score screen)
extern patch_t *hu_font[HU_FONTSIZE];
extern boolean menuactive;

static int glyph(char ch) { int c = toupper((unsigned char)ch) - HU_FONTSTART; return c >= 0 && c < HU_FONTSIZE ? c : -1; }
static int text_width(const char *s, int scale)
{
    int w = 0;
    for (; *s; s++) w += (glyph(*s) < 0 ? 4 : SHORT(hu_font[glyph(*s)]->width)) * scale;
    return w;
}
void dg_text(int x, int y, int scale, const char *s)
{
    for (; *s; s++)
    {
        int c = glyph(*s), col, k, sx, sy;
        patch_t *p;
        if (c < 0) { x += 4 * scale; continue; }
        p = hu_font[c];
        for (col = 0; col < SHORT(p->width); col++)
        {
            byte *post = (byte *)p + LONG(p->columnofs[col]);
            for (; post[0] != 0xff; post += post[1] + 4)
                for (k = 0; k < post[1]; k++)
                    for (sy = 0; sy < scale; sy++)
                        for (sx = 0; sx < scale; sx++)
                        {
                            int px = x + col * scale + sx, py = y + (post[0] + k) * scale + sy;
                            if (px >= 0 && px < 320 && py >= 0 && py < 200) I_VideoBuffer[py * 320 + px] = post[3 + k];
                        }
        }
        x += SHORT(p->width) * scale;
    }
}
static void centred(int y, int scale, const char *s) { dg_text((320 - text_width(s, scale)) / 2, y, scale, s); }

// The score screen: over the view once the player is dead, or over the title after clearing the campaign.
void dg_overlay(void)
{
    player_t *p = &players[consoleplayer];
    int dead = gamestate == GS_LEVEL && p->playerstate == PST_DEAD;
    int kills, secs;
    char line[40];
    if (dg_waiting)
    {
        memset(I_VideoBuffer + 80 * 320, 0, 36 * 320);    // a band over whatever was last on screen
        centred(88, 2, "LOADING FROM DNS");
        return;
    }
    if (menuactive) { dg_summary = 0; return; }
    if (!dead && !dg_summary) return;
    if (dead) p->damagecount = p->bonuscount = 0;   // no red flash over the score
    kills = dg_kills + (dead ? p->killcount : 0);
    secs = (dg_tics + (dead ? leveltime : 0)) / 35;
    memset(I_VideoBuffer + 26 * 320, 0, 138 * 320);      // a black band, so the text reads over any view or tint
    centred(34, 3, dead ? "RUN OVER" : "RUN COMPLETE");
    M_snprintf(line, sizeof(line), "LEVELS CLEARED  %d", dg_loop); centred(76, 2, line);
    M_snprintf(line, sizeof(line), "KILLS  %d", kills); centred(98, 2, line);
    M_snprintf(line, sizeof(line), "TIME  %d:%02d", secs / 60, secs % 60); centred(120, 2, line);
    centred(150, 1, dead ? "PRESS USE TO GO BACK" : "PRESS ANY KEY");
}

// Function-key shortcuts for features that no longer exist.
extern int key_menu_help, key_menu_save, key_menu_load, key_menu_volume, key_menu_qsave,
           key_menu_endgame, key_menu_qload, key_menu_quit, key_menu_incscreen, key_menu_decscreen,
           key_menu_detail, key_menu_messages;

EXPORT(dg_start) void dg_start(void)
{
    static char *argv[] = { "doom", "-iwad", "doom.wad", 0 };
    dg_init_tables();
    key_menu_help = key_menu_save = key_menu_load = key_menu_volume = key_menu_qsave = 0;
    key_menu_endgame = key_menu_qload = key_menu_quit = 0;
    // Shrinking the view needs border graphics that are not shipped.
    key_menu_incscreen = key_menu_decscreen = key_menu_detail = key_menu_messages = 0;
    doomgeneric_Create(3, argv);
}
EXPORT(dg_tick) void dg_tick(void) { doomgeneric_Tick(); }

#ifdef DG_TEST
// Test hooks, compiled only into the test build: 1 = finish the level, 2 = kill the player.
#include "doomstat.h"
#include "p_local.h"
void G_ExitLevel(void);
EXPORT(dg_debug) void dg_debug(int what)
{
    if (what == 1) G_ExitLevel();
    if (what == 2) P_DamageMobj(players[consoleplayer].mo, NULL, NULL, 10000);
}
// 3 = press the exit switch of the current level, the way a player would
#include "r_state.h"
boolean P_UseSpecialLine(mobj_t *thing, line_t *line, int side);
EXPORT(dg_press_exit) int dg_press_exit(void)
{
    int i;
    for (i = 0; i < numlines; i++)
        if (lines[i].special == 11) { P_UseSpecialLine(players[consoleplayer].mo, &lines[i], 0); return i; }
    return -1;
}
#endif
