#pragma once
/// Only in a build for the emulator ("build.sh emu"), never in the released mod: without a headset nothing in the game can be pressed.
/// It reads what to do from do.txt in the mod's folder and says in the log what the game does.
namespace OneFifteen::Emu { void Begin(); }
