// Empty stand-ins for everything a stateless, single-session page never needs:
// config files, save games, joystick, CD music, the quit screen, and WAD checksums.
#include <stdio.h>
#include "doomtype.h"
#include "sha1.h"

// config: variables keep the defaults they are initialised with in the source
char *configdir = "";
void M_LoadDefaults(void) {}
void M_SaveDefaults(void) {}
void M_SetConfigDir(char *dir) { (void)dir; }
void M_SetConfigFilenames(char *a, char *b) { (void)a; (void)b; }
void M_BindVariable(char *name, void *variable) { (void)name; (void)variable; }
boolean M_SetVariable(char *name, char *value) { (void)name; (void)value; return false; }
int M_GetIntVariable(char *name) { (void)name; return 0; }
const char *M_GetStrVariable(char *name) { (void)name; return ""; }
float M_GetFloatVariable(char *name) { (void)name; return 0; }
char *M_GetSaveGameDir(char *iwadname) { (void)iwadname; return ""; }

// save games
FILE *save_stream;
boolean savegame_error;
char *P_TempSaveGameFile(void) { return ""; }
char *P_SaveGameFile(int slot) { (void)slot; return ""; }
boolean P_ReadSaveGameHeader(void) { return false; }
void P_WriteSaveGameHeader(char *d) { (void)d; }
boolean P_ReadSaveGameEOF(void) { return false; }
void P_WriteSaveGameEOF(void) {}
void P_ArchivePlayers(void) {}
void P_UnArchivePlayers(void) {}
void P_ArchiveWorld(void) {}
void P_UnArchiveWorld(void) {}
void P_ArchiveThinkers(void) {}
void P_UnArchiveThinkers(void) {}
void P_ArchiveSpecials(void) {}
void P_UnArchiveSpecials(void) {}

// end-of-level statistics dump
void StatCopy(void *stats) { (void)stats; }
void StatDump(void) {}

// joystick, CD music, quit screen
void I_InitJoystick(void) {}
void I_ShutdownJoystick(void) {}
void I_UpdateJoystick(void) {}
void I_BindJoystickVariables(void) {}
int I_CDMusInit(void) { return -1; }
void I_CDMusPrintStartup(void) {}
int I_CDMusPlay(int t) { (void)t; return 0; }
int I_CDMusStop(void) { return 0; }
int I_CDMusResume(void) { return 0; }
int I_CDMusSetVolume(int v) { (void)v; return 0; }
int I_CDMusFirstTrack(void) { return 0; }
int I_CDMusLastTrack(void) { return 0; }
int I_CDMusTrackLength(int t) { (void)t; return 0; }
void I_Endoom(byte *data) { (void)data; }

// checksums (only used to match network players and demos)
void W_Checksum(sha1_digest_t digest) { (void)digest; }
void SHA1_Init(sha1_context_t *c) { (void)c; }
void SHA1_Update(sha1_context_t *c, byte *b, size_t n) { (void)c; (void)b; (void)n; }
void SHA1_Final(sha1_digest_t d, sha1_context_t *c) { (void)d; (void)c; }
void SHA1_UpdateInt32(sha1_context_t *c, unsigned int v) { (void)c; (void)v; }
void SHA1_UpdateString(sha1_context_t *c, char *s) { (void)c; (void)s; }

// score screen and end-of-episode finale: the run loops instead
void WI_Start(void *stats) { (void)stats; }
void WI_Ticker(void) {}
void WI_Drawer(void) {}
void WI_End(void) {}
void F_StartFinale(void) {}
void F_Ticker(void) {}
void F_Drawer(void) {}
boolean F_Responder(void *event) { (void)event; return false; }

// automap: cut (its code and number graphics cost more than a roguelike run needs)
#include "m_cheat.h"
boolean automapactive = false;
cheatseq_t cheat_amap = CHEAT("iddt", 0);
boolean AM_Responder(void *ev) { (void)ev; return false; }
void AM_Ticker(void) {}
void AM_Drawer(void) {}
void AM_Stop(void) {}

// screen wipes: never started (see patch.py)
int wipe_StartScreen(int x, int y, int w, int h) { (void)x; (void)y; (void)w; (void)h; return 0; }
int wipe_EndScreen(int x, int y, int w, int h) { (void)x; (void)y; (void)w; (void)h; return 0; }
int wipe_ScreenWipe(int kind, int x, int y, int w, int h, int tics) { (void)kind; (void)x; (void)y; (void)w; (void)h; (void)tics; return 1; }
