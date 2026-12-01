// A small Web Audio graph mixed on SDL's audio thread: gains, panners (stereo and positioned), biquad filters, delays,
// wave shapers, analysers, buffer and constant sources, oscillators and streamed media, with AudioParam automation. The runtime (runtime/audio.js) mirrors the nodes and drives them by id.
#include "porth_audio.h"
#include <SDL3/SDL.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define STB_VORBIS_HEADER_ONLY
#define STB_VORBIS_NO_STDIO
#define STB_VORBIS_NO_PUSHDATA_API
#include "vendor/stb_vorbis.c"
#define DR_MP3_IMPLEMENTATION
#define DR_MP3_NO_STDIO
#include "vendor/dr_mp3.h"
#define DR_WAV_IMPLEMENTATION
#define DR_WAV_NO_STDIO
#include "vendor/dr_wav.h"

#define RATE 48000.0
#define QUANTUM 128
#define MAX_NODES 1024
#define MAX_BUFFERS 1024
#define PARAM_EVENTS 32
#define NODE_PARAMS PORTH_AUDIO_PARAMS
#define NODE_SETTINGS 7
#define ANALYSER_FRAMES 32768
#define MEDIA_CHUNK 2048
#define PI 3.14159265358979323846

// --- decoding: one pull interface over the three formats, always one or two channels out

enum { STREAM_NONE, STREAM_VORBIS, STREAM_MP3, STREAM_WAV };
typedef struct {
  int kind, channels;
  double rate;
  uint64_t frames; /* 0 when unknown */
  uint8_t *bytes;
  stb_vorbis *vorbis;
  drmp3 mp3;
  drwav wav;
} stream;

static void stream_close(stream *s) {
  if (s->kind == STREAM_VORBIS) stb_vorbis_close(s->vorbis);
  if (s->kind == STREAM_MP3) drmp3_uninit(&s->mp3);
  if (s->kind == STREAM_WAV) drwav_uninit(&s->wav);
  free(s->bytes);
  memset(s, 0, sizeof *s);
}

// the decoders read from the bytes as they go, so the stream keeps its own copy
static int stream_open(stream *s, const uint8_t *bytes, size_t size) {
  memset(s, 0, sizeof *s);
  if (size < 12) return 0;
  s->bytes = malloc(size);
  memcpy(s->bytes, bytes, size);
  if (memcmp(bytes, "OggS", 4) == 0) {
    int error = 0;
    s->vorbis = stb_vorbis_open_memory(s->bytes, (int)size, &error, NULL);
    if (s->vorbis) {
      const stb_vorbis_info info = stb_vorbis_get_info(s->vorbis);
      s->kind = STREAM_VORBIS;
      s->channels = info.channels > 1 ? 2 : 1;
      s->rate = info.sample_rate;
      s->frames = stb_vorbis_stream_length_in_samples(s->vorbis);
    }
  } else if (memcmp(bytes, "RIFF", 4) == 0 || memcmp(bytes, "RF64", 4) == 0) {
    if (drwav_init_memory(&s->wav, s->bytes, size, NULL)) {
      s->kind = STREAM_WAV;
      s->channels = s->wav.channels > 1 ? 2 : 1;
      s->rate = s->wav.sampleRate;
      s->frames = s->wav.totalPCMFrameCount;
    }
  } else if (drmp3_init_memory(&s->mp3, s->bytes, size, NULL)) {
    s->kind = STREAM_MP3;
    s->channels = s->mp3.channels > 1 ? 2 : 1;
    s->rate = s->mp3.sampleRate;
    s->frames = drmp3_get_pcm_frame_count(&s->mp3);
  }
  if (s->kind == STREAM_NONE || s->rate <= 0) {
    if (s->kind != STREAM_NONE) stream_close(s);
      else { free(s->bytes); s->bytes = NULL; }
    return 0;
  }
  return 1;
}

// frames read into out (s->channels interleaved); fewer than asked only at the end
static int stream_read(stream *s, float *out, int frames) {
  if (s->kind == STREAM_VORBIS) {
    int got = 0;
    while (got < frames) {
      const int n = stb_vorbis_get_samples_float_interleaved(s->vorbis, s->channels, out + got * s->channels, (frames - got) * s->channels);
      if (n <= 0) break;
      got += n;
    }
    return got;
  }
  if (s->kind == STREAM_MP3) return (int)drmp3_read_pcm_frames_f32(&s->mp3, (drmp3_uint64)frames, out);
  if (s->kind == STREAM_WAV) {
    const int wide = s->wav.channels;
    if (wide <= 2) return (int)drwav_read_pcm_frames_f32(&s->wav, (drwav_uint64)frames, out);
    // more than stereo: keep the front pair
    float block[256 * 8];
    int got = 0;
    while (got < frames && wide <= 8) {
      const int want = frames - got < 256 ? frames - got : 256, n = (int)drwav_read_pcm_frames_f32(&s->wav, (drwav_uint64)want, block);
      for (int i = 0; i < n; i++) {
        out[(got + i) * 2] = block[i * wide];
        out[(got + i) * 2 + 1] = block[i * wide + 1];
      }
      got += n;
      if (n < want) break;
    }
    return got;
  }
  return 0;
}

static void stream_seek(stream *s, uint64_t frame) {
  if (s->kind == STREAM_VORBIS) stb_vorbis_seek(s->vorbis, (unsigned)frame);
  if (s->kind == STREAM_MP3) drmp3_seek_to_pcm_frame(&s->mp3, frame);
  if (s->kind == STREAM_WAV) drwav_seek_to_pcm_frame(&s->wav, frame);
}

// --- the graph

typedef struct {
  float *pcm; /* interleaved */
  int channels, frames;
  double rate;
} buffer;

enum { OP_SET = 1, OP_LINEAR, OP_EXPONENTIAL, OP_TARGET };
typedef struct { int op; double value, time, constant; } pevent;
typedef struct {
  double base; /* the value before the first event */
  pevent events[PARAM_EVENTS];
  int count;
} param;

typedef struct {
  stream in;
  float chunk[MEDIA_CHUNK * 2];
  int have;       /* frames in chunk */
  double at;      /* read position within chunk */
  double played;  /* frames of the file played since the last seek */
  double origin;  /* the file frame that seek went to */
  float volume;
  int playing, loop, ended, done;
} media;

