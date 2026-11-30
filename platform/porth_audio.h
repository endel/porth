// the mixer behind the runtime's Web Audio and <audio>: see porth_audio.c
#ifndef PORTH_AUDIO_H
#define PORTH_AUDIO_H
#include <stddef.h>
#include <stdint.h>

/** Starts the output device on first use. 1 when sound reaches a device, 0 when the mix only keeps time. */
int porth_audio_open(void);
/** Frames per second of the mix, and seconds mixed so far (AudioContext.currentTime). */
double porth_audio_rate(void);
double porth_audio_time(void);
/** Stops or restarts the clock and the device. */
void porth_audio_suspend(int on);
/** The system put the app in the background, or brought it back: the device stops meanwhile, whatever the program asks. */
void porth_audio_background(int on);

/** Decodes Ogg Vorbis, MP3 or WAV bytes into a buffer of one or two channels. Returns its id, 0 when none of them. */
int porth_audio_buffer_decode(const uint8_t *bytes, size_t size);
int porth_audio_buffer_create(int channels, int frames, double rate);
int porth_audio_buffer_channels(int id);
int porth_audio_buffer_frames(int id);
double porth_audio_buffer_rate(int id);
void porth_audio_buffer_read(int id, int channel, float *out, int frames);
void porth_audio_buffer_write(int id, int channel, const float *in, int frames);

enum { PORTH_NODE_GAIN = 1, PORTH_NODE_PANNER, PORTH_NODE_SOURCE, PORTH_NODE_OSCILLATOR, PORTH_NODE_MEDIA };
/** The node every sound ends at. */
#define PORTH_AUDIO_DESTINATION 1
/** A node id, or 0 when the table is full. */
int porth_audio_node(int kind);
void porth_audio_connect(int from, int to);
/** to 0: from every node it feeds. */
void porth_audio_disconnect(int from, int to);

/**
 * Params by index: gain 0; pan 0; a source's playbackRate 0 and detune 1; an oscillator's frequency 0 and detune 1.
 * op: 0 set now, 1 setValueAtTime, 2 linearRampToValueAtTime, 3 exponentialRampToValueAtTime,
 * 4 setTargetAtTime (extra is the time constant), 5 cancelScheduledValues (from time).
 */
void porth_audio_param(int node, int index, int op, double value, double time, double extra);
double porth_audio_param_value(int node, int index);

void porth_audio_source_buffer(int node, int buffer);
/** start and end in seconds; both 0 loops the whole buffer. */
void porth_audio_source_loop(int node, int loop, double start, double end);
/** duration < 0 plays to the end. Oscillators take when only. */
void porth_audio_source_start(int node, double when, double offset, double duration);
void porth_audio_source_stop(int node, double when);
/** 0 sine, 1 square, 2 sawtooth, 3 triangle. */
void porth_audio_oscillator_type(int node, int type);

/** A media node streams its file as it plays. Returns the duration in seconds, -1 when the bytes aren't audio. */
double porth_audio_media_open(int node, const uint8_t *bytes, size_t size);
void porth_audio_media_play(int node, int on);
void porth_audio_media_seek(int node, double seconds);
double porth_audio_media_time(int node);
void porth_audio_media_loop(int node, int on);
void porth_audio_media_volume(int node, double volume);
/** 1 once, after a media node that doesn't loop reached its end. */
int porth_audio_media_ended(int node);

/**
 * Frees what is done and reports it as (id, reason, value) triples: reason 1 a source that ended, 2 a gain or panner
 * left with no inputs and no automation pending (value is its param, for the runtime to restore if it is used again).
 * Returns the number of triples.
 */
int porth_audio_collect(double *out, int capacity);

#endif
