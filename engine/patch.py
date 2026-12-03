"""Source patches applied to a copy of doomgeneric before building (vendor/ stays untouched).
usage: patch.py <src dir>"""
import re, sys, os
D = sys.argv[1]
def edit(name, fn):
    p = os.path.join(D, name); s = open(p).read(); t = fn(s)
    assert t != s, f"patch for {name} did not apply"
    open(p, "w").write(t)

# The game data lives in memory, so "does this file exist" is always yes for it.
edit("m_misc.c", lambda s: s.replace("boolean M_FileExists(char *filename)\n{",
     'boolean M_FileExists(char *filename)\n{\n    if (!strcmp(filename, "doom.wad")) return true;'))

# Trig tables: 64 KB of constants in the binary become three small loops run at start-up.
# Values can differ from the originals by one unit, which only matters for demo playback (removed).
def tables(s):
    for name in ("finetangent", "finesine", "tantoangle"):
        s = re.sub(r"const (int|angle_t) %s\[(\d+)\] =\s*\{.*?\n\};" % name, r"\1 %s[\2];" % name, s, flags=re.S)
    return s + '''
#include <math.h>
void dg_init_tables(void)
{
    const double step = 6.283185307179586 / FINEANGLES;
    int i;
    for (i = 0; i < 5 * FINEANGLES / 4; i++) finesine[i] = (int)(65536.0 * sin((i + 0.5) * step));
    for (i = 0; i < FINEANGLES / 2; i++) finetangent[i] = (int)(65536.0 * tan((i - FINEANGLES / 4 + 0.5) * step));
    for (i = 0; i <= SLOPERANGE; i++) tantoangle[i] = (angle_t)(atan((double)i / SLOPERANGE) * (4294967296.0 / 6.283185307179586));
}
'''
edit("tables.c", tables)
edit("tables.h", lambda s: s.replace("extern const fixed_t finesine", "extern fixed_t finesine")
     .replace("extern const fixed_t finetangent", "extern fixed_t finetangent")
     .replace("extern const angle_t tantoangle", "extern angle_t tantoangle"))

# Stateless page: no save or load, no demo recording or playback, no screenshots.
def body(name, new):
    def fn(s):
        m = re.search(r"^(?:[A-Za-z_][\w \t\*]*[ \t\*])?%s\s*\([^;{]*?\)\s*\{" % name, s, flags=re.M)
        assert m, name
        i, depth = m.end(), 1
        while depth:
            depth += {"{": 1, "}": -1}.get(s[i], 0); i += 1
        return s[:m.end()] + " " + new + " }" + s[i:]
    return fn
for name, new in (("G_DoLoadGame", "gameaction = ga_nothing;"), ("G_DoSaveGame", "gameaction = ga_nothing;"),
                  ("G_DoPlayDemo", "gameaction = ga_nothing;"), ("G_RecordDemo", ""), ("G_BeginRecording", ""),
                  ("G_TimeDemo", ""), ("G_CheckDemoStatus", "return false;"), ("G_ReadDemoTiccmd", ""),
                  ("G_WriteDemoTiccmd", "")):
    edit("g_game.c", body(name, new))
edit("v_video.c", body("V_ScreenShot", ""))

# ---- Game flow: a roguelike run. Title screen -> New Game -> pick a skill -> play.
# Death ends the run (back to the title). Finishing a level moves to the next one, keeping weapons
# and health; clearing the last one ends the run. No score screen, finale, episode select or help pages.
def title_only(s):
    return body("D_DoAdvanceDemo", '''
    players[consoleplayer].playerstate = PST_LIVE;
    advancedemo = false; usergame = false; paused = false; gameaction = ga_nothing;
    demosequence = 0; pagetic = 0x7fffffff; gamestate = GS_DEMOSCREEN; pagename = "TITLEPIC";''')(s)
edit("d_main.c", title_only)