typedef struct {
  int kind, generation;
  int *inputs, input_count, input_capacity;
  int had_input;
  uint64_t rendered; /* the quantum out holds */
  int mono;        /* out holds the same signal in both channels */
  double quiet_at; /* when it was first seen without inputs, -1 while it has some */
  double tail;     /* seconds it still sounds after that: a delay's line, a filter's ring */
  param params[NODE_PARAMS];
  double settings[NODE_SETTINGS];
  // what a filter or a panner carries from one quantum to the next
  double state[10];
  int primed;
  // a delay's line (stereo), a shaper's curve, an analyser's recent samples (mono)
  float *data;
  int data_frames, data_at;
  // sources and oscillators
  int buffer, loop, type, started, ended, reported;
  double start, stop, position, last, loop_start, loop_end, phase;
  media *media;
  float out[QUANTUM * 2];
} node;

static node nodes[MAX_NODES];
static buffer buffers[MAX_BUFFERS];
static int buffer_count;
static SDL_Mutex *mutex;
static SDL_AudioStream *device;
static FILE *dump;
// AudioListener: position, forward, up
static param listener[9] = { [5] = { .base = -1 }, [7] = { .base = 1 } };
static int analysers;
static uint64_t quantum; /* quanta mixed: the clock */
static int suspended, opened;
static uint64_t wall_start;

#define NOW ((double)quantum * QUANTUM / RATE)
#define LOCK SDL_LockMutex(mutex)
#define UNLOCK SDL_UnlockMutex(mutex)

// ids carry a generation, so one kept by the runtime can't reach the slot's next node
static node *node_of(int id) {
  const int slot = id % MAX_NODES;
  if (id <= 0 || nodes[slot].kind == 0 || nodes[slot].generation != id / MAX_NODES) return NULL;
  return &nodes[slot];
}
static int id_of(const node *n) { return (int)(n - nodes) + n->generation * MAX_NODES; }
static buffer *buffer_of(int id) { return id > 0 && id <= buffer_count ? &buffers[id - 1] : NULL; }

// --- params

static double param_at(const param *p, double t) {
  double v = p->base, t0 = 0, target = 0, constant = 1;
  int easing = 0;
#define HELD(at) (easing ? target + (v - target) * exp(-((at) - t0) / constant) : v)
  for (int i = 0; i < p->count; i++) {
    const pevent *e = &p->events[i];
    if (e->op == OP_LINEAR || e->op == OP_EXPONENTIAL) {
      if (t < e->time) {
        const double from = HELD(t0), span = e->time - t0, f = span > 0 && t > t0 ? (t - t0) / span : 0;
        if (e->op == OP_EXPONENTIAL && from > 0 && e->value > 0) return from * pow(e->value / from, f);
        return from + (e->value - from) * f;
      }
      v = e->value;
      easing = 0;
    } else {
      if (t < e->time) return HELD(t);
      v = e->op == OP_SET ? e->value : HELD(e->time);
      easing = e->op == OP_TARGET;
      target = e->value;
      constant = e->constant > 0 ? e->constant : 1e-6;
    }
    t0 = e->time;
  }
  return HELD(t);
#undef HELD
}

// drops events that are over, folding what they left into the base value
static void param_prune(param *p, double now) {
  int keep = 0;
  while (keep + 1 < p->count && p->events[keep + 1].time <= now) keep++;
  if (keep == 0) return;
  param before = *p;
  before.count = keep;
  p->base = param_at(&before, p->events[keep].time);
  memmove(p->events, p->events + keep, (size_t)(p->count - keep) * sizeof(pevent));
  p->count -= keep;
}

static void param_insert(param *p, pevent e) {
  if (p->count == PARAM_EVENTS) p->count--;
  int at = p->count;
  while (at > 0 && p->events[at - 1].time > e.time) at--;
  memmove(p->events + at + 1, p->events + at, (size_t)(p->count - at) * sizeof(pevent));
  p->events[at] = e;
  p->count++;
}

static void param_apply(param *p, int op, double value, double time, double extra) {
  const double now = NOW;
  param_prune(p, now);
  if (op == 5) {
    while (p->count > 0 && p->events[p->count - 1].time >= time) p->count--;
    return;
  }
  if (op == 0) {
    // a plain assignment replaces what was scheduled up to now
    p->base = value;
    while (p->count > 0 && p->events[0].time <= now) {
      memmove(p->events, p->events + 1, (size_t)(p->count - 1) * sizeof(pevent));
      p->count--;
    }
    return;
  }
  // a ramp with nothing before it starts from the present value
  if ((op == 2 || op == 3) && p->count == 0) param_insert(p, (pevent){ OP_SET, param_at(p, now), now, 0 });
  param_insert(p, (pevent){ op == 1 ? OP_SET : op == 2 ? OP_LINEAR : op == 3 ? OP_EXPONENTIAL : OP_TARGET, value, time, extra });
}

static int param_settled(const param *p, double now) {
  if (p->count == 0) return 1;
  const pevent *last = &p->events[p->count - 1];
  return last->time <= now && (last->op != OP_TARGET || now - last->time > 8 * last->constant);
}

// --- rendering, on the audio thread with the mutex held

static void render(node *n);

// summed aside and stored at the end: in a cycle, an input reads this node's previous quantum meanwhile
static void sum_inputs(node *n) {
  node *only = n->input_count == 1 ? node_of(n->inputs[0]) : NULL;
  if (only) {
    render(only);
    memcpy(n->out, only->out, sizeof n->out);
    n->mono = only->mono;
    return;
  }
  float sum[QUANTUM * 2] = { 0 };
  int mono = 1;
  for (int i = 0; i < n->input_count; i++) {
    node *in = node_of(n->inputs[i]);
    if (!in) continue;
    render(in);
    mono &= in->mono;
    for (int k = 0; k < QUANTUM * 2; k++) sum[k] += in->out[k];
  }
  memcpy(n->out, sum, sizeof sum);
  n->mono = mono;
}

