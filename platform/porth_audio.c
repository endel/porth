// A small Web Audio graph mixed on SDL's audio thread: gains, stereo panners, buffer sources, oscillators and
// streamed media, with AudioParam automation. The runtime (runtime/audio.js) mirrors the nodes and drives them by id.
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
  param params[2];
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

static void sum_inputs(node *n) {
  memset(n->out, 0, sizeof n->out);
  for (int i = 0; i < n->input_count; i++) {
    node *in = node_of(n->inputs[i]);
    if (!in) continue;
    render(in);
    for (int k = 0; k < QUANTUM * 2; k++) n->out[k] += in->out[k];
  }
}

static void render_source(node *n) {
  memset(n->out, 0, sizeof n->out);
  const buffer *b = buffer_of(n->buffer);
  if (!n->started || n->ended) return;
  if (!b || b->frames == 0) { n->ended = 1; return; }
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

static void render(node *n) {
  if (n->rendered == quantum + 1) return;
  // marked first: a cycle reads the previous quantum instead of recursing
  n->rendered = quantum + 1;
  const double t = NOW;
  switch (n->kind) {
    case PORTH_NODE_SOURCE: render_source(n); break;
    case PORTH_NODE_OSCILLATOR: render_oscillator(n); break;
    case PORTH_NODE_MEDIA: render_media(n); break;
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
      double pan = param_at(&n->params[0], t);
      pan = pan < -1 ? -1 : pan > 1 ? 1 : pan;
      // equal power, as StereoPannerNode pans a stereo input
      const double x = (pan <= 0 ? pan + 1 : pan) * PI / 2;
      const float c = (float)cos(x), s = (float)sin(x);
      for (int i = 0; i < QUANTUM; i++) {
        const float l = n->out[i * 2], r = n->out[i * 2 + 1];
        n->out[i * 2] = pan <= 0 ? l + r * c : l * c;
        n->out[i * 2 + 1] = pan <= 0 ? r * s : r + l * s;
      }
      break;
    }
  }
}

static void mix(float *out) {
  node *destination = &nodes[PORTH_AUDIO_DESTINATION];
  render(destination);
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
    if (kind == PORTH_NODE_GAIN || kind == PORTH_NODE_SOURCE) n->params[0].base = 1;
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

void porth_audio_param(int id, int index, int op, double value, double time, double extra) {
  LOCK;
  node *n = node_of(id);
  if (n && index >= 0 && index < 2) param_apply(&n->params[index], op, value, time, extra);
  UNLOCK;
}

double porth_audio_param_value(int id, int index) {
  LOCK;
  const node *n = node_of(id);
  const double v = n && index >= 0 && index < 2 ? param_at(&n->params[index], NOW) : 0;
  UNLOCK;
  return v;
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
  for (int slot = 2; slot < MAX_NODES && count + 3 <= capacity; slot++) {
    node *n = &nodes[slot];
    if ((n->kind != PORTH_NODE_SOURCE && n->kind != PORTH_NODE_OSCILLATOR) || !n->ended) continue;
    out[count++] = id_of(n);
    out[count++] = 1;
    out[count++] = 0;
    release(n);
  }
  // what those fed may now be idle, and what that fed in turn
  for (int changed = 1; changed;) {
    changed = 0;
    for (int slot = 2; slot < MAX_NODES && count + 3 <= capacity; slot++) {
      node *n = &nodes[slot];
      if ((n->kind != PORTH_NODE_GAIN && n->kind != PORTH_NODE_PANNER) || !n->had_input || n->input_count > 0) continue;
      if (!param_settled(&n->params[0], now)) continue;
      out[count++] = id_of(n);
      out[count++] = 2;
      out[count++] = param_at(&n->params[0], now);
      release(n);
      changed = 1;
    }
  }
  UNLOCK;
  return count / 3;
}

#undef STB_VORBIS_HEADER_ONLY
#include "vendor/stb_vorbis.c"