edit("g_game.c", lambda s: "extern int dg_arcade, dg_loop, dg_kills, dg_tics, dg_summary;\nvoid dg_new_level(void);\nvoid D_StartTitle(void);\n" + s)
edit("g_game.c", body("G_DoReborn", "D_StartTitle();"))
edit("g_game.c", body("G_DeferedInitNew", "d_skill = skill; d_episode = episode; d_map = map; dg_loop = dg_kills = dg_tics = dg_summary = 0; gameaction = ga_newgame;"))
edit("g_game.c", body("G_DoCompleted", '''
    int i;
    char next[9];
    gameaction = ga_nothing;
    dg_kills += players[consoleplayer].killcount;
    dg_tics += leveltime;
    dg_loop++;
    for (i = 0; i < MAXPLAYERS; i++)
        if (playeringame[i]) G_PlayerFinishLevel(i);
    if (!dg_arcade)
    {
        // Campaign: on to the next level, or the run is complete (E1M9 is the arcade slot, not a campaign level).
        M_snprintf(next, sizeof(next), "E1M%d", gamemap + 1);
        if (gamemap + 1 == 9 || W_CheckNumForName(next) < 0) { dg_summary = 1; D_StartTitle(); return; }
        gamemap++;
    }
    gameaction = ga_loadlevel;'''))
# Arcade: ask the page for a fresh level just before the engine loads it.
edit("g_game.c", lambda s: s.replace("P_SetupLevel (gameepisode, gamemap, 0, gameskill);", "dg_new_level();\n    P_SetupLevel (gameepisode, gamemap, 0, gameskill);", 1))
# Score screen, drawn under the menu.
edit("d_main.c", lambda s: "void dg_overlay(void);\n" + s.replace("    M_Drawer ();          // menu is drawn even on top of everything", "    dg_overlay();\n    M_Drawer ();          // menu is drawn even on top of everything", 1))

# Missing switch textures are skipped instead of stopping the game (the cut-down data only has some).
edit("p_switch.c", lambda s: s.replace("switchlist[index++] = R_TextureNumForName(", "switchlist[index++] = R_CheckTextureNumForName("))

def menu(s):
    # Two entries, New Game and Arcade, drawn as text in the HUD font (so no menu graphics are shipped).
    a, b = s.index("enum\n{\n    newgame = 0,"), s.index("menu_t  MainDef =")
    s = s[:a] + '''enum { newgame = 0, arcade, main_end, options, loadgame, savegame, readthis, quitdoom } main_e;

extern int dg_arcade;
void dg_text(int x, int y, int scale, const char *s);
void M_Arcade(int choice)
{
    dg_arcade = 1;
    G_DeferedInitNew(sk_medium, 1, 9);
    M_ClearMenus();
}

menuitem_t MainMenu[]=
{
    {1,"",M_NewGame,'n'},
    {1,"",M_Arcade,'a'}
};

''' + s[b:]
    s = s.replace("MainMenu[readthis] = MainMenu[quitdoom];", "")
    s = s.replace("    &EpiDef,\t\t// previous menu\n    NewGameMenu,", "    &MainDef,\t\t// previous menu\n    NewGameMenu,")
    for lump in ("M_JKILL", "M_ROUGH", "M_HURT", "M_ULTRA", "M_NMARE"): s = s.replace('"%s"' % lump, '""')
    s = body("M_NewGame", "dg_arcade = 0; M_SetupNextMenu(&NewDef);")(s)
    s = body("M_DrawMainMenu", '''
    V_DrawPatchDirect(94, 2, W_CacheLumpName(DEH_String("M_DOOM"), PU_CACHE));
    dg_text(MainDef.x, MainDef.y, 2, "NEW GAME");
    dg_text(MainDef.x, MainDef.y + LINEHEIGHT, 2, "ARCADE");''')(s)
    s = body("M_DrawNewGame", '''
    static const char *skill[] = { "EASY", "NORMAL", "HARD", "BRUTAL", "MAYHEM" };
    int i;
    dg_text(96, 14, 2, "NEW GAME");
    dg_text(54, 40, 1, "CHOOSE SKILL LEVEL:");
    for (i = 0; i < 5; i++) dg_text(NewDef.x, NewDef.y + i * LINEHEIGHT, 2, skill[i]);''')(s)
    for name in ("M_ReadSaveStrings", "M_DrawLoad", "M_LoadSelect", "M_LoadGame", "M_DrawSave", "M_DoSave", "M_SaveSelect",
                 "M_SaveGame", "M_QuickSaveResponse", "M_QuickSave", "M_QuickLoadResponse", "M_QuickLoad", "M_DrawReadThis1",
                 "M_DrawReadThis2", "M_DrawSound", "M_Sound", "M_DrawEpisode", "M_Episode", "M_DrawOptions", "M_Options",
                 "M_EndGameResponse", "M_EndGame", "M_ReadThis", "M_ReadThis2", "M_FinishReadThis", "M_QuitResponse", "M_QuitDOOM"):
        s = body(name, "")(s)
    return s