static void render_source(node *n) {
  memset(n->out, 0, sizeof n->out);
  const buffer *b = buffer_of(n->buffer);
  if (!n->started || n->ended) return;
  if (!b || b->frames == 0) { n->ended = 1; return; }
  n->mono = b->channels == 1;
  const double t = NOW, cents = param_at(&n->params[1], t);
  const double step = param_at(&n->params[0], t) * (cents != 0 ? pow(2, cents / 1200) : 1) * b->rate / RATE;
  const double first = n->start * RATE - (double)quantum * QUANTUM, last = n->stop >= 0 ? n->stop * RATE - (double)quantum * QUANTUM : 1e300;
  const int whole = n->loop_end <= n->loop_start;
  const double from = whole ? 0 : n->loop_start * b->rate, to = whole ? b->frames : fmin(n->loop_end * b->rate, b->frames);
  for (int i = 0; i < QUANTUM; i++) {
    if (i < first) continue;
    if (i >= last) { n->ended = 1; return; }
    if (n->loop) {
      if (n->position >= to && to > from) n->position = from + fmod(n->position - from, to - from);
    } else if (n->position >= n->last || n->position >= b->frames) { n->ended = 1; return; }
    const int a = (int)n->position;
    int next = a + 1;
    if (n->loop && next >= (int)to) next = (int)from;
    if (next >= b->frames) next = a;
    const float f = (float)(n->position - a);
    const float *pa = b->pcm + (size_t)a * b->channels, *pb = b->pcm + (size_t)next * b->channels;
    const float l = pa[0] + (pb[0] - pa[0]) * f;
    n->out[i * 2] = l;
    n->out[i * 2 + 1] = b->channels > 1 ? pa[1] + (pb[1] - pa[1]) * f : l;
    n->position += step;
  }
}

static void render_oscillator(node *n) {
  memset(n->out, 0, sizeof n->out);
  n->mono = 1;
  if (!n->started || n->ended) return;
  const double t = NOW, step = param_at(&n->params[0], t) * pow(2, param_at(&n->params[1], t) / 1200) / RATE;
  const double first = n->start * RATE - (double)quantum * QUANTUM, last = n->stop >= 0 ? n->stop * RATE - (double)quantum * QUANTUM : 1e300;
  for (int i = 0; i < QUANTUM; i++) {
    if (i < first) continue;
    if (i >= last) { n->ended = 1; return; }
    const double p = n->phase;
    const float v = n->type == 1 ? (p < 0.5 ? 1 : -1) : n->type == 2 ? (float)(2 * p - 1) :
      n->type == 3 ? (float)(p < 0.5 ? 4 * p - 1 : 3 - 4 * p) : (float)sin(2 * PI * p);
    n->out[i * 2] = n->out[i * 2 + 1] = v;
    n->phase = p + step - floor(p + step);
  }
}

// refills the chunk, keeping its last frame as the first so interpolation spans the seam
static int media_fill(media *m) {
  const int keep = m->have > 0;
  if (keep) {
    m->chunk[0] = m->chunk[(m->have - 1) * 2];
    m->chunk[1] = m->chunk[(m->have - 1) * 2 + 1];
    m->at -= m->have - 1;
  }
  float raw[MEDIA_CHUNK * 2];
  int got = 0, rewinds = 0;
  const int want = MEDIA_CHUNK - keep;
  while (got < want) {
    const int n = stream_read(&m->in, raw + got * m->in.channels, want - got);
    got += n;
    if (got == want) break;
    if (!m->loop || rewinds++ > 0 && n == 0) { m->done = 1; break; }
    stream_seek(&m->in, 0);
  }
  for (int i = 0; i < got; i++) {
    m->chunk[(keep + i) * 2] = raw[i * m->in.channels];
    m->chunk[(keep + i) * 2 + 1] = raw[i * m->in.channels + (m->in.channels > 1)];
  }
  m->have = keep + got;
  return got;
}

static void render_media(node *n) {
  memset(n->out, 0, sizeof n->out);
  media *m = n->media;
  if (!m || !m->playing || m->in.kind == STREAM_NONE) return;
  n->mono = m->in.channels == 1;
  const double step = m->in.rate / RATE;
  for (int i = 0; i < QUANTUM; i++) {
    while (m->at + 1 >= m->have) {
      if (m->done || media_fill(m) == 0) {
        m->playing = 0;
        m->ended = 1;
        return;
      }
    }
    const int a = (int)m->at;
    const float f = (float)(m->at - a), *p = m->chunk + a * 2;
    n->out[i * 2] = (p[0] + (p[2] - p[0]) * f) * m->volume;
    n->out[i * 2 + 1] = (p[1] + (p[3] - p[1]) * f) * m->volume;
    m->at += step;
    m->played += step;
  }
}

static void render_constant(node *n) {
  memset(n->out, 0, sizeof n->out);
  n->mono = 1;
  if (!n->started || n->ended) return;
  const double t = NOW, from = param_at(&n->params[0], t), step = (param_at(&n->params[0], t + QUANTUM / RATE) - from) / QUANTUM;
  const double first = n->start * RATE - (double)quantum * QUANTUM, last = n->stop >= 0 ? n->stop * RATE - (double)quantum * QUANTUM : 1e300;
  for (int i = 0; i < QUANTUM; i++) {
    if (i < first) continue;
    if (i >= last) { n->ended = 1; return; }
    n->out[i * 2] = n->out[i * 2 + 1] = (float)(from + step * i);
  }
}

