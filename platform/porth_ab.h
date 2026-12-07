// One run that measures a run-time switch both ways (PORTH_AB, porth.c).
#ifndef PORTH_AB_H
#define PORTH_AB_H
#ifdef __cplusplus
extern "C" {
#endif
// whether `name` is the switch being measured: ask once and keep the answer
int porth_ab_is(const char *name);
// 1 during the blocks of frames in which that switch is off
extern int porth_ab_off;
#ifdef __cplusplus
}
#endif
#endif
