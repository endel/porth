// LLVM's profile runtime (compiler-rt 22.1.8 lib/profile, zig's LLVM version), built by zig for PORTH_PGO_GEN=1: zig
// ships none. This file stands in for InstrProfilingRuntime.cpp, the one C++ file: instrumented code refers to the
// variable to pull the runtime in, and the constructor has a run write its counts at exit
#include "InstrProfiling.h"
COMPILER_RT_VISIBILITY int INSTR_PROF_PROFILE_RUNTIME_VAR;
__attribute__((constructor)) static void porth_profile_register(void) { __llvm_profile_initialize(); }