// BiquadFilterNode's filters, as Web Audio defines them
void porth_audio_biquad(int type, double frequency, double detune, double q, double gain, double *out) {
  // short of 0 and of half the rate, where the filters degenerate
  const double f = fmin(fmax(frequency * pow(2, detune / 1200), 1), RATE * 0.4995);
  const double w = 2 * PI * f / RATE, cs = cos(w), sn = sin(w), A = pow(10, gain / 40);
  // Q is in decibels for the two passes, a plain ratio for the rest
  const double alpha = type <= 1 ? sn / (2 * pow(10, q / 20)) : sn / (2 * fmax(q, 1e-4)), shelf = sn * sqrt(2) * sqrt(A);
  double b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  switch (type) {
    case 0: b0 = b2 = (1 - cs) / 2; b1 = 1 - cs; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    case 1: b0 = b2 = (1 + cs) / 2; b1 = -(1 + cs); a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    case 2: b0 = alpha; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    case 3:
      b0 = A * ((A + 1) - (A - 1) * cs + shelf); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - shelf);
      a0 = (A + 1) + (A - 1) * cs + shelf; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - shelf;
      break;
    case 4:
      b0 = A * ((A + 1) + (A - 1) * cs + shelf); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - shelf);
      a0 = (A + 1) - (A - 1) * cs + shelf; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - shelf;
      break;
    case 5: b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A; break;
    case 6: b0 = b2 = 1; b1 = -2 * cs; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    case 7: b0 = 1 - alpha; b1 = -2 * cs; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
  }
  out[0] = b0 / a0; out[1] = b1 / a0; out[2] = b2 / a0; out[3] = a1 / a0; out[4] = a2 / a0;
}

// state: the coefficients the last quantum ended on, then two delays a channel
static void render_biquad(node *n) {
  const double t = NOW + QUANTUM / RATE;
  double to[5], *from = n->state, *z = n->state + 5;
  porth_audio_biquad((int)n->settings[0], param_at(&n->params[0], t), param_at(&n->params[1], t), param_at(&n->params[2], t), param_at(&n->params[3], t), to);
  if (!n->primed) memcpy(from, to, sizeof to);
  n->primed = 1;
  // the coefficients glide across the quantum, so a swept filter doesn't step
  for (int i = 0; i < QUANTUM; i++) {
    const double f = (double)(i + 1) / QUANTUM;
    double c[5];
    for (int k = 0; k < 5; k++) c[k] = from[k] + (to[k] - from[k]) * f;
    for (int channel = 0; channel < 2; channel++) {
      const double x = n->out[i * 2 + channel], y = c[0] * x + z[channel * 2];
      z[channel * 2] = c[1] * x - c[3] * y + z[channel * 2 + 1];
      z[channel * 2 + 1] = c[2] * x - c[4] * y;
      n->out[i * 2 + channel] = (float)y;
    }
  }
  memcpy(from, to, sizeof to);
  // a decaying tail would otherwise reach denormals, which are slow
  for (int k = 0; k < 4; k++) if (fabs(z[k]) < 1e-30) z[k] = 0;
}