edit("m_menu.c", menu)

# No music is shipped, so never go looking for a music track.
edit("s_sound.c", body("S_ChangeMusic", ""))

# Sound effects are played by the page (Web Audio); the engine only says which one, how loud, and where.
edit("i_sound.c", lambda s: s.replace("#include <SDL_mixer.h>", "").replace("music_module = &DG_music_module;", ""))

# Screen wipes (the "melt" between screens) run as a busy loop inside one call, which would freeze a browser tab.
def no_wipe(s):
    a = s.index("    if (gamestate != wipegamestate)"); b = s.index("    if (gamestate == GS_LEVEL && gametic)", a)
    return s[:a] + "    wipe = false;\n\n" + s[b:]
edit("d_main.c", no_wipe)

# The cut-down data has only episode 1 levels, which would make the engine treat it as the shareware
# release and lock out the plasma rifle and BFG. It is the full arsenal, so say so.
edit("d_main.c", lambda s: s.replace("            gamemode = shareware;", "            gamemode = registered;", 1))

# Memory: the game data is read in place (never copied into the engine's allocator), so the allocator needs
# far less than the 6 MB doomgeneric reserves by default: 1.5 MB held up through all five levels and 12 arcade
# depths in tools/boot.mjs, where 1 MB also did.
zone_kb = int(os.environ.get("ZONE_KB", "1536"))
edit("i_system.c", lambda s: s.replace("        *size = default_ram * 1024 * 1024;", f"        *size = {zone_kb} * 1024;"))

# ---- Streaming: pictures and levels arrive from DNS while the game runs, and leave when not needed.
# A level waits on screen ("loading from DNS") until the page says everything it needs is in memory.
edit("g_game.c", lambda s: s.replace("void G_DoLoadLevel (void) \n{ ", """int dg_level_ready(void);
extern int dg_waiting;
void G_DoLoadLevel (void) 
{ 
    if (!dg_level_ready())
    {
        dg_waiting = 1;
        gameaction = ga_nothing;
        gamestate = GS_INTERMISSION;      // nothing is drawn over the last frame while waiting
        return;
    }
""", 1))
edit("g_game.c", lambda s: s.replace("void G_Ticker (void) \n{ ", """void G_Ticker (void) 
{ 
    // Nothing runs while a level waits for its data (a new player would otherwise be "reborn" early).
    if (dg_waiting)
    {
        if (!dg_level_ready()) return;
        dg_waiting = 0;
        G_DoLoadLevel();    // now, before the reborn check below sees a player not yet spawned
    }
""", 1))
# A wall's columns are found from the picture as it is now, since a picture can be swapped for its full
# version after start-up (the offsets worked out at start-up came from a stand-in).
edit("r_data.c", lambda s: s.replace("""    if (lump > 0)
	return (byte *)W_CacheLumpNum(lump,PU_CACHE)+ofs;""", """    if (lump > 0)
    {
	patch_t *p = W_CacheLumpNum(lump, PU_CACHE);
	return (byte *)p + LONG(p->columnofs[col]) + 3;
    }""", 1))