typedef struct { double x, y, z; } vec;
static vec vec_sub(vec a, vec b) { return (vec){ a.x - b.x, a.y - b.y, a.z - b.z }; }
static vec vec_cross(vec a, vec b) { return (vec){ a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x }; }
static double vec_dot(vec a, vec b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
// a zero vector stays zero
static vec vec_unit(vec a) {
  const double length = sqrt(vec_dot(a, a));
  return length > 0 ? (vec){ a.x / length, a.y / length, a.z / length } : a;
}
static vec vec_at(const param *p, double t) { return (vec){ param_at(&p[0], t), param_at(&p[1], t), param_at(&p[2], t) }; }
static double angle_between(vec a, vec b) { return acos(fmin(fmax(vec_dot(a, b), -1), 1)) * 180 / PI; }

// where the listener is and faces, worked out once a quantum for every panner
static struct { uint64_t at; vec ear, forward, right; } heard;
static void hear(double t) {
  if (heard.at == quantum + 1) return;
  heard.at = quantum + 1;
  heard.ear = vec_at(listener, t);
  heard.forward = vec_unit(vec_at(listener + 3, t));
  heard.right = vec_unit(vec_cross(heard.forward, vec_at(listener + 6, t)));
}

// PannerNode by equal power: where the source is around the listener sets the balance, how far and which way it
// faces sets the level. state: the four gains (left to left, right to left, left to right, right to right) the last
// quantum ended on.
static void render_panner(node *n) {
  const double t = NOW + QUANTUM / RATE, *s = n->settings;
  const vec position = vec_at(n->params, t), facing = vec_at(n->params + 3, t);
  hear(t);
  const vec ear = heard.ear, forward = heard.forward, right = heard.right;
  const vec offset = vec_sub(position, ear), toward = vec_unit(offset);
  const double distance = sqrt(vec_dot(offset, offset));

  // degrees to the listener's right, with the source brought down onto the plane of its ears
  double azimuth = 0;
  if (distance > 0 && vec_dot(right, right) > 0) {
    const vec up = vec_cross(right, forward);
    const double rise = vec_dot(toward, up);
    const vec flat = vec_unit((vec){ toward.x - up.x * rise, toward.y - up.y * rise, toward.z - up.z * rise });
    // behind sounds as its mirror in front does, so the angle from the right ear says it all
    azimuth = 90 - angle_between(flat, right);
  }

  const double ref = s[1], far = s[2], rolloff = s[3];
  double gain = 1;
  if ((int)s[0] == 0) {
    const double span = far - ref, r = fmin(fmax(rolloff, 0), 1);
    gain = span > 0 ? 1 - r * (fmin(fmax(distance, ref), far) - ref) / span : 1 - r;
  } else if (ref <= 0) gain = 0;
  else if ((int)s[0] == 1) gain = ref / (ref + rolloff * (fmax(distance, ref) - ref));
  else gain = pow(fmax(distance, ref) / ref, -rolloff);
  // a cone: full level inside the inner angle, coneOuterGain outside the outer one
  if (distance > 0 && vec_dot(facing, facing) > 0 && (s[4] < 360 || s[5] < 360)) {
    const double angle = angle_between(vec_unit(vec_sub(ear, position)), vec_unit(facing)), inner = fabs(s[4]) / 2, outer = fabs(s[5]) / 2;
    gain *= angle <= inner ? 1 : angle >= outer ? s[6] : 1 + (s[6] - 1) * (angle - inner) / (outer - inner);
  }

  // one signal is placed between the speakers; a stereo one has the far side folded into the near one
  double to[4], *from = n->state;
  if (n->mono) {
    const double x = (azimuth + 90) / 180 * PI / 2;
    to[0] = cos(x); to[1] = 0; to[2] = sin(x); to[3] = 0;
  } else if (azimuth <= 0) {
    const double x = (azimuth + 90) / 90 * PI / 2;
    to[0] = 1; to[1] = cos(x); to[2] = 0; to[3] = sin(x);
  } else {
    const double x = azimuth / 90 * PI / 2;
    to[0] = cos(x); to[1] = 0; to[2] = sin(x); to[3] = 1;
  }
  for (int k = 0; k < 4; k++) to[k] *= gain;
  if (!n->primed) memcpy(from, to, sizeof to);
  n->primed = 1;
  for (int i = 0; i < QUANTUM; i++) {
    const double f = (double)(i + 1) / QUANTUM, l = n->out[i * 2], r = n->out[i * 2 + 1];
    n->out[i * 2] = (float)(l * (from[0] + (to[0] - from[0]) * f) + r * (from[1] + (to[1] - from[1]) * f));
    n->out[i * 2 + 1] = (float)(l * (from[2] + (to[2] - from[2]) * f) + r * (from[3] + (to[3] - from[3]) * f));
  }
  memcpy(from, to, sizeof to);
  n->mono = 0;
}

// writes the quantum into the line, and reads what went in delayTime ago
static void render_delay(node *n) {
  if (!n->data) return;
  const double t = NOW, longest = n->data_frames - QUANTUM - 1;
  const double from = fmin(fmax(param_at(&n->params[0], t) * RATE, 0), longest);
  const double step = (fmin(fmax(param_at(&n->params[0], t + QUANTUM / RATE) * RATE, 0), longest) - from) / QUANTUM;
  for (int i = 0; i < QUANTUM; i++) {
    const int at = n->data_at;
    n->data[at * 2] = n->out[i * 2];
    n->data[at * 2 + 1] = n->out[i * 2 + 1];
    double read = at - (from + step * i);
    if (read < 0) read += n->data_frames;
    const int a = (int)read, b = a + 1 == n->data_frames ? 0 : a + 1;
    const float f = (float)(read - a);
    n->out[i * 2] = n->data[a * 2] + (n->data[b * 2] - n->data[a * 2]) * f;
    n->out[i * 2 + 1] = n->data[a * 2 + 1] + (n->data[b * 2 + 1] - n->data[a * 2 + 1]) * f;
    n->data_at = at + 1 == n->data_frames ? 0 : at + 1;
  }
}

// the curve spans inputs from -1 to 1
static void render_shaper(node *n) {
  const int last = n->data_frames - 1;
  if (!n->data || last < 1) return;
  for (int k = 0; k < QUANTUM * 2; k++) {
    const float v = fminf(fmaxf((n->out[k] + 1) / 2 * (float)last, 0), (float)last);
    const int a = (int)v;
    n->out[k] = a >= last ? n->data[last] : n->data[a] + (n->data[a + 1] - n->data[a]) * (v - (float)a);
  }
}

static void render_analyser(node *n) {
  for (int i = 0; i < QUANTUM; i++) {
    n->data[n->data_at] = (n->out[i * 2] + n->out[i * 2 + 1]) / 2;
    n->data_at = (n->data_at + 1) % ANALYSER_FRAMES;
  }
}

static void render(node *n) {
  if (n->rendered == quantum + 1) return;
  // marked first: a cycle reads the previous quantum instead of recursing
  n->rendered = quantum + 1;
  const double t = NOW;
  switch (n->kind) {
    case PORTH_NODE_SOURCE: render_source(n); break;
    case PORTH_NODE_OSCILLATOR: render_oscillator(n); break;
    case PORTH_NODE_MEDIA: render_media(n); break;
    case PORTH_NODE_CONSTANT: render_constant(n); break;
    case PORTH_NODE_BIQUAD: sum_inputs(n); render_biquad(n); break;
    case PORTH_NODE_PANNER3D: sum_inputs(n); render_panner(n); break;
    case PORTH_NODE_DELAY: sum_inputs(n); render_delay(n); break;
    case PORTH_NODE_SHAPER: sum_inputs(n); render_shaper(n); break;
    case PORTH_NODE_ANALYSER: sum_inputs(n); render_analyser(n); break;
    case PORTH_NODE_GAIN: {
      sum_inputs(n);
      const float from = (float)param_at(&n->params[0], t), step = ((float)param_at(&n->params[0], t + QUANTUM / RATE) - from) / QUANTUM;
      for (int i = 0; i < QUANTUM; i++) {
        const float g = from + step * i;
        n->out[i * 2] *= g;
        n->out[i * 2 + 1] *= g;
      }
      break;
    }
    case PORTH_NODE_PANNER: {
      sum_inputs(n);
      const int mono = n->mono;
      n->mono = 0;
      double pan = param_at(&n->params[0], t);
      pan = pan < -1 ? -1 : pan > 1 ? 1 : pan;
      // equal power. One signal is placed between the speakers, 3 dB down in each at the centre; a stereo one keeps
      // its near side and has the far one folded into it
      const double x = (mono ? (pan + 1) / 2 : pan <= 0 ? pan + 1 : pan) * PI / 2;
      const float c = (float)cos(x), s = (float)sin(x);
      for (int i = 0; i < QUANTUM; i++) {
        const float l = n->out[i * 2], r = n->out[i * 2 + 1];
        n->out[i * 2] = mono ? l * c : pan <= 0 ? l + r * c : l * c;
        n->out[i * 2 + 1] = mono ? l * s : pan <= 0 ? r * s : r + l * s;
      }
      break;
    }
  }
}

static void mix(float *out) {
  node *destination = &nodes[PORTH_AUDIO_DESTINATION];
  render(destination);
  // an analyser hears what reaches it, wired to the destination or not
  for (int slot = 2, left = analysers; left > 0 && slot < MAX_NODES; slot++) {
    if (nodes[slot].kind != PORTH_NODE_ANALYSER) continue;
    render(&nodes[slot]);
    left--;
  }
  for (int i = 0; i < QUANTUM * 2; i++) {
    const float v = destination->out[i];
    out[i] = v < -1 ? -1 : v > 1 ? 1 : v;
  }
  if (dump) fwrite(out, sizeof(float), QUANTUM * 2, dump);
  quantum++;
}

static void SDLCALL feed(void *userdata, SDL_AudioStream *to, int additional, int total) {
  float out[QUANTUM * 2];
  LOCK;
  while (additional > 0 && !suspended) {
    mix(out);
    SDL_PutAudioStreamData(to, out, sizeof out);
    additional -= (int)sizeof out;
  }
  UNLOCK;
}

// --- the runtime's calls

// the device plays unless the program suspended it or the system put the app away
static int backgrounded;
static void sync_device(void) {
  if (!device) return;
  if (suspended || backgrounded) SDL_PauseAudioStreamDevice(device);
    else SDL_ResumeAudioStreamDevice(device);
}

int porth_audio_open(void) {
  if (opened) return device != NULL;
  opened = 1;
  mutex = SDL_CreateMutex();
  // the destination: a gain of 1 in slot 1
  nodes[PORTH_AUDIO_DESTINATION].kind = PORTH_NODE_GAIN;
  nodes[PORTH_AUDIO_DESTINATION].params[0].base = 1;
  const char *path = getenv("PORTH_AUDIO_DUMP"), *mode = getenv("PORTH_AUDIO");
  if (path) dump = fopen(path, "wb");
  wall_start = SDL_GetTicks();
  if (mode && strcmp(mode, "off") == 0) return 0;
  if (!SDL_InitSubSystem(SDL_INIT_AUDIO)) {
    fprintf(stderr, "porth: no audio: %s\n", SDL_GetError());
    return 0;
  }
  // about 10 ms: what an interactive AudioContext asks for
  SDL_SetHint(SDL_HINT_AUDIO_DEVICE_SAMPLE_FRAMES, "512");
  const SDL_AudioSpec spec = { SDL_AUDIO_F32, 2, (int)RATE };
  device = SDL_OpenAudioDeviceStream(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec, feed, NULL);
  if (!device) {
    fprintf(stderr, "porth: no audio device: %s\n", SDL_GetError());
    return 0;
  }
  sync_device();
  return 1;
}

double porth_audio_rate(void) { return RATE; }

double porth_audio_time(void) {
  if (!opened) return 0;
  LOCK;
  const double t = NOW;
  UNLOCK;
  return t;
}

void porth_audio_suspend(int on) {
  if (!opened) return;
  LOCK;
  suspended = on;
  // without a device the clock follows the wall: don't count the time spent suspended
  if (!on) wall_start = SDL_GetTicks() - (uint64_t)(NOW * 1000);
  UNLOCK;
  sync_device();
}

void porth_audio_background(int on) {
  backgrounded = on;
  sync_device();
}

int porth_audio_buffer_create(int channels, int frames, double rate) {
  if (buffer_count == MAX_BUFFERS || frames < 0 || rate <= 0) return 0;
  buffer b = { calloc((size_t)(frames > 0 ? frames : 1) * (channels > 1 ? 2 : 1), sizeof(float)), channels > 1 ? 2 : 1, frames, rate };
  if (!b.pcm) return 0;
  LOCK;
  buffers[buffer_count++] = b;
  const int id = buffer_count;
  UNLOCK;
  return id;
}

int porth_audio_buffer_decode(const uint8_t *bytes, size_t size) {
  stream s;
  if (buffer_count == MAX_BUFFERS || !stream_open(&s, bytes, size)) return 0;
  size_t capacity = s.frames ? (size_t)s.frames + 1 : (size_t)s.rate * 4, frames = 0;
  float *pcm = malloc(capacity * s.channels * sizeof(float));
  for (;;) {
    if (frames == capacity) pcm = realloc(pcm, (capacity *= 2) * s.channels * sizeof(float));
    const int n = stream_read(&s, pcm + frames * s.channels, (int)(capacity - frames < 65536 ? capacity - frames : 65536));
    if (n <= 0) break;
    frames += (size_t)n;
  }
  const buffer b = { pcm, s.channels, (int)frames, s.rate };
  stream_close(&s);
  LOCK;
  buffers[buffer_count++] = b;
  const int id = buffer_count;
  UNLOCK;
  return id;
}

int porth_audio_buffer_channels(int id) { const buffer *b = buffer_of(id); return b ? b->channels : 0; }
int porth_audio_buffer_frames(int id) { const buffer *b = buffer_of(id); return b ? b->frames : 0; }
double porth_audio_buffer_rate(int id) { const buffer *b = buffer_of(id); return b ? b->rate : 0; }

void porth_audio_buffer_read(int id, int channel, float *out, int frames) {
  const buffer *b = buffer_of(id);
  if (!b || channel < 0 || channel >= b->channels) return;
  for (int i = 0; i < frames && i < b->frames; i++) out[i] = b->pcm[(size_t)i * b->channels + channel];
}

void porth_audio_buffer_write(int id, int channel, const float *in, int frames) {
  buffer *b = buffer_of(id);
  if (!b || channel < 0 || channel >= b->channels) return;
  LOCK;
  for (int i = 0; i < frames && i < b->frames; i++) b->pcm[(size_t)i * b->channels + channel] = in[i];
  UNLOCK;
}

int porth_audio_node(int kind) {
  porth_audio_open();
  LOCK;
  int id = 0;
  for (int slot = PORTH_AUDIO_DESTINATION + 1; slot < MAX_NODES; slot++) {
    node *n = &nodes[slot];
    if (n->kind != 0) continue;
    const int generation = n->generation + 1;
    memset(n, 0, sizeof *n);
    n->kind = kind;
    n->generation = generation;
    n->stop = -1;
    n->quiet_at = -1;
    if (kind == PORTH_NODE_GAIN || kind == PORTH_NODE_SOURCE || kind == PORTH_NODE_CONSTANT) n->params[0].base = 1;
    if (kind == PORTH_NODE_BIQUAD) {
      n->params[0].base = 350;
      n->params[2].base = 1;
      n->tail = 0.25;
    }
    if (kind == PORTH_NODE_PANNER3D) {
      n->params[3].base = 1;
      memcpy(n->settings, (double[NODE_SETTINGS]){ 1, 1, 10000, 1, 360, 360, 0 }, sizeof n->settings);
    }
    if (kind == PORTH_NODE_ANALYSER) {
      n->data = calloc(ANALYSER_FRAMES, sizeof(float));
      analysers++;
    }
    if (kind == PORTH_NODE_OSCILLATOR) n->params[0].base = 440;
    if (kind == PORTH_NODE_MEDIA) {
      n->media = calloc(1, sizeof(media));
      n->media->volume = 1;
    }
    id = id_of(n);
    break;
  }
  UNLOCK;
  return id;
}

static void unlink_input(node *to, int from) {
  for (int i = 0; i < to->input_count; i++) {
    if (to->inputs[i] != from) continue;
    to->inputs[i--] = to->inputs[--to->input_count];
  }
}

// the slot is free for the next node; everything it fed loses it as an input
static void release(node *n) {
  const int id = id_of(n);
  for (int slot = 1; slot < MAX_NODES; slot++) if (nodes[slot].kind != 0) unlink_input(&nodes[slot], id);
  free(n->inputs);
  free(n->data);
  n->data = NULL;
  if (n->kind == PORTH_NODE_ANALYSER) analysers--;
  if (n->media) {
    stream_close(&n->media->in);
    free(n->media);
  }
  n->inputs = NULL;
  n->media = NULL;
  n->input_count = n->input_capacity = 0;
  n->kind = 0;
}

void porth_audio_connect(int from, int to) {
  LOCK;
  node *n = node_of(to);
  if (n && node_of(from)) {
    unlink_input(n, from);
    if (n->input_count == n->input_capacity) n->inputs = realloc(n->inputs, (size_t)(n->input_capacity = n->input_capacity * 2 + 4) * sizeof(int));
    n->inputs[n->input_count++] = from;
    n->had_input = 1;
    n->quiet_at = -1;
  }
  UNLOCK;
}

void porth_audio_disconnect(int from, int to) {
  LOCK;
  if (to != 0) {
    node *n = node_of(to);
    if (n) unlink_input(n, from);
  } else for (int slot = 1; slot < MAX_NODES; slot++) if (nodes[slot].kind != 0) unlink_input(&nodes[slot], from);
  UNLOCK;
}

static param *param_of(int id, int index) {
  if (id == PORTH_AUDIO_LISTENER) return index >= 0 && index < 9 ? &listener[index] : NULL;
  node *n = node_of(id);
  return n && index >= 0 && index < NODE_PARAMS ? &n->params[index] : NULL;
}

void porth_audio_param(int id, int index, int op, double value, double time, double extra) {
  LOCK;
  param *p = param_of(id, index);
  if (p) param_apply(p, op, value, time, extra);
  UNLOCK;
}

double porth_audio_param_value(int id, int index) {
  LOCK;
  const param *p = param_of(id, index);
  const double v = p ? param_at(p, NOW) : 0;
  UNLOCK;
  return v;
}

void porth_audio_setting(int id, int index, double value) {
  // a delay's line holds its longest delay and the quantum being written: made and freed outside the lock
  const int frames = (int)(fmin(fmax(value, 0), 180) * RATE) + QUANTUM + 1;
  float *line = NULL;
  LOCK;
  node *n = node_of(id);
  const int sizes = n && n->kind == PORTH_NODE_DELAY && index == 0;
  UNLOCK;
  if (sizes) line = calloc((size_t)frames * 2, sizeof(float));
  LOCK;
  n = node_of(id);
  if (n && index >= 0 && index < NODE_SETTINGS) {
    n->settings[index] = value;
    if (sizes && n->kind == PORTH_NODE_DELAY) {
      float *old = n->data;
      n->data = line;
      n->data_frames = frames;
      n->data_at = 0;
      n->tail = (double)frames / RATE;
      line = old;
    }
  }
  UNLOCK;
  free(line);
}

void porth_audio_curve(int id, const float *curve, int count) {
  LOCK;
  node *n = node_of(id);
  if (n && n->kind == PORTH_NODE_SHAPER) {
    free(n->data);
    n->data = NULL;
    n->data_frames = count > 0 ? count : 0;
    if (count > 0) {
      n->data = malloc((size_t)count * sizeof(float));
      memcpy(n->data, curve, (size_t)count * sizeof(float));
    }
  }
  UNLOCK;
}

// the newest `count` samples, oldest first
static void analyser_copy(const node *n, float *out, int count) {
  for (int i = 0; i < count; i++) out[i] = n->data[(n->data_at - count + i + 2 * ANALYSER_FRAMES) % ANALYSER_FRAMES];
}

void porth_audio_analyser_samples(int id, float *out, int count) {
  memset(out, 0, (size_t)count * sizeof(float));
  LOCK;
  const node *n = node_of(id);
  if (n && n->kind == PORTH_NODE_ANALYSER && count <= ANALYSER_FRAMES) analyser_copy(n, out, count);
  UNLOCK;
}

void porth_audio_analyser_spectrum(int id, int size, float *out) {
  // the main thread's alone: too large for its stack
  static float re[ANALYSER_FRAMES], im[ANALYSER_FRAMES];
  memset(out, 0, (size_t)(size / 2) * sizeof(float));
  if (size < 2 || size > ANALYSER_FRAMES || (size & (size - 1)) != 0) return;
  LOCK;
  const node *n = node_of(id);
  const int found = n && n->kind == PORTH_NODE_ANALYSER;
  if (found) analyser_copy(n, re, size);
  UNLOCK;
  if (!found) return;
  // a Blackman window, as AnalyserNode applies
  for (int i = 0; i < size; i++) {
    re[i] *= (float)(0.42 - 0.5 * cos(2 * PI * i / size) + 0.08 * cos(4 * PI * i / size));
    im[i] = 0;
  }
  for (int i = 1, j = 0; i < size; i++) {
    int bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const float held = re[i]; re[i] = re[j]; re[j] = held; }
  }
  for (int span = 2; span <= size; span <<= 1) {
    const double angle = -2 * PI / span;
    for (int k = 0; k < span / 2; k++) {
      const float wr = (float)cos(angle * k), wi = (float)sin(angle * k);
      for (int i = k; i < size; i += span) {
        const int j = i + span / 2;
        const float xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi;
        re[i] += xr; im[i] += xi;
      }
    }
  }
  for (int i = 0; i < size / 2; i++) out[i] = sqrtf(re[i] * re[i] + im[i] * im[i]) / (float)size;
}

void porth_audio_source_buffer(int id, int b) {
  LOCK;
  node *n = node_of(id);
  if (n) n->buffer = b;
  UNLOCK;
}

void porth_audio_source_loop(int id, int loop, double start, double end) {
  LOCK;
  node *n = node_of(id);
  if (n) {
    n->loop = loop;
    n->loop_start = start;
    n->loop_end = end;
  }
  UNLOCK;
}

void porth_audio_source_start(int id, double when, double offset, double duration) {
  LOCK;
  node *n = node_of(id);
  if (n && !n->started) {
    const buffer *b = buffer_of(n->buffer);
    const double rate = b ? b->rate : RATE;
    n->started = 1;
    n->start = when > NOW ? when : NOW;
    n->position = offset * rate;
    n->last = duration >= 0 ? (offset + duration) * rate : 1e300;
  }
  UNLOCK;
}

void porth_audio_source_stop(int id, double when) {
  LOCK;
  node *n = node_of(id);
  if (n) n->stop = when > NOW ? when : NOW;
  UNLOCK;
}

void porth_audio_oscillator_type(int id, int type) {
  LOCK;
  node *n = node_of(id);
  if (n) n->type = type;
  UNLOCK;
}

double porth_audio_media_open(int id, const uint8_t *bytes, size_t size) {
  stream s;
  const int ok = stream_open(&s, bytes, size);
  double duration = -1;
  LOCK;
  node *n = node_of(id);
  if (n && n->media) {
    media *m = n->media;
    stream_close(&m->in);
    m->have = m->playing = m->ended = m->done = 0;
    m->at = m->played = m->origin = 0;
    if (ok) {
      m->in = s;
      duration = s.frames ? (double)s.frames / s.rate : 0;
    }
  } else if (ok) stream_close(&s);
  UNLOCK;
  return duration;
}

void porth_audio_media_play(int id, int on) {
  LOCK;
  node *n = node_of(id);
  if (n && n->media) {
    media *m = n->media;
    // play after the end starts over, as an element does
    if (on && m->done) {
      stream_seek(&m->in, 0);
      m->have = m->done = 0;
      m->at = m->played = m->origin = 0;
    }
    m->playing = on && m->in.kind != STREAM_NONE;
    if (on) m->ended = 0;
  }
  UNLOCK;
}

void porth_audio_media_seek(int id, double seconds) {
  LOCK;
  node *n = node_of(id);
  if (n && n->media && n->media->in.kind != STREAM_NONE) {
    media *m = n->media;
    double frame = seconds * m->in.rate;
    if (frame < 0) frame = 0;
    if (m->in.frames && frame > (double)m->in.frames) frame = (double)m->in.frames;
    stream_seek(&m->in, (uint64_t)frame);
    m->have = m->done = 0;
    m->at = m->played = 0;
    m->origin = frame;
  }
  UNLOCK;
}

double porth_audio_media_time(int id) {
  LOCK;
  const node *n = node_of(id);
  double t = 0;
  if (n && n->media && n->media->in.kind != STREAM_NONE) {
    const media *m = n->media;
    double frame = m->origin + m->played;
    if (m->in.frames && frame > (double)m->in.frames) frame = m->loop ? fmod(frame, (double)m->in.frames) : (double)m->in.frames;
    t = frame / m->in.rate;
  }
  UNLOCK;
  return t;
}

void porth_audio_media_loop(int id, int on) {
  LOCK;
  node *n = node_of(id);
  if (n && n->media) n->media->loop = on;
  UNLOCK;
}

void porth_audio_media_volume(int id, double volume) {
  LOCK;
  node *n = node_of(id);
  if (n && n->media) n->media->volume = (float)volume;
  UNLOCK;
}

int porth_audio_media_ended(int id) {
  LOCK;
  node *n = node_of(id);
  const int ended = n && n->media && n->media->ended;
  if (ended) n->media->ended = 0;
  UNLOCK;
  return ended;
}

// a kind that makes sound, where the others only pass on what reaches them
static int is_source(int kind) {
  return kind == PORTH_NODE_SOURCE || kind == PORTH_NODE_OSCILLATOR || kind == PORTH_NODE_CONSTANT || kind == PORTH_NODE_MEDIA;
}

int porth_audio_collect(double *out, int capacity) {
  if (!opened) return 0;
  LOCK;
  // no device: mix to nowhere at the wall clock's pace so sounds still start, end and are dumped
  if (!device && !suspended) {
    const uint64_t due = (uint64_t)((double)(SDL_GetTicks() - wall_start) / 1000 * RATE / QUANTUM);
    float discard[QUANTUM * 2];
    for (int i = 0; quantum < due && i < 4096; i++) mix(discard);
  }
  const double now = NOW;
  int count = 0;
  for (int slot = 2; slot < MAX_NODES && count + PORTH_AUDIO_FREED <= capacity; slot++) {
    node *n = &nodes[slot];
    // a media node is its element's to free
    if (!is_source(n->kind) || n->kind == PORTH_NODE_MEDIA || !n->ended) continue;
    out[count] = id_of(n);
    out[count + 1] = 1;
    count += PORTH_AUDIO_FREED;
    release(n);
  }
  // what those fed may now be idle, and what that fed in turn
  for (int changed = 1; changed;) {
    changed = 0;
    for (int slot = 2; slot < MAX_NODES && count + PORTH_AUDIO_FREED <= capacity; slot++) {
      node *n = &nodes[slot];
      if (n->kind == 0 || is_source(n->kind) || !n->had_input || n->input_count > 0) continue;
      if (n->quiet_at < 0) n->quiet_at = now;
      if (now - n->quiet_at < n->tail) continue;
      int settled = 1;
      for (int i = 0; i < NODE_PARAMS; i++) settled &= param_settled(&n->params[i], now);
      if (!settled) continue;
      out[count] = id_of(n);
      out[count + 1] = 2;
      for (int i = 0; i < NODE_PARAMS; i++) out[count + 2 + i] = param_at(&n->params[i], now);
      count += PORTH_AUDIO_FREED;
      release(n);
      changed = 1;
    }
  }
  UNLOCK;
  return count / PORTH_AUDIO_FREED;
}

#undef STB_VORBIS_HEADER_ONLY
#include "vendor/stb_vorbis.c"
